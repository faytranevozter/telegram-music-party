import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import { ApiError, explain, type Control, type RelatedTrack, type Selection, type WebApi } from './api';
import { OwnerSetup } from './OwnerSetup';
import { RoomSettings } from './RoomSettings';
import { useRoom } from './use-room';
import { TrackCover } from './TrackCover';
import { coverSources, formatTrackDuration, queueTrackDisplay } from './track-art';

import { controlLabels, PlayerBar } from './PlaybackControls';
import { NowPlayingPanel, RoomPanelTabs, SearchResultsSkeleton, SearchTrackRow, SongSearchForm, UpNextPanel } from './RoomPanels';
import { RoomFlash, RoomHeader, type FlashMessage } from './RoomChrome';
import { findSelection, queueSelection, type SelectionSearch } from './queue-selection';
import { QueueActions } from './QueueActions';
import { AutoplayPreview } from './AutoplayPreview';
import { RelatedPanel } from './RelatedPanel';
import { LyricsPanel } from './LyricsPanel';
import { PlaybackProgress } from './PlaybackProgress';
import { RecentlyPlayedPanel } from './RecentlyPlayedPanel';
import { MyActivityPanel } from './MyActivityPanel';
import { HistoryDisclosure } from './HistoryDisclosure';
import { validSearchQuery } from './search-history';
import { browserRequests, browserSearches, type SavedRequest } from './browser-activity';

const playbackActions = Object.keys(controlLabels) as Control[];
const desktopQuery = '(min-width: 48rem)';
const searchPreviewLimit = 5;
function watchDesktop(onChange: () => void) {
    const media = window.matchMedia?.(desktopQuery);
    media?.addEventListener('change', onChange);
    return () => media?.removeEventListener('change', onChange);
}
const isDesktop = () => window.matchMedia?.(desktopQuery).matches ?? false;
const showAutoplayKey = 'ytparty-show-autoplay';

export function Room({ api, token, onLeave, onRevoked: revoke }: {api: WebApi; token: string; onLeave: () => void; onRevoked: () => void}) {
    const closingRoom = useRef(false);
    const pending = useRef<AbortController | undefined>(undefined);
    const pendingSelection = useRef<AbortController | undefined>(undefined);
    const onRevoked = useCallback(() => {
        if (closingRoom.current) return;
        pending.current?.abort();
        revoke();
    }, [revoke]);
    const { state, live, clock, error, refresh, refusedRequest, dismissRefusedRequest } = useRoom(api, token, onRevoked);
    const [showLyrics, setShowLyrics] = useState(false);
    const [fullscreenLyrics, setFullscreenLyrics] = useState(false);
    const lyricsId = useId();
    const [query, setQuery] = useState('');
    const [type, setType] = useState<'song' | 'video'>('song');
    const [results, setResults] = useState<Selection[] | null>(null);
    const [showAllResults, setShowAllResults] = useState(false);
    const searchResultsId = useId();
    const [selectionSearch, setSelectionSearch] = useState<SelectionSearch | null>(null);
    const [searching, setSearching] = useState(false);
    const [busy, setBusy] = useState(false);
    const [actionFeedback, setFeedback] = useState<FlashMessage | null>(null);
    const feedback: FlashMessage | null = refusedRequest
        ? { text: `“${refusedRequest.title}” couldn’t play on the host’s player and was removed from the queue. Try another version.`, tone: 'error' }
        : actionFeedback;
    const dismissFeedback = useCallback(() => {
        if (refusedRequest) dismissRefusedRequest();
        setFeedback(null);
    }, [refusedRequest, dismissRefusedRequest]);
    const [confirmLeave, setConfirmLeave] = useState(false);
    const [leaving, setLeaving] = useState(false);
    const [panel, setPanel] = useState<'search' | 'queue'>('search');
    const [showAutoplay, setShowAutoplay] = useState(() => {
        try { return window.localStorage.getItem(showAutoplayKey) === 'true'; }
        catch { return false; }
    });
    const desktop = useSyncExternalStore(watchDesktop, isDesktop, () => false);
    const searchHeading = useRef<HTMLHeadingElement>(null);
    const mounted = useRef(true);
    const inMix = state?.playerOnline && state.playerState?.mix === true;
    useEffect(() => { mounted.current = true; return () => { mounted.current = false; pending.current?.abort(); pendingSelection.current?.abort(); }; }, []);
    function changeShowAutoplay(checked: boolean) {
        setShowAutoplay(checked);
        try { window.localStorage.setItem(showAutoplayKey, String(checked)); }
        catch { /* The toggle still works when storage is unavailable. */ }
    }
    function resetSearch() {
        pending.current?.abort();
        setSearching(false);
        setResults(null);
        setShowAllResults(false);
    }
    const videoSearch = state?.capabilities.videoSearch === true;
    async function runSearch(selection: SelectionSearch) {
        if (!validSearchQuery(selection.query)) {
            setFeedback({ text: 'Enter a search between 3 and 200 characters without control characters.', tone: 'error' });
            return;
        }
        if (selection.type === 'video' && !videoSearch) {
            setFeedback({ text: 'Video search is disabled in this room.', tone: 'error' });
            return;
        }
        resetSearch();
        const abort = new AbortController();
        const searchedAt = Date.now();
        const generation = browserSearches.generation();
        pending.current = abort; setSearching(true); setFeedback(null);
        try {
            const found = await api.search(token, selection.query.trim(), selection.type, abort.signal);
            if (!abort.signal.aborted) {
                if (generation === browserSearches.generation()) {
                    browserSearches.record({ query: selection.query, type: selection.type, searchedAt });
                }
                setResults(found);
                setSelectionSearch({ ...selection, query: selection.query.trim() });
            }
        } catch (cause) {
            if (abort.signal.aborted) return;
            if (selection.type === 'video' && cause instanceof ApiError && cause.http === 403) {
                setFeedback({ text: 'Video search is disabled in this room.', tone: 'error' });
                refresh();
            } else report(cause, 'Search is unavailable. Try again.');
        } finally { if (!abort.signal.aborted) setSearching(false); }
    }
    function search(event: FormEvent) {
        event.preventDefault();
        void runSearch({ query, type: videoSearch ? type : 'song' });
    }
    function searchAgain(selection: SelectionSearch) {
        setQuery(selection.query);
        setType(selection.type);
        searchHeading.current?.focus();
        void runSearch(selection);
    }
    function report(cause: unknown, fallback?: string) {
        if (cause instanceof ApiError && cause.http === 401) onRevoked();
        else setFeedback({ text: explain(cause, fallback), tone: 'error' });
    }
    async function act(action: () => Promise<string>, fallback?: string) {
        if (busy) return;
        setBusy(true); setFeedback(null);
        try { const message = await action(); if (mounted.current) { setFeedback({ text: message, tone: 'success' }); refresh(); } }
        catch (cause) { if (mounted.current) report(cause, fallback); }
        finally { if (mounted.current) setBusy(false); }
    }
    function onRequested({ title, artist, videoId, thumbnailUrl }: Pick<SavedRequest, 'title' | 'artist' | 'videoId' | 'thumbnailUrl'>, position: SavedRequest['position'], search?: SelectionSearch) {
        browserRequests.record({ title, artist, videoId, thumbnailUrl, search, position, requestedAt: Date.now() });
    }
    function requestTrack(position: SavedRequest['position'], select: (signal: AbortSignal) => Promise<{ song: Selection; search: SelectionSearch }>) {
        if (busy || inMix) return;
        const request = new AbortController();
        pendingSelection.current = request;
        void act(async () => {
            const { song, search } = await select(request.signal);
            request.signal.throwIfAborted();
            await queueSelection(api, token, song, position, search, request.signal);
            onRequested({ title: song.title, artist: song.artistName ?? song.channelName, videoId: song.videoId, thumbnailUrl: song.thumbnailUrl }, position, search);
            return position === 'next' ? 'Added to Play Next.' : 'Added to the shared queue.';
        }, 'Could not add this track. Try again.');
    }
    function addTrack(song: Selection, position: SavedRequest['position']) {
        if (!selectionSearch) return;
        requestTrack(position, async () => ({ song, search: selectionSearch }));
    }
    async function addRelated(track: RelatedTrack, reload: () => void) {
        if (busy || inMix) return;
        await act(async () => {
            try {
                await api.queue(token, track.selectionId, 'end');
            } catch (cause) {
                if (cause instanceof ApiError && cause.status === 'selection-not-found') reload();
                throw cause;
            }
            onRequested(track, 'end');
            return 'Added to the shared queue.';
        }, 'Could not add this track. Try again.');
    }
    function requestAgain(item: SavedRequest, position: SavedRequest['position']) {
        const { videoId } = item;
        if (!videoId) return;
        requestTrack(position, async (signal) => {
            const query = [...[item.title, item.artist].filter(Boolean).join(' ').replace(/\p{Cc}/gu, ' ').trim()].slice(0, 200).join('');
            const songs: SelectionSearch = { query: item.search?.query ?? query, type: 'song' };
            const search = item.search && videoSearch ? item.search : songs;
            const song = await findSelection(api, token, videoId, search, signal);
            if (song) return { song, search };
            if (!item.search && videoSearch) {
                const videos = { ...songs, type: 'video' } as const;
                const video = await findSelection(api, token, videoId, videos, signal);
                if (video) return { song: video, search: videos };
            }
            throw new ApiError(404, 'track-unavailable');
        });
    }
    const playerState = state?.playerOnline ? state.playerState : null;
    const trackClock = state?.playerOnline && clock?.track && clock.track.videoId === state.nowPlaying?.videoId ? clock : undefined;
    const lyricsTrackId = trackClock?.track?.trackId;
    const lyricsEnabled = state?.syncedLyrics ?? Boolean(state?.playbackClock);
    const playbackStatus = playerState?.adPlaying ? 'Ad playing'
        : playerState?.state === 'paused' ? 'Paused'
        : playerState?.state === 'playing' ? 'Now playing'
        : playerState?.state === 'standby' ? 'Standing by'
        : 'Playback status unavailable';
    const muteStatus = playerState?.muted ? ' · Muted' : '';
    const control = (action: Control) => void act(async () => {
        await api.control(token, action);
        return `${controlLabels[action]} sent to player.`;
    });
    const closesRoom = state?.role === 'owner' && !state.telegramHost;
    async function confirmRoomLeave() {
        if (closingRoom.current || !state) return;
        if (closesRoom) {
            closingRoom.current = true;
            setLeaving(true);
            try {
                await api.closeRoom(token);
            } catch (cause) {
                if (!(cause instanceof ApiError && cause.http === 401)) {
                    closingRoom.current = false;
                    setLeaving(false);
                    report(cause, 'Could not close the room. Try again.');
                    return;
                }
            }
        }
        pending.current?.abort();
        onLeave();
    }
    return <section className="room">
        <RoomHeader name={state?.name ?? 'Listening room'} role={state ? state.role === 'owner' ? 'Host' : 'Guest' : undefined} connection={state ? { label: state.playerOnline ? 'Player connected' : 'Player offline', online: state.playerOnline } : undefined}>
            <button type="button" className="btn btn-ghost btn-sm" disabled={!state || leaving} onClick={() => setConfirmLeave(true)}>Leave room</button>
        </RoomHeader>
        {confirmLeave && <div className="alert alert-warning">
            <p role="alert">{closesRoom
                ? 'Leaving permanently closes this room, deletes its queue and history, and disconnects its guests and player.'
                : state?.telegramHost
                    ? 'Leave this browser session? The Telegram room will stay open. To return as host, request a new link in Telegram.'
                    : 'Leave this room and return to the homepage? You can rejoin with a current invite.'}</p>
            <div className="actions">
                <button type="button" className="btn btn-sm" disabled={leaving} onClick={() => void confirmRoomLeave()}>{leaving ? 'Closing room…' : 'Confirm leave'}</button>
                <button type="button" className="btn btn-ghost btn-sm" disabled={leaving} onClick={() => setConfirmLeave(false)}>Stay in room</button>
            </div>
        </div>}
        {state?.role === 'owner' && <OwnerSetup api={api} token={token} onRevoked={onRevoked} onFlash={setFeedback}><RoomSettings api={api} token={token} onRevoked={onRevoked} onFlash={setFeedback} telegramHost={state.telegramHost} /></OwnerSetup>}
        {error && <div className="alert alert-error" role="alert">{error} <button className="btn btn-sm" onClick={refresh}>Retry connection</button></div>}
        {!state ? !error && <p role="status">Opening the room…</p> : <>
            <NowPlayingPanel
                cover={state.nowPlaying && <TrackCover key={state.nowPlaying.videoId} videoId={state.nowPlaying.videoId} large />}
                artworkSource={state.playerOnline ? coverSources(state.nowPlaying?.videoId)[0] : undefined}
                status={`${playbackStatus}${muteStatus}`}
                title={state.nowPlaying?.title ?? (state.playerOnline ? 'Nothing playing yet' : 'Player offline')}
                description={state.nowPlaying?.artist || (state.playerOnline ? 'Songs play through the host’s extension.' : 'You can still add songs to the queue.')}
                requesterLabel={state.nowPlaying?.requesterLabel}
                voteProgress={state.voteProgress}
                playbackProgress={live && !playerState?.adPlaying && playerState?.state !== 'standby' && trackClock?.sample && <PlaybackProgress key={trackClock.sample.trackId} clock={trackClock} />}
                controls={<PlayerBar
                        paused={playerState ? playerState.state !== 'playing' : state.playerOnline ? null : true}
                        muted={playerState?.muted ?? false}
                        volume={playerState?.volume}
                        disabled={busy || !state.playerOnline}
                        disabledControls={playbackActions.filter((action) => !state.capabilities.controls.includes(action))}
                        lyrics={lyricsEnabled ? { open: showLyrics, panelId: lyricsId, onToggle: () => setShowLyrics((open) => !open) } : undefined}
                        skipVote={{ hasVoted: state.voteProgress?.hasVoted, onVote: () => void act(async () => {
                            const result = await api.vote(token);
                            return result.status === 'passed' ? 'The room voted to skip.' : `Vote recorded (${result.count}/${result.required}).`;
                        }) }}
                        onControl={control}
                />}
            />
            {lyricsEnabled && showLyrics && <LyricsPanel key={lyricsTrackId ?? 'waiting'} id={lyricsId} api={api} token={token}
                trackId={lyricsTrackId} clock={trackClock} live={live} playerOnline={state.playerOnline}
                hasTrack={Boolean(state.nowPlaying)} adPlaying={playerState?.adPlaying === true} onRevoked={onRevoked}
                fullscreen={fullscreenLyrics} onFullscreenChange={setFullscreenLyrics} track={state.nowPlaying}
                transport={{ paused: playerState?.state !== 'playing', disabled: busy || !state.playerOnline,
                    allowed: state.capabilities.controls, onControl: control }} />}
            {inMix && <div className="alert alert-warning alert-soft" role="status">
                <svg aria-hidden="true" className="size-5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><circle cx="12" cy="12" r="9" /><path d="M12 8v5m0 3h.01" /></svg>
                <div>
                    <p className="font-semibold">Queue requests are paused during Mix or Radio</p>
                    <p className="text-sm">The host can use <strong>More → Refresh queue</strong> to switch to autoplay and take requests again.</p>
                </div>
            </div>}
            {!live && !error && <div className="flex flex-wrap items-center gap-2 text-sm"><span role="status">Live updates disconnected</span><button className="btn btn-outline btn-sm" onClick={refresh}>Reconnect live updates</button></div>}
            <RoomPanelTabs panel={panel} count={state.queue.length} onChange={setPanel} />
            <div className="room-columns">
                <div className={`gap-4 ${panel === 'search' ? 'grid' : 'hidden md:grid'}`}>
                <section className="card card-border bg-base-100" aria-labelledby="search-title"><div className="card-body gap-4 p-4 sm:p-6">
                    <header>
                        <h2 id="search-title" ref={searchHeading} tabIndex={-1}>Find a song</h2>
                        <p className="text-xs text-base-content/70">Search by song or artist to add to the queue</p>
                    </header>
                    <SongSearchForm query={query} searching={searching} onChange={(value) => { resetSearch(); setQuery(value); }} onSearch={search}>
                        {state.capabilities.videoSearch && <select aria-label="Search type" className="select join-item w-auto shrink-0" value={type} onChange={(event) => { resetSearch(); setType(event.target.value === 'video' ? 'video' : 'song'); }}><option value="song">Songs</option><option value="video">Videos</option></select>}
                    </SongSearchForm>
                    {results?.length === 0 && <p>No results. Try a different song or artist.</p>}
                    {searching ? <SearchResultsSkeleton /> : <ul id={searchResultsId} className="list -mx-2" aria-label="Search results">{(showAllResults ? results : results?.slice(0, searchPreviewLimit))?.map((song) => {
                        const duration = formatTrackDuration(song.durationSeconds);
                        const queued = state.queue.some((track) => track.videoId === song.videoId);
                        return <SearchTrackRow key={song.selectionId} cover={<TrackCover videoId={song.videoId} thumbnailUrl={song.thumbnailUrl} />} title={song.title} detail={`${song.artistName ?? song.channelName ?? 'Unknown artist'}${duration ? ` · ${duration}` : ''}`} actions={<QueueActions title={song.title} queued={queued} busy={busy || !!inMix} playNext={state.capabilities.playNext} remaining={state.capabilities.playNextRemaining} onAdd={(position) => addTrack(song, position)} />} />; })}</ul>}
                    {results && results.length > searchPreviewLimit && <div>
                        <HistoryDisclosure expanded={showAllResults} controls={searchResultsId} onToggle={() => setShowAllResults(!showAllResults)}>
                            {showAllResults ? 'Show fewer results' : `Show ${results.length - searchPreviewLimit} more results`}
                        </HistoryDisclosure>
                    </div>}
                    {state.capabilities.playNext && state.capabilities.playNextRemaining !== null && <p>Play Next uses left today: {state.capabilities.playNextRemaining}</p>}
                </div></section>
                    <MyActivityPanel videoSearch={videoSearch} onSearchAgain={searchAgain} requestActions={(item) => item.videoId
                        ? <QueueActions replay title={item.title} queued={state.queue.some((track) => track.videoId === item.videoId)} busy={busy || !!inMix}
                            playNext={state.capabilities.playNext} remaining={state.capabilities.playNextRemaining} onAdd={(position) => requestAgain(item, position)} />
                        : <span className="text-xs text-base-content/70">Search for this track to request it again.</span>} />
                </div>
                <div className={`gap-4 ${panel === 'queue' ? 'grid' : 'hidden md:grid'}`}>
                    <UpNextPanel hiddenOnMobile={false} tracks={state.queue.map((track, index) => ({ key: `${track.videoId}:${index}`, videoId: track.videoId, ...queueTrackDisplay(track.title), requesterLabel: track.requesterLabel }))}
                        related={(active) => <RelatedPanel key={`${token}:${state.playerOnline}:${trackClock?.track?.trackId ?? ''}`} api={api} token={token}
                            active={active && (desktop || panel === 'queue')} online={state.playerOnline} trackId={trackClock?.track?.trackId}
                            queue={state.queue} busy={busy || !!inMix} onRevoked={onRevoked} onAdd={addRelated} />}
                        autoplayToggle={<label className="flex w-fit items-center gap-2 text-sm"><input className="toggle toggle-sm" type="checkbox" checked={showAutoplay} onChange={(event) => changeShowAutoplay(event.target.checked)} /> Show autoplay</label>}
                        autoplayPreview={showAutoplay && (desktop || panel === 'queue') && <AutoplayPreview api={api} token={token} online={state.playerOnline} onRevoked={onRevoked} />} />
                    {state.recentlyPlayedRevision !== undefined && <RecentlyPlayedPanel key={token} api={api} token={token} state={state} live={live} busy={busy} act={act} refreshRoom={refresh} onRevoked={onRevoked} onRequested={onRequested} />}
                </div>
            </div>
        </>}
        <RoomFlash message={feedback} onDismiss={dismissFeedback} />
    </section>;
}
