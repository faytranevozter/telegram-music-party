export type Control = 'play' | 'pause' | 'next' | 'previous' | 'radio' | 'refresh' | 'mute' | 'unmute' | 'volume-up' | 'volume-down';
export type Track = { title: string; videoId: string; requesterLabel?: string };
export type RequesterDisplay = 'hidden' | 'anonymous' | 'name';
export type AutoplayPreviewResult = { status: 'ok'; tracks: (Track & { artist: string; durationSeconds?: number })[] } | { status: 'offline' | 'unavailable' | 'timeout' };
export type RelatedTrack = Track & { artist: string; selectionId: string; musicVideoType: 'MUSIC_VIDEO_TYPE_ATV' | 'MUSIC_VIDEO_TYPE_OMV' };
export type RelatedResult = { status: 'ok'; videoId: string; trackId: string; tracks: RelatedTrack[] } | { status: 'offline' | 'unavailable' | 'timeout' };
export type PlaybackClock = {
    revision: number;
    sentAt: number;
    track: { videoId: string; trackId: string } | null;
    sample: { videoId: string; trackId: string; positionMs: number; durationMs: number; rate: number; advancing: boolean; sampledAt: number } | null;
};
export type LyricPhrase = { startMs: number; endMs?: number; text: string; segments?: { text: string; startMs?: number; endMs?: number }[] };
export type LyricLine = LyricPhrase & { background?: LyricPhrase[] };
export type LyricsResult =
    | { status: 'ok'; videoId: string; trackId: string; source: string; timing?: 'syllable' | 'word' | 'line' | 'unsynced'; lines: LyricLine[]; submitter?: { keyId: string; displayName: string }; songwriters?: string[] }
    | { status: 'not-found' | 'unavailable'; videoId: string; trackId: string }
    | { status: 'waiting' | 'disabled' };
export type RoomState = {
    name: string; role: 'owner' | 'guest'; queue: Track[]; playerOnline: boolean;
    telegramHost?: true;
    playbackClock?: PlaybackClock;
    timelineClock?: PlaybackClock;
    syncedLyrics?: boolean;
    recentlyPlayedRevision?: number;
    voteProgress?: { count: number; required: number; hasVoted: boolean };
    nowPlaying: (Track & { artist: string }) | null;
    playerState?: { state: 'playing' | 'paused' | 'standby'; volume: number | null; muted: boolean | null; mix?: boolean; adPlaying?: boolean } | null;
    capabilities: { controls: Control[]; playNext: boolean; playNextRemaining: number | null; videoSearch: boolean };
};
export type RecentPlay = { playbackId: string; videoId: string; title: string; artist: string | null; startedAt: string };
export type RecentlyPlayed = { asOf: string; windowSeconds: number; items: RecentPlay[] };
export type Selection = Track & {selectionId: string; artistName: string | null; channelName: string | null; thumbnailUrl: string | null; durationSeconds: number | null};
type Admission = { token: string; expiresAt: number; room: {name: string} };
export type Setup = { roomId: string; shareCode: string | null };
export type PlaybackSetting = 'nextCommand' | 'nextOnlyAdmin' | 'previousCommand' | 'previousOnlyAdmin' | 'radioCommand' | 'radioOnlyAdmin' | 'refreshCommand' | 'refreshOnlyAdmin' | 'muteCommand' | 'unmuteCommand' | 'volumeCommand';
export type RoomSettings = { maxQueueSize: number; minimumVotes: number; playNextCommand: boolean; dailyPlayNextLimit: number; allowVideoSearch: boolean; searchLocation?: string | null; guestRequestLimit: number; guestRequestPeriodMinutes: number; requesterDisplay?: RequesterDisplay; syncedLyrics?: boolean } & Partial<Record<PlaybackSetting, boolean>>;

export class ApiError extends Error {
    constructor(readonly http: number, readonly status?: string, readonly retryAt?: number) { super(`Room request failed (${http})`); }
}

export function createWebApi(origin: string, transport: typeof fetch = fetch) {
    async function request<T>(path: string, token?: string, data?: object, signal?: AbortSignal): Promise<T> {
        const headers: Record<string, string> = {};
        if (token) headers.Authorization = `Bearer ${token}`;
        if (data) headers['Content-Type'] = 'application/json';
        const response = await transport(`${origin}/api/web/v1/${path}`, {
            method: data ? 'POST' : 'GET', headers, body: data ? JSON.stringify(data) : undefined,
            signal, credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
        });
        if (!response.ok) {
            const detail: unknown = await response.json().catch(() => null);
            const status = detail && typeof detail === 'object' && 'status' in detail && typeof detail.status === 'string' ? detail.status : undefined;
            const retryAt = detail && typeof detail === 'object' && 'retryAt' in detail && typeof detail.retryAt === 'number' && Number.isSafeInteger(detail.retryAt) && detail.retryAt > 0 && detail.retryAt <= 8.64e15 ? detail.retryAt : undefined;
            throw new ApiError(response.status, status, retryAt);
        }
        return await response.json() as T;
    }
    return {
        origin,
        join: (shareCode: string, nickname: string) => request<Admission>('rooms/join', undefined, { shareCode, nickname }),
        create: (name: string, nickname: string) => request<Admission & Setup>('rooms', undefined, { name, nickname }),
        openTelegramHost: (code: string) => request<Admission>('rooms/telegram-host', undefined, { code }),
        state: (token: string, signal?: AbortSignal) => request<RoomState>('room', token, undefined, signal),
        autoplay: (token: string, signal?: AbortSignal) => request<AutoplayPreviewResult>('room/autoplay', token, undefined, signal),
        related: (token: string, signal?: AbortSignal) => request<RelatedResult>('room/related', token, undefined, signal),
        recentlyPlayed: (token: string, signal?: AbortSignal) => request<RecentlyPlayed>('room/recently-played', token, undefined, signal),
        queueRecentPlay: (token: string, playbackId: string) => request<{status: 'added'}>('room/recently-played/requests', token, { playbackId }),
        lyrics: (token: string, signal?: AbortSignal) => request<LyricsResult>('room/lyrics', token, undefined, signal),
        search: (token: string, query: string, type: 'song' | 'video', signal?: AbortSignal) => request<Selection[]>('room/search', token, { query, type }, signal),
        queue: (token: string, selectionId: string, position: 'end' | 'next') => request('room/requests', token, { selectionId, position }),
        vote: (token: string) => request<{status: 'passed' | 'counted'; count?: number; required?: number}>('room/votes/next', token, {}),
        control: (token: string, action: Control) => request('room/control', token, { action }),
        closeRoom: (token: string) => request<{status: 'ok'}>('room/close', token, {}),
        setup: (token: string, signal?: AbortSignal) => request<Setup>('room/setup', token, undefined, signal),
        settings: (token: string, signal?: AbortSignal) => request<RoomSettings & { searchLocations?: string[] }>('room/settings', token, undefined, signal),
        updateSettings: (token: string, settings: Partial<RoomSettings>) => request<RoomSettings>('room/settings', token, settings),
        invite: (token: string, mode: 'enable' | 'rotate' | 'disable') => request<{url: string | null}>('room/invite', token, { mode }),
    };
}

export type WebApi = ReturnType<typeof createWebApi>;

export function explain(error: unknown, fallback = 'Could not reach the party server. Try again.') {
    if (!(error instanceof ApiError)) return fallback;
    const messages: Record<string, string> = {
        'selection-not-found': 'Could not refresh this track. Try adding it again.',
        'related-track-changed': 'The current song changed. Try the new Related list.',
        'track-unavailable': 'This track is no longer in the search results.',
        'recent-play-not-found': 'This play is no longer in Recently Played.',
        'track-currently-playing': 'This track is playing now. Try again once it ends.',
        'player-state-unavailable': 'The host’s player is getting ready. Try again in a moment.',
        'video-disabled': 'This room only allows songs, and this track couldn’t be verified as a song.',
        'queue-full': 'The queue is full. Try again after a song starts.',
        duplicate: 'That song is already in the queue.',
        'limit-reached': 'You’ve used today’s Play Next allowance.',
        'player-offline': 'The player went offline. Try again when it reconnects.',
        'player-in-mix': 'Queue requests are unavailable during a Mix or Radio. Use Refresh queue to switch to autoplay.',
        'no-current-song': 'Start a song on the host’s player and try again.',
        'already-voted': 'You’ve already voted to skip this song.',
        'skip-pending': 'The player is already moving to the next song.',
    };
    if (error.status && Object.hasOwn(messages, error.status)) return messages[error.status];
    if (error.http === 409 && error.status === 'unavailable') return 'The host’s player could not update its queue. Try again.';
    if (error.http === 409 && error.status === 'timeout') return 'The host’s player did not respond in time. Try again.';
    if (error.http === 429 && error.status === 'guest-request-limit') {
        return error.retryAt === undefined ? 'Guest request limit reached. Try again later.' : `Guest request limit reached. Try again after ${new Date(error.retryAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' })}.`;
    }
    if (error.http === 429) return 'Too many requests. Wait a minute and try again.';
    if (error.http === 401) return 'Your room session ended. Ask for a current invite to rejoin.';
    if (error.http === 403) return 'That action isn’t available in this room.';
    return fallback;
}
