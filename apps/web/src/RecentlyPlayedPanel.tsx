import { useId, useState } from 'react';
import { ApiError, type RecentPlay, type RoomState, type WebApi } from './api';
import { QueueButton } from './QueueActions';
import { useRecentlyPlayed } from './use-recently-played';
import { HistoryDisclosure } from './HistoryDisclosure';
import { TrackCover } from './TrackCover';

const relativeTime = new Intl.RelativeTimeFormat(undefined, { numeric: 'always' });

export function RecentlyPlayedPanel({ api, token, state, live, busy, act, refreshRoom, onRevoked, onRequested }: {
    api: WebApi;
    token: string;
    state: RoomState;
    live: boolean;
    busy: boolean;
    act: (action: () => Promise<string>, fallback?: string) => Promise<void>;
    refreshRoom: () => void;
    onRequested?: (track: RecentPlay, position: 'end') => void;
    onRevoked: () => void;
}) {
    const { items, serverNow, loading, error, refresh } = useRecentlyPlayed(api, token, state.recentlyPlayedRevision ?? 0, live, onRevoked);
    const [expanded, setExpanded] = useState(false);
    const [pending, setPending] = useState<string>();
    const heading = useId();
    const list = useId();
    const inMix = state.playerOnline && state.playerState?.mix;

    return <section aria-labelledby={heading} className="card card-border bg-base-100">
        <div className="card-body gap-2 p-4 sm:px-6">
            <header className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                <div>
                    <h2 id={heading} className="card-title">Recently Played</h2>
                    <p className="text-xs text-base-content/70">Last 24 hours</p>
                </div>
                {items.length > 3 && <HistoryDisclosure expanded={expanded} controls={list} onToggle={() => setExpanded(!expanded)}>
                    <span className="sr-only">{expanded ? 'Collapse recently played: ' : 'Expand recently played: '}</span>
                    {items.length} plays
                </HistoryDisclosure>}
            </header>
            {loading && <p role="status" className="text-sm">Loading recent plays…</p>}
            {error && <div className="flex flex-wrap items-center gap-2">
                <span role="status" className="text-sm">{items.length ? 'Recent plays may be out of date.' : 'Recent plays couldn’t load.'}</span>
                <button type="button" className="btn btn-ghost btn-sm" onClick={refresh}>Retry</button>
            </div>}
            {!loading && !error && !items.length && <p className="text-sm text-base-content/70">No recent plays in the last 24 hours.</p>}
            {!!items.length && <>
                {inMix && <p className="text-sm">Queueing is unavailable while the host’s player is in a Mix.</p>}
                {!state.playerOnline && <p className="text-sm">New requests will wait for the host’s player.</p>}
                <ul id={list} className="divide-y divide-base-300">
                    {(expanded ? items : items.slice(0, 3)).map((item) => {
                        const queued = state.queue.some(({ videoId }) => videoId === item.videoId);
                        const current = state.playerOnline && state.nowPlaying?.videoId === item.videoId;
                        const minutes = Math.floor((serverNow - Date.parse(item.startedAt)) / 60_000);
                        const ago = minutes < 1 ? 'Just now' : minutes < 60 ? relativeTime.format(-minutes, 'minute') : relativeTime.format(-Math.floor(minutes / 60), 'hour');
                        const disabledLabel = current ? 'Currently playing' : pending === item.videoId ? 'Queueing…' : undefined;
                        return <li key={item.playbackId} className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-2 py-2 sm:grid-cols-[auto_minmax(0,1fr)_auto]">
                            <TrackCover videoId={item.videoId} />
                            <div className="min-w-0">
                                <div className="break-words font-medium">{item.title}</div>
                                <div className="flex flex-wrap items-baseline gap-x-3 text-xs text-base-content/70">
                                    {item.artist && <span>{item.artist}</span>}
                                    <time dateTime={item.startedAt} title={new Date(item.startedAt).toLocaleString()} aria-label={new Date(item.startedAt).toLocaleString()}>{ago}</time>
                                </div>
                            </div>
                            <div className="col-start-2 sm:col-start-3">
                                <QueueButton title={item.title} queued={queued} busy={busy || !!pending || !!inMix} replay disabledLabel={disabledLabel} onAdd={() => {
                                    void act(async () => {
                                        setPending(item.videoId);
                                        try {
                                            await api.queueRecentPlay(token, item.playbackId);
                                            onRequested?.(item, 'end');
                                            return state.playerOnline ? 'Added to the shared queue.' : 'Added to the shared queue. Waiting for the host’s player.';
                                        } catch (cause) {
                                            if (cause instanceof ApiError && cause.status === 'recent-play-not-found') refresh();
                                            else if (!(cause instanceof ApiError) || cause.http === 409) refreshRoom();
                                            throw cause;
                                        } finally {
                                            setPending(undefined);
                                        }
                                    }, 'Could not confirm the request. Check Up Next before trying again.');
                                }} />
                            </div>
                        </li>;
                    })}
                </ul>
            </>}
        </div>
    </section>;
}
