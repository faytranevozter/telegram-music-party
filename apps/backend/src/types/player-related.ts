export type RelatedTrack = { videoId: string; title: string; artist: string; musicVideoType: 'MUSIC_VIDEO_TYPE_ATV' | 'MUSIC_VIDEO_TYPE_OMV' };
export type PlayerRelatedResult =
    | { status: 'ok'; tracks: RelatedTrack[] }
    | { status: 'offline' | 'unavailable' | 'timeout' };

export function validatePlayerRelated(value: unknown): PlayerRelatedResult {
    if (!value || typeof value !== 'object') return { status: 'unavailable' };
    const { status, tracks } = value as Record<string, unknown>;
    if (status !== 'ok' || !Array.isArray(tracks) || tracks.length > 5)
        return { status: 'unavailable' };

    const validated: RelatedTrack[] = [];
    const seen = new Set<string>();
    for (const track of tracks as unknown[]) {
        if (!track || typeof track !== 'object') return { status: 'unavailable' };
        const { videoId, title, artist, musicVideoType } = track as Record<string, unknown>;
        if (
            typeof videoId !== 'string' || !/^[\w-]{11}$/.test(videoId) || seen.has(videoId) ||
            typeof title !== 'string' || !title.trim() || title.length > 300 ||
            typeof artist !== 'string' || artist.length > 300 ||
            (musicVideoType !== 'MUSIC_VIDEO_TYPE_ATV' && musicVideoType !== 'MUSIC_VIDEO_TYPE_OMV')
        ) return { status: 'unavailable' };
        seen.add(videoId);
        validated.push({ videoId, title: title.trim(), artist: artist.trim(), musicVideoType });
    }
    return { status: 'ok', tracks: validated };
}
