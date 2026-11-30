import { Logger } from '@nestjs/common';
import { SaxesParser } from 'saxes';

type Segment = { text: string; startMs?: number; endMs?: number };
type Phrase = {
    startMs: number;
    endMs?: number;
    text: string;
    segments?: Segment[];
};
type Line = Phrase & { background?: Phrase[] };
type Timing = 'syllable' | 'word' | 'line' | 'unsynced';
type Track = {
    title: string;
    artist: string;
    album: string;
    duration: number;
    videoId?: string;
};
type Source =
    | 'Better Lyrics'
    | 'Better Lyrics Portato'
    | 'Better Lyrics Legato'
    | 'Unison'
    | 'YouTube captions'
    | 'YouTube'
    | 'LRCLIB';
type Submitter = { keyId: string; displayName: string };
type Lookup =
    | {
          status: 'ok';
          source: Source;
          timing: Timing;
          lines: Line[];
          submitter?: Submitter;
          songwriters?: string[];
      }
    | { status: 'not-found' | 'unavailable' };
type FoundLyrics = Extract<Lookup, { status: 'ok' }>;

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
    // Better Lyrics also sends bare decimal seconds in its TTML.
    const offset = /^(\d+(?:\.\d+)?)(ms|s)?$/.exec(value);
    if (offset)
        return Math.round(Number(offset[1]) * (offset[2] === 'ms' ? 1 : 1000));
}

function makeLine(
    startMs: number,
    endMs: number | undefined,
    pieces: Segment[],
): Line {
    const segments = pieces.map((piece) => ({
        ...piece,
        text: piece.text.replace(/[^\S\n]+/g, ' '),
    }));
    if (segments.length) {
        segments[0].text = segments[0].text.trimStart();
        segments[segments.length - 1].text =
            segments[segments.length - 1].text.trimEnd();
    }
    const text = segments
        .map((segment) => segment.text)
        .join('')
        .replace(/[^\S\n]+/g, ' ')
        .trim();
    const hasTiming = segments.some(
        (segment) => segment.startMs !== undefined && segment.text.trim(),
    );
    return { startMs, endMs, text, ...(hasTiming ? { segments } : {}) };
}

export function parseTtml(document: string): Line[] {
    return parseTtmlDocument(document).lines;
}

function parseTtmlDocument(document: string) {
    const parser = new SaxesParser({ xmlns: true });
    const lines: Line[] = [];
    const namespace = 'http://www.w3.org/ns/ttml';
    const metadata = `${namespace}#metadata`;
    const itunes = 'http://music.apple.com/lyric-ttml-internal';
    const songwriters = new Set<string>();
    const addWriter = (value: string) => {
        const name = value.trim();
        if (name && name.length <= 300 && songwriters.size < 50)
            songwriters.add(name);
    };
    let writer: string | undefined;
    let inBody = false;
    let line:
        | {
              startMs: number;
              endMs?: number;
              pieces: Segment[];
              background: Phrase[];
          }
        | undefined;
    let backing: { depth: number; pieces: Segment[] } | undefined;
    const spans: (Omit<Segment, 'text'> | undefined)[] = [];
    const append = (value: string) => {
        if (writer !== undefined) writer += value;
        if (!line || !value) return;
        const span = spans[spans.length - 1];
        const pieces = backing?.pieces ?? line.pieces;
        const last = pieces[pieces.length - 1];
        if (
            last &&
            last.startMs === span?.startMs &&
            last.endMs === span?.endMs
        )
            last.text += value;
        else pieces.push({ ...span, text: value });
    };
    parser.on('doctype', () => {
        throw new Error('Unexpected TTML doctype');
    });
    parser.on('opentag', ({ local, uri, attributes }) => {
        if (!inBody && uri === itunes && local === 'songwriter') writer = '';
        if (
            !inBody &&
            uri === 'https://composer.betterlyrics.org/ttml' &&
            local === 'meta' &&
            attributes.key?.value === 'songwriter'
        ) {
            addWriter(attributes.value?.value ?? '');
        }
        if (uri !== namespace) return;
        if (local === 'body') inBody = true;
        if (local === 'br') append('\n');
        if (local === 'span' && line) {
            if (
                !backing &&
                Object.values(attributes).some(
                    (attribute) =>
                        attribute.uri === metadata &&
                        attribute.local === 'role' &&
                        attribute.value === 'x-bg',
                )
            )
                backing = { depth: spans.length, pieces: [] };
            const startMs = clockTime(attributes.begin?.value);
            const endMs = clockTime(attributes.end?.value);
            const parent = spans[spans.length - 1];
            // A timed syllable takes precedence over its enclosing word span.
            if (
                startMs !== undefined &&
                endMs !== undefined &&
                endMs > startMs &&
                startMs >= line.startMs &&
                (line.endMs === undefined || endMs <= line.endMs)
            ) {
                spans.push({ startMs, endMs });
            } else spans.push(parent);
        }
        if (!inBody || local !== 'p') return;
        const startMs = clockTime(attributes.begin?.value);
        const endMs = clockTime(attributes.end?.value);
        if (startMs !== undefined)
            line = { startMs, endMs, pieces: [], background: [] };
    });
    const appendText = (text: string) => append(text.replace(/\s+/g, ' '));
    parser.on('text', appendText);
    parser.on('cdata', appendText);
    parser.on('closetag', ({ local, uri }) => {
        if (uri === itunes && local === 'songwriter' && writer !== undefined) {
            addWriter(writer);
            writer = undefined;
        }
        if (uri !== namespace) return;
        if (local === 'span' && line) {
            spans.pop();
            if (backing?.depth === spans.length) {
                const phrase = makeLine(
                    line.startMs,
                    line.endMs,
                    backing.pieces,
                );
                if (phrase.text) line.background.push(phrase);
                backing = undefined;
            }
        }
        if (local === 'body') inBody = false;
        if (local !== 'p' || !line) return;
        const lead = makeLine(line.startMs, line.endMs, line.pieces);
        lines.push(
            line.background.length
                ? { ...lead, background: line.background }
                : lead,
        );
        line = undefined;
    });
    parser.write(document).close();
    return { lines, songwriters: [...songwriters] };
}

export function parseQrc(document: string): Line[] {
    let content = document;
    if (document.trimStart().startsWith('<')) {
        const parser = new SaxesParser();
        parser.on('doctype', () => {
            throw new Error('Unexpected QRC doctype');
        });
        content = '';
        parser.on('opentag', ({ attributes }) => {
            if (attributes.LyricContent && !content)
                content = attributes.LyricContent;
        });
        parser.write(document).close();
    }
    return [...content.matchAll(/\[(\d+),(\d+)\]([^\r\n]+)/g)].map(
        ([, start, length, text]) => {
            const startMs = Number(start);
            const endMs = startMs + Number(length);
            const pieces = [...text.matchAll(/(.*?)\((\d+),(\d+)\)/g)].map(
                ([, word, at, duration]) => {
                    const wordStart = Number(at);
                    const wordEnd = wordStart + Number(duration);
                    return wordStart >= startMs &&
                        wordEnd <= endMs &&
                        wordEnd > wordStart
                        ? { text: word, startMs: wordStart, endMs: wordEnd }
                        : { text: word };
                },
            );
            return makeLine(startMs, endMs, pieces);
        },
    );
}

function timingOf(lines: Line[]): Timing {
    let hasTimedWords = false;
    for (const { segments } of lines.flatMap((line) => [
        line,
        ...(line.background ?? []),
    ])) {
        if (!segments) continue;
        let previous: Segment | undefined;
        for (const segment of segments) {
            if (segment.startMs !== undefined && segment.text.trim()) {
                hasTimedWords = true;
                if (
                    previous?.endMs !== undefined &&
                    /[\p{L}\p{M}]$/u.test(previous.text) &&
                    /^[\p{L}\p{M}]/u.test(segment.text)
                )
                    return 'syllable';
            }
            if (segment.text) previous = segment;
        }
    }
    return hasTimedWords ? 'word' : 'line';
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
        source: 'Better Lyrics Portato',
        url: 'https://api.betterlyrics.org/qq/getLyrics',
        field: 'lyrics',
        parse: parseQrc,
    },
    {
        source: 'LRCLIB',
        url: 'https://lrclib.net/api/get',
        field: 'syncedLyrics',
        parse: parseLrc,
    },
    {
        source: 'Better Lyrics Legato',
        url: 'https://api.betterlyrics.org/kugou/getLyrics',
        field: 'lyrics',
        parse: parseLrc,
    },
] as const;

export class WebRoomLyrics {
    private readonly logger = new Logger(WebRoomLyrics.name);
    private readonly pending = new Map<string, Promise<Lookup>>();
    private readonly cooldown = new Map<string, number>();

    constructor(
        private readonly youtube?: {
            getCaptions(videoId: string): Promise<Line[]>;
            getPlainLyrics(videoId: string): Promise<string | undefined>;
        },
    ) {}

    lookup(track: Track): Promise<Lookup> {
        const key = JSON.stringify([
            track.videoId,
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
        let unison: FoundLyrics | undefined;
        let wordFallback: FoundLyrics | undefined;
        let lineFallback: FoundLyrics | undefined;
        let lrcPlain: string | undefined;
        for (const provider of providers) {
            if (provider.parse === parseQrc) {
                unison = await this.readUnison(track);
                if (unison?.timing === 'syllable' || unison?.timing === 'word')
                    return unison;
                if (wordFallback) return wordFallback;
            }
            if (provider.source === 'LRCLIB') {
                if (lineFallback) return lineFallback;
                if (unison?.timing === 'line') return unison;
                if (track.videoId && this.youtube) {
                    try {
                        const lines = (
                            await this.youtube.getCaptions(track.videoId)
                        ).filter(
                            ({ text, endMs }) =>
                                text &&
                                endMs !== undefined &&
                                endMs <= track.duration * 1000 + 2000,
                        );
                        if (lines.length && lines.length <= 1000)
                            return {
                                status: 'ok',
                                source: 'YouTube captions',
                                timing: 'line',
                                lines,
                            };
                    } catch (error) {
                        this.logger.debug(
                            `YouTube captions: ${error instanceof Error ? error.name : 'lookup failed'}`,
                        );
                    }
                }
            }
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
                        (provider.source !== 'LRCLIB' &&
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
                    if (typeof data.plainLyrics === 'string')
                        lrcPlain = data.plainLyrics;
                    if (data.syncedLyrics == null) continue;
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
                const parsed =
                    provider.parse === parseTtml
                        ? parseTtmlDocument(document)
                        : { lines: provider.parse(document), songwriters: [] };
                const lines = parsed.lines.filter(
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
                const timing =
                    provider.parse === parseQrc
                        ? lines.some((line) => line.segments)
                            ? 'word'
                            : 'line'
                        : timingOf(lines);
                const result = {
                    status: 'ok',
                    source: provider.source,
                    timing,
                    lines: lines.sort((a, b) => a.startMs - b.startMs),
                    ...(parsed.songwriters.length
                        ? { songwriters: parsed.songwriters }
                        : {}),
                } as const;
                if (
                    timing === 'syllable' ||
                    provider.parse === parseLrc ||
                    (provider.parse === parseQrc && timing === 'word')
                )
                    return result;
                if (timing === 'word') {
                    wordFallback = result;
                    continue;
                }
                lineFallback ??= result;
            } catch (error) {
                this.logger.debug(
                    `${provider.source}: ${error instanceof Error ? error.name : 'lookup failed'}`,
                );
                unavailable = true;
            }
        }
        if (track.videoId && this.youtube) {
            try {
                const result = plainResult(
                    'YouTube',
                    await this.youtube.getPlainLyrics(track.videoId),
                );
                if (result) return result;
            } catch (error) {
                this.logger.debug(
                    `YouTube lyrics: ${error instanceof Error ? error.name : 'lookup failed'}`,
                );
            }
        }
        return (
            lineFallback ??
            (unison?.timing === 'unsynced' ? unison : undefined) ??
            plainResult('LRCLIB', lrcPlain) ?? {
                status: unavailable ? 'unavailable' : 'not-found',
            }
        );
    }

    private async readUnison(track: Track): Promise<FoundLyrics | undefined> {
        if (!track.videoId || !/^[\w-]{11}$/.test(track.videoId)) return;
        const endpoint = 'https://unison.betterlyrics.org/lyrics';
        if ((this.cooldown.get(endpoint) ?? 0) > Date.now()) return;
        try {
            const url = new URL(endpoint);
            url.searchParams.set('v', track.videoId);
            const response = await fetch(url, {
                signal: AbortSignal.timeout(2500),
                redirect: 'error',
            });
            if (!response.ok) {
                void response.body?.cancel().catch(() => undefined);
                if (response.status === 429)
                    this.cooldown.set(endpoint, retryAt(response));
                return;
            }
            const result = await readProvider(response);
            if (
                result.success !== true ||
                !result.data ||
                typeof result.data !== 'object'
            )
                return;
            const { videoId, format, lyrics, submitter } =
                result.data as Record<string, unknown>;
            if (videoId !== track.videoId || typeof lyrics !== 'string') return;
            const credit = unisonCredit(submitter);
            if (format === 'plain') {
                const plain = plainResult('Unison', lyrics);
                return plain && { ...plain, ...credit };
            }
            if (format !== 'ttml' && format !== 'lrc') return;
            const parsed =
                format === 'ttml'
                    ? parseTtmlDocument(lyrics)
                    : { lines: parseLrc(lyrics), songwriters: [] };
            const lines = parsed.lines
                .filter(({ text, startMs }) => text && Number.isFinite(startMs))
                .sort((a, b) => a.startMs - b.startMs);
            if (
                !lines.length ||
                lines.length > 1000 ||
                lines.some(
                    ({ startMs, endMs, text }) =>
                        text.length > 1000 ||
                        Math.max(startMs, endMs ?? 0) >
                            track.duration * 1000 + 2000,
                )
            )
                return;
            return {
                status: 'ok',
                source: 'Unison',
                timing: timingOf(lines),
                lines,
                ...(parsed.songwriters.length
                    ? { songwriters: parsed.songwriters }
                    : {}),
                ...credit,
            };
        } catch (error) {
            this.logger.debug(
                `Unison: ${error instanceof Error ? error.name : 'lookup failed'}`,
            );
        }
    }
}

function unisonCredit(submitter: unknown): { submitter?: Submitter } {
    if (
        !submitter ||
        typeof submitter !== 'object' ||
        !('keyId' in submitter) ||
        typeof submitter.keyId !== 'string' ||
        !/^[a-f0-9]{64}$/i.test(submitter.keyId) ||
        !('displayName' in submitter) ||
        typeof submitter.displayName !== 'string' ||
        !submitter.displayName.trim()
    )
        return {};
    return {
        submitter: {
            keyId: submitter.keyId,
            displayName: submitter.displayName,
        },
    };
}

function retryAt(response: Response) {
    const now = Date.now();
    const retry = response.headers.get('Retry-After');
    const delay =
        retry && /^\d+$/.test(retry)
            ? Number(retry) * 1000
            : Date.parse(retry ?? '') - now;
    return now + (Number.isFinite(delay) && delay > 0 ? delay : 60_000);
}

function plainResult(
    source: Source,
    lyrics: string | undefined,
): FoundLyrics | undefined {
    if (!lyrics || lyrics.length > 100_000) return;
    const lines = lyrics
        .split(/\r?\n/)
        .map((text) => ({ startMs: 0, text: text.trim() }))
        .filter(({ text }) => text);
    if (lines.length && lines.length <= 1000)
        return { status: 'ok', source, timing: 'unsynced', lines };
}

function normalize(value: string) {
    return value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}
