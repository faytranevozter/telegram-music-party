import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { ApiError, type Control, type LyricLine, type LyricPhrase, type LyricsResult, type WebApi } from './api';
import type { ReceivedClock } from './use-room';
import { playbackPosition } from './playback-clock';
import { TrackCover } from './TrackCover';
import { coverSources } from './track-art';
import { PlaybackProgress } from './PlaybackProgress';
import './lyrics-sustain.css';

const lyricsRetryDelayMs = 1500;
const maxTransitionRetries = 2;

export function activeLyric(lines: LyricLine[], position: number | null) {
    if (position === null) return -1;
    for (let index = lines.length - 1; index >= 0; index--) {
        const { startMs, endMs } = lines[index];
        if (startMs <= position && (endMs === undefined || position < endMs)) return index;
    }
    return -1;
}

function CreditLink({ href, children }: { href: string; children: React.ReactNode }) {
    return <a className="sustain-credit-link" href={href} target="_blank" rel="noreferrer">{children}</a>;
}

function LyricsCredit({ result }: { result: Extract<LyricsResult, { status: 'ok' }> }) {
    const { source, videoId, submitter, timing } = result;
    const betterLyrics = { href: 'https://betterlyrics.org/' };
    const youtube = { href: `https://music.youtube.com/watch?v=${encodeURIComponent(videoId)}`, terms: ['Terms', 'https://www.youtube.com/t/terms'] as const };
    const sources: Record<string, { href: string; terms?: readonly [string, string] } | undefined> = {
        'Better Lyrics': betterLyrics,
        'Better Lyrics Portato': betterLyrics,
        'Better Lyrics Legato': betterLyrics,
        Unison: { href: `https://unison.betterlyrics.org/song/${encodeURIComponent(videoId)}`, terms: ['Data license', 'https://github.com/better-lyrics/unison/blob/master/LICENSE-DATA.md'] },
        LRCLIB: { href: 'https://lrclib.net/' },
        YouTube: youtube,
        'YouTube captions': youtube,
    };
    const credit = Object.hasOwn(sources, source) ? sources[source] : undefined;
    const sync = timing && { unsynced: 'Unsynced', syllable: 'Syllable sync', word: 'Word sync', line: 'Line sync' }[timing];
    return <div className="sustain-credit-links">
        <span className="sustain-credit-source">
            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                <path d="M9 18V5l11-2v13M9 18a3 2 0 1 1-3-2c1.7 0 3 .9 3 2Zm11-2a3 2 0 1 1-3-2c1.7 0 3 .9 3 2Z" />
            </svg>
            <span>Lyrics from{' '}{credit ? <CreditLink href={credit.href}>{source}</CreditLink> : source}</span>
        </span>
        {source === 'Unison' && submitter && <span>Submitted by{' '}
            <CreditLink href={`https://unison.betterlyrics.org/curator/${encodeURIComponent(submitter.keyId)}`}>{submitter.displayName}</CreditLink>
        </span>}
        {sync && <span>{sync}</span>}
        {credit?.terms && <CreditLink href={credit.terms[1]}>{credit.terms[0]}</CreditLink>}
    </div>;
}

function LyricText({ phrase, position }: { phrase: LyricPhrase; position: number | null }) {
    if (position === null || !phrase.segments) return phrase.text;
    return phrase.segments.map(({ text, startMs, endMs }, index) => {
        if (startMs === undefined || endMs === undefined || endMs <= startMs) return text;
        const fill = Math.max(0, Math.min(100, (position - startMs) / (endMs - startMs) * 100));
        return <span key={index} data-active-segment={position >= startMs && position < endMs || undefined}
            className="sustain-segment" style={{ '--sustain-fill': `${fill}%` } as CSSProperties}>{text}</span>;
    });
}

export function LyricsPanel({ id, api, token, trackId, clock, live, playerOnline, hasTrack, adPlaying, onRevoked, fullscreen, onFullscreenChange, track, transport }: {
    id: string;
    api: Pick<WebApi, 'lyrics'>;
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
    track?: { videoId: string; title: string; artist?: string } | null;
    transport?: { paused: boolean; disabled: boolean; allowed: readonly Control[]; onControl: (action: Control) => void };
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
    const canLoad = Boolean(trackId && live && !adPlaying && !failed);
    const shouldLoad = canLoad && !result;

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

    const waiting = result?.status === 'waiting';
    useEffect(() => {
        if (!canLoad || !waiting || attempt >= maxTransitionRetries) return;
        const timer = window.setTimeout(() => {
            setResult(undefined);
            setAttempt((previous) => previous + 1);
        }, lyricsRetryDelayMs);
        return () => window.clearTimeout(timer);
    }, [canLoad, waiting, attempt]);

    const loaded = result?.status === 'ok';
    const synced = loaded && result.timing !== 'unsynced';
    const detailedTiming = loaded && (result.timing === 'syllable' || result.timing === 'word');
    useEffect(() => {
        if (!synced || !live) return;
        const timer = window.setInterval(() => setNow(performance.now()), detailedTiming ? 40 : 100);
        return () => window.clearInterval(timer);
    }, [synced, live, detailedTiming]);

    const position = live && !adPlaying ? playbackPosition(clock, now) : null;
    const active = synced ? activeLyric(result.lines, position) : -1;
    const firstUpcoming = active >= 0 ? active + 1 : fullscreen && synced && position !== null
        ? result.lines.findIndex((line) => line.startMs > position) : -1;
    useEffect(() => {
        const view = scroller.current;
        const line = currentLine.current;
        if (!following || !view || !line) return;
        const offset = line.getBoundingClientRect().top - view.getBoundingClientRect().top;
        const inset = fullscreen && line.parentElement
            ? Number.parseFloat(getComputedStyle(line.parentElement).paddingTop) || 0
            : Number.parseFloat(getComputedStyle(view).scrollPaddingTop) || 0;
        const top = view.scrollTop + offset - inset;
        if (view.scrollTo) view.scrollTo({ top, behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
        else view.scrollTop = top;
    }, [active, following, fullscreen]);

    function retry() {
        setResult(undefined);
        setFailed(false);
        setAttempt(0);
    }

    const unavailable = failed || result?.status === 'unavailable' || (waiting && attempt >= maxTransitionRetries);
    const message = !live ? 'Reconnecting to the room…'
        : adPlaying ? 'Lyrics will sync again after the ad.'
        : !playerOnline ? 'Lyrics will appear when the host connects their player.'
        : !hasTrack ? 'Play a song to see synced lyrics.'
        : !trackId ? 'Waiting for playback from an up-to-date host extension.'
        : unavailable ? 'Lyrics are temporarily unavailable.'
        : result?.status === 'not-found' ? 'No synced lyrics found for this track.'
        : result?.status === 'disabled' ? 'Synced lyrics are disabled for this server.'
        : loaded ? synced && position === null ? 'Waiting for the host’s playback position…' : ''
        : 'Loading synced lyrics…';

    const artwork = coverSources(track?.videoId)[0];
    const content = <>
            <div className={`flex flex-wrap items-center justify-between gap-2 ${fullscreen ? 'sustain-toolbar' : ''}`}>
                <div>
                    <h2>Lyrics</h2>
                    {fullscreen && <p className="text-xs text-base-content/70">
                        <CreditLink href="https://github.com/better-lyrics/theme-sustain">Sustain</CreditLink> by{' '}
                        <CreditLink href="https://betterlyrics.org/">Better Lyrics</CreditLink>
                    </p>}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    {synced && <button type="button" className="btn btn-ghost btn-sm" onClick={() => setFollowing(!following)}>{following ? 'Pause auto-scroll' : 'Resume auto-scroll'}</button>}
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
            <div className={fullscreen ? `min-h-0 flex-1 ${track ? 'grid lg:grid-cols-[minmax(0,11fr)_minmax(0,9fr)]' : 'grid'}` : ''}>
            <div className={fullscreen ? 'flex min-h-0 min-w-0 flex-col' : ''}>
            {message && (loaded && playerOnline ? <p className="text-sm opacity-75" role="status">{message}</p>
                : <div className="sustain-empty" role="status">
                    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M5 12v2m3-5v8m4-13v18m4-15v10m3-5v2" />
                    </svg>
                    <p>
                        {!playerOnline && live && !adPlaying && <strong>Waiting for the host</strong>}
                        {message}
                    </p>
                </div>)}
            {loaded && playerOnline && <div ref={scroller} tabIndex={0} role="region" aria-label="Lyric lines" className={`sustain-scroll overflow-y-auto overscroll-contain rounded-field focus-visible:outline-2 ${fullscreen ? 'min-h-0 flex-1' : 'max-h-72'}`}
                onWheel={() => setFollowing(false)} onTouchMove={() => setFollowing(false)}
                onKeyDown={(event) => {
                    if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)) setFollowing(false);
                }}>
                <ol className="sustain-lines mx-auto max-w-4xl" data-waiting-for-line={synced && active < 0 ? true : undefined}
                    data-following={following && synced ? true : undefined}>
                    {result.lines.map((line, index) => <li key={`${line.startMs}:${index}`} ref={index === active ? currentLine : undefined}
                        aria-current={index === active ? 'true' : undefined}
                        data-distance={following && firstUpcoming >= 0 && index >= firstUpcoming
                            ? Math.min(index - firstUpcoming + 1, 5)
                            : following && active >= 0 ? Math.min(Math.abs(index - active), 5) : undefined}
                        data-upcoming={following && firstUpcoming >= 0 && index >= firstUpcoming ? true : undefined}
                        data-past={following && synced && position !== null && index !== active &&
                            (active >= 0 ? index < active : line.endMs !== undefined && line.endMs <= position) ? true : undefined}
                        className="sustain-line break-words">
                        <div className="sustain-line-text">
                            <LyricText phrase={line} position={index === active ? position : null} />
                            {line.background?.map((phrase, phraseIndex) => <div key={phraseIndex} className="sustain-backing">
                                <LyricText phrase={phrase} position={index === active ? position : null} />
                            </div>)}
                        </div>
                    </li>)}
                </ol>
                <footer className="sustain-credits">
                    {!!result.songwriters?.length && <p className="sustain-writers"><span>Written by</span>{' '}
                        {new Intl.ListFormat('en', { type: 'conjunction' }).format(result.songwriters)}
                    </p>}
                    <LyricsCredit result={result} />
                </footer>
            </div>}
            </div>
            {fullscreen && track && <aside className="sustain-track hidden min-h-0 min-w-0 flex-col justify-center lg:flex">
                <div className="sustain-track-details mx-auto">
                    <TrackCover key={track.videoId} videoId={track.videoId} large highResolution />
                    <p className="mt-6 break-words text-2xl font-semibold">{track.title}</p>
                    {track.artist && <p className="mt-1 break-words text-lg opacity-70">{track.artist}</p>}
                    {live && !adPlaying && clock?.sample && <div className="sustain-player-progress mt-4"><PlaybackProgress clock={clock} /></div>}
                    {transport && <div className="mt-4 flex items-center justify-center gap-2" role="group" aria-label="Fullscreen playback controls">
                        {(['previous', transport.paused ? 'play' : 'pause', 'next'] as const).map((action) => <button key={action} type="button"
                            className={`btn btn-circle ${action === 'play' || action === 'pause' ? 'sustain-play' : 'btn-ghost'} disabled:pointer-events-auto disabled:cursor-not-allowed disabled:opacity-40`}
                            aria-label={action === 'previous' ? 'Previous' : action === 'next' ? 'Next' : action === 'play' ? 'Play' : 'Pause'}
                            disabled={transport.disabled || !transport.allowed.includes(action)} onClick={() => transport.onControl(action)}>
                            <svg aria-hidden="true" viewBox="0 0 24 24" className="size-5 fill-current"><path d={{
                                previous: 'M6 5h2v14H6zm12 0L9 12l9 7z', next: 'M16 5h2v14h-2zM6 5l9 7-9 7z',
                                play: 'M8 5v14l11-7z', pause: 'M7 5h4v14H7zm6 0h4v14h-4z',
                            }[action]} /></svg>
                        </button>)}
                    </div>}
                </div>
            </aside>}
            </div>
    </>;

    if (fullscreen) return <dialog ref={dialog} id={id} className="modal" aria-label="Fullscreen lyrics"
        onCancel={(event) => { event.preventDefault(); exitFullscreen(); }}>
        <div className="modal-box sustain-lyrics sustain-fullscreen flex h-dvh max-h-none w-full max-w-none flex-col gap-3 rounded-none p-4 shadow-none transition-none sm:p-6"
            style={artwork ? { '--sustain-artwork': `url("${artwork}")` } as CSSProperties : undefined}>
            {content}
        </div>
    </dialog>;

    return <section id={id} className="card sustain-lyrics border border-base-300 bg-base-100" aria-label="Synced lyrics">
        <div className="card-body gap-3 p-4 sm:p-6">{content}</div>
    </section>;
}
