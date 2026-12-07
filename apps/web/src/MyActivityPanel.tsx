import { useId, useState, type ReactNode } from 'react';
import { browserRequests, browserSearches, type SavedRequest } from './browser-activity';
import { HistoryDisclosure } from './HistoryDisclosure';
import type { SelectionSearch } from './queue-selection';
import { searchKey } from './search-history';
import { useBrowserHistory } from './use-browser-history';
import { SearchTrackRow } from './RoomPanels';
import { TrackCover } from './TrackCover';
import { QueueIcon } from './QueueActions';

const requestDay = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const requestTime = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });

function RequestDetails({ artist, position, requestedAt }: SavedRequest) {
    const date = new Date(requestedAt);
    const today = new Date();
    const yesterday = new Date(today);
    yesterday.setDate(today.getDate() - 1);
    const day = date.toDateString() === today.toDateString() ? 'Today'
        : date.toDateString() === yesterday.toDateString() ? 'Yesterday' : requestDay.format(date);
    const label = position === 'next' ? 'Requested with Play Next' : 'Requested at the end of the queue';

    return <>
        {artist && <span className="block">{artist}</span>}
        <span className="mt-0.5 inline-flex items-center gap-1.5 text-xs">
            <span title={label}>
                <QueueIcon next={position === 'next'} />
                <span className="sr-only">{label}</span>
            </span>
            <time dateTime={date.toISOString()} title={date.toLocaleString()}>{day} · {requestTime.format(date)}</time>
        </span>
    </>;
}

export function MyActivityPanel({ videoSearch, onSearchAgain, requestActions }: {
    videoSearch: boolean;
    onSearchAgain: (search: SelectionSearch) => void;
    requestActions: (request: SavedRequest) => ReactNode;
}) {
    const content = useId();
    const heading = useId();
    const [expanded, setExpanded] = useState(false);
    const [view, setView] = useState<'requests' | 'searches'>('requests');
    const requests = useBrowserHistory(browserRequests);
    const searches = useBrowserHistory(browserSearches);

    return <section className="card card-border bg-base-100" aria-labelledby={heading}>
        <header className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 p-4 sm:px-6">
            <div>
                <h2 id={heading} className="card-title">My activity</h2>
                <p className="text-xs text-base-content/70">Recent requests and searches in this browser</p>
            </div>
            <HistoryDisclosure expanded={expanded} controls={content} onToggle={() => setExpanded(!expanded)}>
                <span className="sr-only">My activity</span>
                <span aria-hidden="true">{expanded ? 'Hide' : 'Show'}</span>
            </HistoryDisclosure>
        </header>
        <div id={content} hidden={!expanded}>
            {expanded && <div className="card-body gap-2 p-4 pt-0 sm:px-6">
                <div className="flex flex-wrap gap-1" role="group" aria-label="Activity view">
                    <button type="button" className={`btn btn-ghost btn-sm ${view === 'requests' ? 'btn-active' : ''}`} aria-pressed={view === 'requests'} onClick={() => setView('requests')}>Requests</button>
                    <button type="button" className={`btn btn-ghost btn-sm ${view === 'searches' ? 'btn-active' : ''}`} aria-pressed={view === 'searches'} onClick={() => setView('searches')}>Searches</button>
                </div>
                {view === 'requests' ? <>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-xs text-base-content/70">Last 7 days in this browser</p>
                        <button type="button" className="btn btn-ghost btn-sm" disabled={!requests.length} onClick={browserRequests.clear}>Clear requests</button>
                    </div>
                    {!requests.length && <p className="text-sm text-base-content/70">No requests in the last 7 days.</p>}
                    {!!requests.length && <ul className="list -mx-2" aria-label="Request history">
                        {requests.map((item, index) => <SearchTrackRow key={`${item.requestedAt}:${index}`} title={item.title}
                            cover={<TrackCover videoId={item.videoId} thumbnailUrl={item.thumbnailUrl} />}
                            detail={<RequestDetails {...item} />}
                            actions={requestActions(item)} />)}
                    </ul>}
                </> : <>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-xs text-base-content/70">Last 24 hours in this browser</p>
                        <button type="button" className="btn btn-ghost btn-sm" onClick={browserSearches.clear} disabled={!searches.length}>Clear searches</button>
                    </div>
                    {!searches.length && <p className="text-sm text-base-content/70">No searches in the last 24 hours.</p>}
                    {!!searches.length && <ul className="list -mx-2">
                        {searches.map((entry) => {
                            const blocked = entry.type === 'video' && !videoSearch;
                            const action = blocked ? 'Search songs' : 'Search again';
                            return <li key={searchKey(entry)} className="list-row grid-cols-[minmax(0,1fr)_auto] items-start gap-3">
                                <div className="min-w-0">
                                    <p className="whitespace-pre-wrap break-words font-medium">{entry.query}</p>
                                    <p className="text-xs text-base-content/70">{blocked ? 'Video search is disabled in this room.' : entry.type === 'video' ? 'Videos' : 'Songs'}</p>
                                </div>
                                <button type="button" className="btn btn-ghost btn-sm" aria-label={`${action}: ${entry.query}`} onClick={() => onSearchAgain({ query: entry.query, type: blocked ? 'song' : entry.type })}>{action}</button>
                            </li>;
                        })}
                    </ul>}
                </>}
            </div>}
        </div>
    </section>;
}
