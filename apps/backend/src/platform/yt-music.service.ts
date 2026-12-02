import { Inject, Injectable, Logger } from '@nestjs/common';
import Keyv from 'keyv';
import { ENV } from '../config/env';
import { searchRemote } from './remote-search';
import {
    normalizeSongs,
    normalizeVideos,
    SearchProviderError,
    VideoSearchResult,
    VideoSearchType,
} from './video-search';

export interface VideoSearchClient {
    search(query: string, filters: { type: 'video' }): Promise<unknown>;
    getInfo?(id: string): Promise<{
        captions?: {
            caption_tracks?: { kind?: string; language_code: string }[];
        };
        getTranscript(): Promise<{
            selectedLanguage: string;
            transcript: {
                content: {
                    body: { initial_segments: readonly unknown[] } | null;
                } | null;
            };
        }>;
    }>;
    music: {
        search(query: string, filters: { type: 'song' }): Promise<unknown>;
        getLyrics?(
            id: string,
        ): Promise<{ description: { toString(): string } } | undefined>;
    };
}

// CommonJS tsc rewrites import() to require(). Preserve the native ESM loader
// for youtubei.js 18.3.0, including in the Node 24 Docker runtime.
// eslint-disable-next-line @typescript-eslint/no-implied-eval -- fixed module string, never user input
const importYoutube = new Function(
    'return import("youtubei.js")',
) as () => Promise<{
    Innertube: {
        create(options: Record<string, unknown>): Promise<VideoSearchClient>;
    };
}>;

const MAX_CLIENTS = 8;

@Injectable()
export class YTMusicService {
    private readonly logger = new Logger(YTMusicService.name);
    private readonly clients = new Map<string, Promise<VideoSearchClient>>();
    private readonly pending = new Map<string, Promise<VideoSearchResult[]>>();
    private readonly retryAfter = new Map<VideoSearchType, number>();
    private readonly timeoutMs = 8_000;
    private readonly searchCacheTtlMs = 10 * 60_000;

    constructor(@Inject('KEYV_CACHE') private readonly cache: Keyv) {}

    protected async createClient(location: string): Promise<VideoSearchClient> {
        const { lang } = ENV.YT_MUSIC;
        const { Innertube } = await importYoutube();
        return Innertube.create({
            generate_session_locally: true,
            retrieve_player: false,
            lang,
            location,
            fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
                const response = await fetch(input, {
                    ...init,
                    signal: init?.signal
                        ? AbortSignal.any([
                              init.signal,
                              AbortSignal.timeout(this.timeoutMs),
                          ])
                        : AbortSignal.timeout(this.timeoutMs),
                });
                // 18.3.0 stores only response text in InnertubeError.info; retain
                // HTTP 429 explicitly without logging the response or query.
                if (response.status === 429) {
                    await response.body?.cancel();
                    throw new SearchProviderError('rate-limit');
                }
                return response;
            },
        });
    }

    private async bounded<T>(operation: Promise<T>): Promise<T> {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            return await Promise.race([
                operation,
                new Promise<never>((_, reject) => {
                    timer = setTimeout(
                        () => reject(new SearchProviderError('timeout')),
                        this.timeoutMs,
                    );
                }),
            ]);
        } finally {
            clearTimeout(timer);
        }
    }

    private getClient(location = ENV.YT_MUSIC.location) {
        const existing = this.clients.get(location);
        if (existing) return existing;
        if (this.clients.size >= MAX_CLIENTS) {
            const oldest = this.clients.keys().next();
            if (!oldest.done) this.clients.delete(oldest.value);
        }
        const client = this.bounded(this.createClient(location)).catch(
            (error: unknown) => {
                if (this.clients.get(location) === client)
                    this.clients.delete(location);
                if (error instanceof SearchProviderError) throw error;
                throw new SearchProviderError('initialization');
            },
        );
        this.clients.set(location, client);
        return client;
    }

    async getCaptions(videoId: string) {
        const client = await this.getClient();
        return this.bounded(
            (async () => {
                const info = await client.getInfo?.(videoId);
                const tracks = info?.captions?.caption_tracks;
                if (!info || !tracks?.some(({ kind }) => kind !== 'asr'))
                    return [];
                const transcript = await info.getTranscript();
                if (/auto.generated/i.test(transcript.selectedLanguage))
                    return [];
                return (
                    transcript?.transcript.content?.body?.initial_segments ?? []
                ).flatMap((entry) => {
                    if (!entry || typeof entry !== 'object') return [];
                    const { start_ms, end_ms, snippet } = entry as Record<
                        string,
                        unknown
                    >;
                    const startMs =
                        typeof start_ms === 'string' ? Number(start_ms) : NaN;
                    const endMs =
                        typeof end_ms === 'string' ? Number(end_ms) : NaN;
                    if (
                        !Number.isFinite(startMs) ||
                        !Number.isFinite(endMs) ||
                        startMs < 0 ||
                        endMs <= startMs ||
                        !snippet ||
                        typeof snippet !== 'object' ||
                        !('text' in snippet) ||
                        typeof snippet.text !== 'string'
                    )
                        return [];
                    return [{ startMs, endMs, text: snippet.text.trim() }];
                });
            })(),
        );
    }

    async getPlainLyrics(videoId: string) {
        const client = await this.getClient();
        const lyrics = await this.bounded(
            client.music.getLyrics?.(videoId) ?? Promise.resolve(undefined),
        );
        return lyrics?.description.toString();
    }

    async searchSongs(
        keyword: string,
        type: VideoSearchType = 'song',
        location?: string,
    ): Promise<VideoSearchResult[]> {
        const query = keyword.trim().replace(/\s+/g, ' ').slice(0, 200);
        if (query.length < 3) return [];
        const remote = ENV.REMOTE_SEARCH.enabled;
        const provider = remote ? 'remote-v2' : 'local-v2';
        // Omitted remote locations use the remote deployment's own default.
        const region = location ?? (remote ? 'default' : ENV.YT_MUSIC.location);
        const key = `video-search:${provider}:${region}:${ENV.YT_MUSIC.lang}:${type}:${query.toLowerCase()}`;
        const cached = await this.cache.get<VideoSearchResult[]>(key);
        if (cached) return cached;
        const pending = this.pending.get(key);
        if (pending) return pending;
        if (
            Date.now() < (this.retryAfter.get(type) ?? 0) ||
            this.pending.size >= 4
        )
            return [];
        const operation = this.searchProvider(query, type, location).then(
            async (results) => {
                // Failed requests are not empty search results and must remain retryable.
                if (results === null) return [];
                await this.cache.set(key, results, this.searchCacheTtlMs);
                return results;
            },
        );
        this.pending.set(key, operation);
        try {
            return await operation;
        } finally {
            this.pending.delete(key);
        }
    }

    private async searchProvider(
        query: string,
        type: VideoSearchType,
        location?: string,
    ): Promise<VideoSearchResult[] | null> {
        try {
            if (ENV.REMOTE_SEARCH.enabled) {
                return await searchRemote(
                    ENV.REMOTE_SEARCH,
                    query,
                    type,
                    location,
                );
            }
            const client = await this.getClient(location);
            let response: unknown;
            try {
                response = await this.bounded(
                    type === 'song'
                        ? client.music.search(query, { type: 'song' })
                        : client.search(query, { type: 'video' }),
                );
            } catch (error: unknown) {
                if (error instanceof SearchProviderError) throw error;
                const detail = error as {
                    info?: { status_code?: number };
                    status?: number;
                    name?: string;
                } | null;
                const status = detail?.info?.status_code ?? detail?.status;
                const timeout =
                    detail?.name === 'TimeoutError' ||
                    detail?.name === 'AbortError';
                throw new SearchProviderError(
                    status === 429
                        ? 'rate-limit'
                        : timeout
                          ? 'timeout'
                          : 'network',
                );
            }
            return type === 'song'
                ? normalizeSongs(response)
                : normalizeVideos(response);
        } catch (error) {
            if (!(error instanceof SearchProviderError)) throw error;
            this.retryAfter.set(
                type,
                Date.now() + (error.kind === 'rate-limit' ? 30_000 : 5_000),
            );
            this.logger.warn(`Search failed (${type}): ${error.kind}`);
            return null;
        }
    }
}
