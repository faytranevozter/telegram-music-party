export function validatePlaybackClock(data: unknown) {
    if (!data || typeof data !== 'object') return;
    const {
        videoId,
        generation,
        positionMs,
        durationMs,
        rate,
        advancing,
        album,
    } = data as Record<string, unknown>;
    if (
        typeof videoId !== 'string' ||
        !/^[\w-]{11}$/.test(videoId) ||
        typeof generation !== 'number' ||
        !Number.isSafeInteger(generation) ||
        generation < 1 ||
        typeof durationMs !== 'number' ||
        !Number.isSafeInteger(durationMs) ||
        durationMs <= 0 ||
        durationMs > 86_400_000 ||
        typeof positionMs !== 'number' ||
        !Number.isSafeInteger(positionMs) ||
        positionMs < 0 ||
        positionMs > durationMs ||
        typeof rate !== 'number' ||
        !Number.isFinite(rate) ||
        rate <= 0 ||
        rate > 4 ||
        typeof advancing !== 'boolean'
    )
        return;
    return {
        videoId,
        generation,
        positionMs,
        durationMs,
        rate,
        advancing,
        album: typeof album === 'string' ? album.trim().slice(0, 300) : '',
    };
}

export type RoomPlaybackClock = {
    revision: number;
    sentAt: number;
    track: { videoId: string; trackId: string } | null;
    sample: {
        videoId: string;
        trackId: string;
        positionMs: number;
        durationMs: number;
        rate: number;
        advancing: boolean;
        sampledAt: number;
    } | null;
};
