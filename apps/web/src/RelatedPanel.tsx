import { useEffect, useState } from 'react';
import { ApiError, type RelatedResult, type RelatedTrack, type Track, type WebApi } from './api';
import { SearchTrackRow } from './RoomPanels';
import { TrackCover } from './TrackCover';

export function RelatedPanel({ api, token, active, online, trackId, queue, busy, onRevoked, onAdd }: {
    api: WebApi;
    token: string;
    active: boolean;
    online: boolean;
    trackId?: string;
    queue: Track[];
    busy: boolean;
    onRevoked: () => void;
    onAdd: (track: RelatedTrack, reload: () => void) => Promise<boolean>;
}) {
    const [result, setResult] = useState<RelatedResult>();
    const [attempt, setAttempt] = useState(0);
    const [added, setAdded] = useState<string[]>([]);
    const reload = () => { setResult(undefined); setAttempt((value) => value + 1); };

    useEffect(() => {
        if (!active || !online || !trackId || result) return;
        const abort = new AbortController();
        void api.related(token, abort.signal).then((response) => {
            if (abort.signal.aborted) return;
            setResult(response.status === 'ok' && response.trackId !== trackId ? { status: 'unavailable' } : response);
        }).catch((cause: unknown) => {
            if (abort.signal.aborted) return;
            if (cause instanceof ApiError && cause.http === 401) onRevoked();
            else setResult({ status: 'unavailable' });
        });
        return () => abort.abort();
    }, [active, api, attempt, online, onRevoked, result, token, trackId]);

    if (!online) return <p className="text-sm text-base-content/70" role="status">Related songs are unavailable while the host’s player is offline.</p>;
    if (!trackId) return <p className="text-sm text-base-content/70" role="status">Related songs will appear once the host plays a song.</p>;
    if (!result) return <p className="text-sm text-base-content/70" role="status">Loading related songs…</p>;
    if (result.status !== 'ok') return <div className="flex flex-wrap items-center gap-2">
        <p className="text-sm text-base-content/70" role="status">{result.status === 'offline' ? 'The host’s player went offline.' : 'Couldn’t read related songs from the host’s player.'}</p>
        <button type="button" className="btn btn-ghost btn-sm" onClick={reload}>Retry</button>
    </div>;
    if (!result.tracks.length) return <p className="text-sm text-base-content/70" role="status">No related songs for this track.</p>;

    return <ul className="list -mx-2" aria-label="Related songs">
        {result.tracks.map((track) => {
            const queued = added.includes(track.videoId) || queue.some(({ videoId }) => videoId === track.videoId);
            return <SearchTrackRow key={track.videoId} title={track.title} cover={<TrackCover videoId={track.videoId} />}
                detail={track.artist} actions={<button type="button" className={`btn btn-soft btn-sm ${queued ? 'btn-success' : 'btn-primary'}`}
                    disabled={queued || busy} aria-label={queued ? `${track.title} added` : `Add ${track.title} to queue`}
                    onClick={() => void onAdd(track, reload).then((success) => {
                        if (success) setAdded((ids) => [...ids, track.videoId]);
                    })}>
                    {queued ? 'Added' : 'Add to queue'}
                </button>} />;
        })}
    </ul>;
}
