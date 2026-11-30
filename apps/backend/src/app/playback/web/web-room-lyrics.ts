import { Logger } from '@nestjs/common';
import { SaxesParser } from 'saxes';

type Line = { startMs: number; endMs?: number; text: string };
type Track = { title: string; artist: string; album: string; duration: number };
type Source = 'Better Lyrics' | 'Better Lyrics · Kugou' | 'LRCLIB';
type Lookup =
    | { status: 'ok'; source: Source; lines: Line[] }
    | { status: 'not-found' | 'unavailable' };

function clockTime(value: string | undefined): number | undefined {
    if (!value) return;
    const time = /^(?:(\d+):)?(\d{1,2}):(\d{2}(?:\.\d+)?)$/.exec(value);
    if (time)
        return Math.round(
            (Number(time[1] ?? 0) * 3600 +
                Number(time[2]) * 60 +
                Number(time[3])) *
                1000,
        );
    const offset = /^(\d+(?:\.\d+)?)(ms|s)$/.exec(value);
    if (offset)
        return Math.round(Number(offset[1]) * (offset[2] === 's' ? 1000 : 1));
}

export function parseTtml(document: string): Line[] {
    const parser = new SaxesParser({ xmlns: true });
    const lines: Line[] = [];
    const namespace = 'http://www.w3.org/ns/ttml';
    let inBody = false;
    let line: Line | undefined;
    const append = (value: string) => {
        if (line) line.text += value;
    };
    parser.on('doctype', () => {
        throw new Error('Unexpected TTML doctype');
    });
    parser.on('opentag', ({ local, uri, attributes }) => {
        if (uri !== namespace) return;
        if (local === 'body') inBody = true;
        if (local === 'br') append(' ');
        if (!inBody || local !== 'p') return;
        const startMs = clockTime(attributes.begin?.value);
        const endMs = clockTime(attributes.end?.value);
        if (startMs !== undefined) line = { startMs, endMs, text: '' };
    });
    parser.on('text', append);
    parser.on('cdata', append);
    parser.on('closetag', ({ local, uri }) => {
        if (uri !== namespace) return;
        if (local === 'body') inBody = false;
        if (local !== 'p' || !line) return;
        lines.push({ ...line, text: line.text.replace(/\s+/g, ' ').trim() });
        line = undefined;
    });
    parser.write(document).close();
    return lines;
}

export function parseLrc(document: string): Line[] {
    const offset = Number(/^\[offset:([+-]?\d+)\]/im.exec(document)?.[1] ?? 0);
    const lines = document
        .split(/\r?\n/)
        .flatMap((row) => {
            const timestamps = /^(?:\[\d{1,2}:\d{2}(?:\.\d+)?\])+/.exec(
                row,
            )?.[0];
            if (!timestamps) return [];
            const text = row.slice(timestamps.length).trim();
            return [...timestamps.matchAll(/\[([^\]]+)\]/g)].map((match) => ({
                startMs: Math.max(0, (clockTime(match[1]) ?? 0) + offset),
                text,
            }));
        })
        .sort((a, b) => a.startMs - b.startMs);
    return lines.map((line, index) => ({
        ...line,
        endMs: lines[index + 1]?.startMs,
    }));
}

const maxResponseBytes = 512 * 1024;
async function readProvider(
    response: Response,
): Promise<Record<string, unknown>> {
    const reader = response.body?.getReader();
    if (!reader) throw new Error('Missing provider body');
    const decoder = new TextDecoder();
    let bytes = 0;
    let body = '';
    try {
        for (;;) {
            const chunk = await reader.read();
            if (chunk.done) break;
            bytes += chunk.value.byteLength;
            if (bytes > maxResponseBytes)
                throw new Error('Lyrics response too large');
            body += decoder.decode(chunk.value, { stream: true });
        }
    } finally {
        void reader.cancel().catch(() => undefined);
    }
    const data: unknown = JSON.parse(body + decoder.decode());
    if (!data || typeof data !== 'object')
        throw new Error('Invalid provider response');
    return data as Record<string, unknown>;
}

const providers = [
    {
        source: 'Better Lyrics',
        url: 'https://api.betterlyrics.org/getLyrics',
        field: 'ttml',
        parse: parseTtml,
    },
    {
        source: 'Better Lyrics · Kugou',
        url: 'https://api.betterlyrics.org/kugou/getLyrics',
        field: 'lyrics',
        parse: parseLrc,
    },
    {
        source: 'LRCLIB',
        url: 'https://lrclib.net/api/get',
        field: 'syncedLyrics',
        parse: parseLrc,
    },
] as const;

export class WebRoomLyrics {
    private readonly logger = new Logger(WebRoomLyrics.name);
    private readonly pending = new Map<string, Promise<Lookup>>();
    private readonly cooldown = new Map<string, number>();

    lookup(track: Track): Promise<Lookup> {
        const key = JSON.stringify([
            track.title,
            track.artist,
            track.album,
            track.duration,
        ]);
        const existing = this.pending.get(key);
        if (existing) return existing;
        if (this.pending.size >= 16)
            return Promise.resolve({ status: 'unavailable' });
        // Coalesce simultaneous guests. Retention beyond the request requires provider terms review.
        const request = this.read(track).finally(() =>
            this.pending.delete(key),
        );
        this.pending.set(key, request);
        return request;
    }

    private async read(track: Track): Promise<Lookup> {
        let unavailable = false;
        for (const provider of providers) {
            if ((this.cooldown.get(provider.url) ?? 0) > Date.now()) {
                unavailable = true;
                continue;
            }
            const url = new URL(provider.url);
            const { title, artist, album, duration } = track;
            url.search = new URLSearchParams(
                provider.source === 'LRCLIB'
                    ? {
                          track_name: title,
                          artist_name: artist,
                          album_name: album,
                          duration: String(duration),
                      }
                    : { s: title, a: artist, al: album, d: String(duration) },
            ).toString();
            try {
                const response = await fetch(url, {
                    signal: AbortSignal.timeout(2500),
                    redirect: 'error',
                    headers: {
                        'User-Agent': 'Music Party (https://ytparty.my.id)',
                    },
                });
                if (!response.ok) {
                    void response.body?.cancel().catch(() => undefined);
                    this.logger.debug(
                        `${provider.source}: HTTP ${response.status}`,
                    );
                    if (
                        response.status === 404 ||
                        (provider.source === 'Better Lyrics' &&
                            response.status === 401)
                    )
                        continue;
                    if (response.status === 429) {
                        const retry = response.headers.get('Retry-After');
                        const delay =
                            retry && /^\d+$/.test(retry)
                                ? Number(retry) * 1000
                                : Date.parse(retry ?? '') - Date.now();
                        this.cooldown.set(
                            provider.url,
                            Date.now() +
                                (Number.isFinite(delay) && delay > 0
                                    ? delay
                                    : 60_000),
                        );
                    }
                    unavailable = true;
                    continue;
                }
                const data = await readProvider(response);
                if (provider.source === 'LRCLIB') {
                    if (
                        typeof data.duration !== 'number' ||
                        Math.abs(data.duration - duration) > 2 ||
                        (typeof data.trackName === 'string' &&
                            normalize(data.trackName) !== normalize(title)) ||
                        (typeof data.artistName === 'string' &&
                            normalize(data.artistName) !== normalize(artist))
                    )
                        continue;
                    if (data.syncedLyrics === null) continue;
                }
                if (
                    provider.source === 'Better Lyrics' &&
                    typeof data.score === 'number' &&
                    data.score < 0.8
                )
                    continue;
                const document = data[provider.field];
                if (typeof document !== 'string')
                    throw new Error('Missing timed lyrics');
                const lines = provider
                    .parse(document)
                    .filter(
                        (line) => line.text && Number.isFinite(line.startMs),
                    );
                if (!lines.length) continue;
                if (
                    lines.some(
                        ({ startMs, endMs }) =>
                            Math.max(startMs, endMs ?? 0) >
                            duration * 1000 + 2000,
                    )
                )
                    continue;
                if (
                    lines.length > 1000 ||
                    lines.some(({ text }) => text.length > 1000)
                )
                    throw new Error('Too many lyrics');
                return {
                    status: 'ok',
                    source: provider.source,
                    lines: lines.sort((a, b) => a.startMs - b.startMs),
                };
            } catch (error) {
                this.logger.debug(
                    `${provider.source}: ${error instanceof Error ? error.name : 'lookup failed'}`,
                );
                unavailable = true;
            }
        }
        return { status: unavailable ? 'unavailable' : 'not-found' };
    }
}

function normalize(value: string) {
    return value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}
