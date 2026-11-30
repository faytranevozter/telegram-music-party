import { useEffect, useRef, useState } from 'react';
import { ApiError, type LyricLine, type LyricsResult, type WebApi } from './api';
import type { ReceivedClock } from './use-room';
import { playbackPosition } from './playback-clock';

export function activeLyric(lines: LyricLine[], position: number | null) {
    if (position === null) return -1;
    for (let index = lines.length - 1; index >= 0; index--) {
        const { startMs, endMs } = lines[index];
        if (startMs <= position && (endMs === undefined || position < endMs)) return index;
    }
    return -1;
}

export function LyricsPanel({ id, api, token, trackId, clock, live, playerOnline, hasTrack, adPlaying, onRevoked, fullscreen, onFullscreenChange }: {
    id: string;
    api: WebApi;
    token: string;
    trackId?: string;
    clock?: ReceivedClock;
    live: boolean;
    playerOnline: boolean;
    hasTrack: boolean;
    adPlaying: boolean;
    onRevoked: () => void;
    fullscreen: boolean;
    onFullscreenChange: (fullscreen: boolean) => void;
}) {
    const [result, setResult] = useState<LyricsResult>();
    const [failed, setFailed] = useState(false);
    const [attempt, setAttempt] = useState(0);
    const [following, setFollowing] = useState(true);
    const [now, setNow] = useState(() => performance.now());
    const scroller = useRef<HTMLDivElement>(null);
    const currentLine = useRef<HTMLLIElement>(null);
    const dialog = useRef<HTMLDialogElement>(null);
    const fullscreenButton = useRef<HTMLButtonElement>(null);
    const restoreFocus = useRef(false);
    const shouldLoad = Boolean(trackId && live && !adPlaying && !failed && (!result || result.status === 'waiting'));

    useEffect(() => {
        if (fullscreen) {
            if (dialog.current && !dialog.current.open) dialog.current.showModal();
        } else if (restoreFocus.current) {
            fullscreenButton.current?.focus();
            restoreFocus.current = false;
        }
    }, [fullscreen]);

    function exitFullscreen() {
        restoreFocus.current = true;
        onFullscreenChange(false);
    }

    useEffect(() => {
        if (!shouldLoad) return;
        const controller = new AbortController();
        void api.lyrics(token, controller.signal).then((lyrics) => {
            if (controller.signal.aborted) return;
            if ('trackId' in lyrics && lyrics.trackId !== trackId) setResult({ status: 'waiting' });
            else setResult(lyrics);
        }).catch((error: unknown) => {
            if (controller.signal.aborted) return;
            if (error instanceof ApiError && error.http === 401) onRevoked();
            else setFailed(true);
        });
        return () => controller.abort();
    }, [api, token, trackId, attempt, shouldLoad, onRevoked]);

    const loaded = result?.status === 'ok';
    useEffect(() => {
        if (!loaded || !live) return;
        const timer = window.setInterval(() => setNow(performance.now()), 100);
        return () => window.clearInterval(timer);
    }, [loaded, live]);

    const position = live && !adPlaying ? playbackPosition(clock, now) : null;
    const active = loaded ? activeLyric(result.lines, position) : -1;
    useEffect(() => {
        const view = scroller.current;
        const line = currentLine.current;
        if (!following || !view || !line) return;
        const offset = line.getBoundingClientRect().top - view.getBoundingClientRect().top;
        view.scrollTop += offset - (view.clientHeight - line.offsetHeight) / 2;
    }, [active, following, fullscreen]);

    function retry() {
        setResult(undefined);
        setFailed(false);
        setAttempt((previous) => previous + 1);
    }

    const unavailable = failed || result?.status === 'unavailable' || result?.status === 'waiting';
    const message = !live ? 'Reconnecting to the room…'
        : adPlaying ? 'Lyrics will sync again after the ad.'
        : !playerOnline ? 'Connect the host player to see synced lyrics.'
        : !hasTrack ? 'Play a song to see synced lyrics.'
        : !trackId ? 'Waiting for playback from an up-to-date host extension.'
        : unavailable ? 'Lyrics are temporarily unavailable.'
        : result?.status === 'not-found' ? 'No synced lyrics found for this track.'
        : result?.status === 'disabled' ? 'Synced lyrics are disabled for this server.'
        : loaded ? position === null ? 'Waiting for the host’s playback position…' : ''
        : 'Loading synced lyrics…';

    const content = <>
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                    <h2>Lyrics</h2>
                    {loaded && <p className="text-sm text-base-content/70">Source: {result.source}</p>}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    {loaded && <button type="button" className="btn btn-ghost btn-sm" onClick={() => setFollowing(!following)}>{following ? 'Pause auto-scroll' : 'Resume auto-scroll'}</button>}
                    {live && trackId && unavailable && <button type="button" className="btn btn-sm" onClick={retry}>Retry lyrics</button>}
                    <button ref={fullscreenButton} type="button" className="btn btn-ghost btn-sm" autoFocus={fullscreen}
                        aria-haspopup={fullscreen ? undefined : 'dialog'} onClick={() => fullscreen ? exitFullscreen() : onFullscreenChange(true)}>
                        <svg aria-hidden="true" viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                            <path d={fullscreen ? 'M9 3v6H3m12-6v6h6M3 15h6v6m12-6h-6v6' : 'M9 3H3v6m12-6h6v6M3 15v6h6m12-6v6h-6'} />
                        </svg>
                        {fullscreen ? 'Exit fullscreen' : 'Fullscreen'}
                    </button>
                </div>
            </div>
            {message && <p className="text-sm text-base-content/75" role="status">{message}</p>}
            {loaded && <div ref={scroller} tabIndex={0} role="region" aria-label="Lyric lines" className={`overflow-y-auto overscroll-contain rounded-field focus-visible:outline-2 ${fullscreen ? 'min-h-0 flex-1' : 'max-h-72'}`}
                onWheel={() => setFollowing(false)} onTouchMove={() => setFollowing(false)}
                onKeyDown={(event) => {
                    if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)) setFollowing(false);
                }}>
                <ol className={fullscreen ? 'mx-auto max-w-4xl space-y-2 py-4 text-2xl leading-snug sm:text-4xl' : 'space-y-1 py-2 text-lg leading-snug sm:text-xl'}>
                    {result.lines.map((line, index) => <li key={`${line.startMs}:${index}`} ref={index === active ? currentLine : undefined}
                        aria-current={index === active ? 'true' : undefined}
                        className={`break-words border-s-4 px-3 py-2 ${index === active ? 'border-primary bg-base-200 font-semibold' : 'border-transparent text-base-content/70'}`}>
                        {line.text}
                    </li>)}
                </ol>
            </div>}
    </>;

    if (fullscreen) return <dialog ref={dialog} id={id} className="modal" aria-label="Fullscreen lyrics"
        onCancel={(event) => { event.preventDefault(); exitFullscreen(); }}>
        <div className="modal-box flex h-dvh max-h-none w-full max-w-none flex-col gap-3 rounded-none bg-base-100 p-4 text-base-content shadow-none transition-none sm:p-6">
            {content}
        </div>
    </dialog>;

    return <section id={id} className="card border border-base-300 bg-base-100" aria-label="Synced lyrics">
        <div className="card-body gap-3 p-4 sm:p-6">{content}</div>
    </section>;
}
