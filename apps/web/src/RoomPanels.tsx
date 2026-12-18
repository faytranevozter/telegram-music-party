import { useEffect, useId, useState, type FormEvent, type ReactNode } from 'react';
import { sampleArtworkGradient } from './artwork-gradient';
import { TrackCover } from './TrackCover';

type RoomPanel = 'search' | 'queue';

export function RoomPanelTabs({ panel, count, onChange }: { panel: RoomPanel; count: number; onChange: (panel: RoomPanel) => void }) {
    return <div className="tabs tabs-box md:hidden" role="group" aria-label="Room view">
        <button type="button" className={`tab ${panel === 'search' ? 'tab-active' : ''}`} aria-pressed={panel === 'search'} onClick={() => onChange('search')}>Find a song</button>
        <button type="button" className={`tab ${panel === 'queue' ? 'tab-active' : ''}`} aria-pressed={panel === 'queue'} onClick={() => onChange('queue')}>Up next <span className="badge badge-sm ml-2">{count}</span></button>
    </div>;
}

export function SongSearchForm({ query, searching = false, onChange, onSearch, children }: {
    query: string;
    searching?: boolean;
    onChange: (query: string) => void;
    onSearch: (event: FormEvent<HTMLFormElement>) => void;
    children?: ReactNode;
}) {
    return <form onSubmit={onSearch}>
        <div className="join flex w-full">
            <input className="input join-item min-w-0 flex-1" type="search" aria-label="Song or artist" placeholder="Song or artist" required maxLength={200} value={query} onChange={(event) => onChange(event.target.value)} />
            {children}
            <button className="btn btn-primary join-item shrink-0" disabled={searching || [...query.trim()].length < 3}>{searching ? 'Searching…' : 'Search'}</button>
        </div>
    </form>;
}

export function NowPlayingPanel({ cover, artworkSource, status = 'Now playing', title, description, requesterLabel, controls, playbackProgress, voteProgress }: {
    cover?: ReactNode;
    artworkSource?: string;
    status?: string;
    title: string;
    description?: string;
    requesterLabel?: string;
    controls: ReactNode;
    playbackProgress?: ReactNode;
    voteProgress?: { count: number; required: number };
}) {
    const [artwork, setArtwork] = useState<{ source: string; gradient: string }>();
    useEffect(() => {
        setArtwork(undefined);
        if (!artworkSource) return;
        let current = true;
        void sampleArtworkGradient(artworkSource).then((gradient) => {
            if (current && gradient) setArtwork({ source: artworkSource, gradient });
        });
        return () => { current = false; };
    }, [artworkSource]);
    const gradient = artwork && artwork.source === artworkSource ? artwork.gradient : undefined;
    return <section className="card bg-neutral text-neutral-content" aria-label="Now playing" style={gradient ? { backgroundImage: gradient } : undefined}>
        <div className="card-body flex-row items-center gap-4 p-4 sm:p-5">
            {cover}
            <div className="min-w-0 grow">
                <p className="text-sm opacity-80">{status}</p>
                <h2>{title}</h2>
                {description && <p className="text-sm opacity-80">{description}</p>}
                {requesterLabel && <p className="break-words text-sm opacity-80">Requested by {requesterLabel}</p>}
            </div>
        </div>
        {playbackProgress}
        <div className="px-(--player-gutter) pb-4 [--player-gutter:1rem] sm:[--player-gutter:1.25rem]">{controls}</div>
        {voteProgress && voteProgress.count > 0 && <div className="border-t border-neutral-content/20 px-4 py-4 sm:px-5">
            <SkipVoteProgress {...voteProgress} />
        </div>}
    </section>;
}

export function SearchTrackRow({ cover, title, detail, actions }: {
    cover: ReactNode;
    title: string;
    detail?: ReactNode;
    actions?: ReactNode;
}) {
    return <li className={`list-row grid-cols-[auto_minmax(0,1fr)] items-start gap-3 ${actions ? 'sm:grid-cols-[auto_minmax(0,1fr)_auto]' : ''}`}>
        <div className="self-start">{cover}</div>
        <div className="min-w-0">
            <p className="break-words font-semibold [text-box:trim-start_cap_alphabetic]">{title}</p>
            {detail && <div className="break-words text-sm text-base-content/70">{detail}</div>}
        </div>
        {actions && <div className="col-span-2 row-start-2 flex flex-row flex-wrap items-center gap-2 sm:col-span-1 sm:row-start-1 sm:justify-end">{actions}</div>}
    </li>;
}

export function SearchResultsSkeleton() {
    return <div role="status">
        <span className="sr-only">Loading search results</span>
        <ul className="list -mx-2" aria-hidden="true">
            {Array.from({ length: 3 }, (_, index) => <li key={index} className="list-row grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3">
                <div className="skeleton size-11 rounded-lg motion-reduce:animate-none" />
                <div className="grid min-w-0 gap-2">
                    <div className="skeleton h-3 w-4/5 max-w-44 motion-reduce:animate-none" />
                    <div className="skeleton h-2.5 w-1/2 max-w-28 motion-reduce:animate-none" />
                </div>
                <div className="skeleton h-8 w-16 rounded-field motion-reduce:animate-none" />
            </li>)}
        </ul>
    </div>;
}

type QueueDisplayTrack = { key: string; title: string; detail?: string; requesterLabel?: string; videoId?: string };

export function QueueTrackList({ tracks, label, markNext = false }: { tracks: readonly QueueDisplayTrack[]; label: string; markNext?: boolean }) {
    return <ol className="list -mx-2" aria-label={label}>
        {tracks.map(({ key, title, detail, requesterLabel, videoId }, index) => <SearchTrackRow key={key} title={title} cover={<TrackCover videoId={videoId} />}
            detail={<>
                {detail && <p>{detail}</p>}
                {requesterLabel && <p>Requested by {requesterLabel}</p>}
                {markNext && index === 0 && <span className="badge badge-primary badge-soft badge-sm mt-1">Next to play</span>}
            </>} />)}
    </ol>;
}

function SkipVoteProgress({ count, required }: { count: number; required: number }) {
    return <div className="grid w-full gap-2.5">
        <div className="flex items-center justify-between gap-2 text-sm">
            <span className="font-medium">Skip vote</span>
            <span className="badge badge-outline badge-sm rounded-full border-neutral-content/25 bg-neutral-content/5 px-2.5 text-neutral-content tabular-nums" role="status">{count} / {required} votes</span>
        </div>
        <progress className="progress progress-primary h-2.5 w-full bg-neutral-content/15" aria-label="Skip vote progress" max={required} value={Math.min(count, required)} />
    </div>;
}

export function UpNextPanel({ tracks, hiddenOnMobile, autoplayToggle, autoplayPreview, related, children }: {
    tracks: readonly QueueDisplayTrack[];
    hiddenOnMobile: boolean;
    autoplayToggle?: ReactNode;
    autoplayPreview?: ReactNode;
    related?: (active: boolean) => ReactNode;
    children?: ReactNode;
}) {
    const id = useId();
    const [tab, setTab] = useState<'queue' | 'related'>('queue');
    const showingRelated = !!related && tab === 'related';
    return <section className={`card border border-base-300 bg-base-100 ${hiddenOnMobile ? 'hidden md:flex' : ''}`} aria-label="Up next">
        <div className="card-body gap-4 p-4 sm:p-6">
            <header className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                <div>
                    <h2>Up next</h2>
                    <p className="text-xs text-base-content/70">Songs queued for this room</p>
                </div>
                <span className="badge badge-outline">{tracks.length} {tracks.length === 1 ? 'song' : 'songs'}</span>
            </header>
            {related && <div className="tabs tabs-box" role="tablist" aria-label="Up next views">
                {(['queue', 'related'] as const).map((name) => <button key={name} type="button" role="tab"
                    id={`${id}-${name}`} aria-controls={`${id}-${name}-panel`} aria-selected={tab === name}
                    tabIndex={tab === name ? 0 : -1} className={`tab ${tab === name ? 'tab-active' : ''}`}
                    onClick={() => setTab(name)} onKeyDown={(event) => {
                        const next = event.key === 'Home' ? 'queue' : event.key === 'End' ? 'related'
                            : ['ArrowLeft', 'ArrowRight'].includes(event.key) ? name === 'queue' ? 'related' : 'queue' : null;
                        if (!next) return;
                        event.preventDefault();
                        setTab(next);
                        document.getElementById(`${id}-${next}`)?.focus();
                    }}>{name === 'queue' ? 'Queue' : 'Related'}</button>)}
            </div>}
            <div className={showingRelated ? 'hidden' : 'grid gap-4'} role={related ? 'tabpanel' : undefined}
                id={`${id}-queue-panel`} aria-labelledby={related ? `${id}-queue` : undefined}>
                {autoplayToggle}
                {tracks.length ? <QueueTrackList tracks={tracks} label="Playback order" markNext /> : <p className="text-sm text-base-content/70">No songs queued. Add one from search.</p>}
                {!showingRelated && autoplayPreview}
            </div>
            {related && <div id={`${id}-related-panel`} aria-labelledby={`${id}-related`} role="tabpanel" hidden={!showingRelated}>{related(showingRelated)}</div>}
            {children && <div className="card-actions flex-col items-start gap-3 border-t border-base-300 pt-4">{children}</div>}
        </div>
    </section>;
}
