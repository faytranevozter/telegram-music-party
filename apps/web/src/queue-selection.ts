import { ApiError, type Selection, type WebApi } from './api';

export type SelectionSearch = { query: string; type: 'song' | 'video' };

export async function findSelection(api: Pick<WebApi, 'search'>, token: string, videoId: string, search: SelectionSearch, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const results = await api.search(token, search.query, search.type, signal);
    signal?.throwIfAborted();
    return results.find((result) => result.videoId === videoId);
}

export async function queueSelection(api: Pick<WebApi, 'queue' | 'search'>, token: string, track: Selection, position: 'end' | 'next', search: SelectionSearch, signal?: AbortSignal) {
    try {
        await api.queue(token, track.selectionId, position);
        return;
    } catch (cause) {
        if (!(cause instanceof ApiError) || cause.http !== 404 || cause.status !== 'selection-not-found') throw cause;
    }

    const refreshed = await findSelection(api, token, track.videoId, search, signal);
    if (!refreshed) throw new ApiError(404, 'track-unavailable');
    await api.queue(token, refreshed.selectionId, position);
}
