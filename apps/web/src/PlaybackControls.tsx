import { useId, useState } from 'react';
import type { Control } from './api';

export const controlLabels: Record<Control, string> = {
    play: 'Play', pause: 'Pause', next: 'Next', previous: 'Previous', radio: 'Start radio',
    refresh: 'Refresh player queue', mute: 'Mute', unmute: 'Unmute',
    'volume-up': 'Volume up', 'volume-down': 'Volume down',
};

const extraControls = ['volume-down', 'volume-up', 'refresh'] as const;
const extraLabels = { 'volume-down': 'Quieter', 'volume-up': 'Louder', refresh: 'Refresh queue' };
const iconPaths = {
    radio: 'M5 16a7 7 0 0 1 0-8m14 0a7 7 0 0 1 0 8M8 14a4 4 0 0 1 0-4m8 0a4 4 0 0 1 0 4m-3-2a1 1 0 1 1-2 0 1 1 0 0 1 2 0',
    mute: 'M11 5 6 9H3v6h3l5 4V5m4 4 6 6m0-6-6 6',
    unmute: 'M11 5 6 9H3v6h3l5 4V5m4 4a4 4 0 0 1 0 6m3-9a8 8 0 0 1 0 12',
    'volume-down': 'M6 12h12',
    'volume-up': 'M6 12h12M12 6v12',
    refresh: 'M20 7v5h-5m5 0a8 8 0 1 0-2 5',
    lyrics: 'M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-9l-5 3v-3a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm2 5h10M7 13h7',
    vote: 'M13 3v9l6.5-4.5zM22 3v9M4 11H2v6h2m0-6h6.5a1.5 1.5 0 0 1 1.5 1.2l1 4.4a1.2 1.2 0 0 1-1.2 1.4H8l.6 2.4a1.5 1.5 0 0 1-1.5 1.8L4 17z',
    check: 'm5 12 4 4L19 6',
};

function PlayerIcon({ name, className = 'size-5' }: { name: keyof typeof iconPaths; className?: string }) {
    return <svg aria-hidden="true" viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round"><path d={iconPaths[name]} /></svg>;
}

const playbackButton = 'btn btn-ghost border-transparent text-neutral-content enabled:hover:border-transparent';
const subtleButton = `${playbackButton} enabled:hover:bg-neutral-content/10`;
const disabledButton = 'disabled:opacity-40 disabled:pointer-events-auto disabled:cursor-not-allowed';

export function PlayerBar({ paused, muted = false, volume, onControl, disabledControls = [], disabled = false, lyrics, skipVote }: {
    paused: boolean | null;
    muted?: boolean;
    volume?: number | null;
    onControl: (action: Control) => void;
    disabledControls?: readonly Control[];
    disabled?: boolean;
    lyrics?: { open: boolean; panelId: string; onToggle: () => void };
    skipVote?: { hasVoted?: boolean; onVote: () => void };
}) {
    const transportActions = paused === null ? ['play', 'pause'] as const : [paused ? 'play' : 'pause'] as const;
    const [showMore, setShowMore] = useState(false);
    const muteAction = muted || (disabledControls.includes('mute') && !disabledControls.includes('unmute')) ? 'unmute' : 'mute';
    const unavailable = (action: Control) => disabled || disabledControls.includes(action);
    const moreId = useId();
    return <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Playback controls">
        <div className="flex items-center gap-1">
            <button type="button" className={`${subtleButton} btn-square ${disabledButton}`} aria-label="Previous" title="Previous" disabled={unavailable('previous')} onClick={() => onControl('previous')}>
                <svg aria-hidden="true" viewBox="0 0 24 24" className="size-5 fill-current"><path d="M6 5h2v14H6zm12 0L9 12l9 7z" /></svg>
            </button>
            {transportActions.map((action) => <button key={action} type="button" className="btn btn-primary btn-circle disabled:bg-neutral-content/20 disabled:text-neutral-content disabled:border-neutral-content/30 disabled:opacity-40 disabled:pointer-events-auto disabled:cursor-not-allowed" aria-label={controlLabels[action]} title={controlLabels[action]} disabled={unavailable(action)} onClick={() => onControl(action)}>
                <svg aria-hidden="true" viewBox="0 0 24 24" className="size-5 fill-current"><path d={action === 'play' ? 'M8 5v14l11-7z' : 'M7 5h4v14H7zm6 0h4v14h-4z'} /></svg>
            </button>)}
            <button type="button" className={`${subtleButton} btn-square ${disabledButton}`} aria-label="Next" title="Next" disabled={unavailable('next')} onClick={() => onControl('next')}>
                <svg aria-hidden="true" viewBox="0 0 24 24" className="size-5 fill-current"><path d="M16 5h2v14h-2zM6 5l9 7-9 7z" /></svg>
            </button>
        </div>
        <div className="flex flex-wrap items-center gap-2">
            <button type="button" className={`${playbackButton} ${disabledButton} disabled:text-neutral-content/70 enabled:hover:bg-neutral-content/25`} disabled={unavailable('radio')} onClick={() => onControl('radio')}><PlayerIcon name="radio" /> Start radio</button>
            {skipVote && <button type="button" className={`${subtleButton} ${disabledButton}`} disabled={disabled || skipVote.hasVoted} onClick={skipVote.onVote}>
                <PlayerIcon name={skipVote.hasVoted ? 'check' : 'vote'} /> {skipVote.hasVoted ? 'Vote recorded' : 'Vote to skip'}
            </button>}
        </div>
        <button type="button" className={subtleButton} aria-expanded={showMore} aria-controls={moreId} onClick={() => setShowMore((open) => !open)}>{showMore ? 'Less' : 'More'}</button>
        {volume != null && <span className="badge badge-outline ms-auto h-8 shrink-0 gap-1.5 self-center rounded-full border-neutral-content/25 bg-neutral-content/5 px-2.5 text-neutral-content tabular-nums">
            <PlayerIcon name={muted ? 'mute' : 'unmute'} className="size-4" />
            <span className="sr-only">Volume: </span>{volume}%
        </span>}
        <div id={moreId} className={showMore ? 'relative mt-2 flex basis-full flex-wrap items-center gap-2 pt-4 before:absolute before:inset-x-[calc(-1*var(--player-gutter,0px))] before:top-0 before:border-t before:border-neutral-content/20 before:content-[\'\']' : 'hidden'}>
            <button type="button" className={`${subtleButton} btn-sm ${disabledButton}`} disabled={unavailable(muteAction)} onClick={() => onControl(muteAction)}><PlayerIcon name={muteAction === 'unmute' ? 'mute' : 'unmute'} /> {controlLabels[muteAction]}</button>
            {extraControls.map((action) => <button type="button" className={`${subtleButton} btn-sm ${disabledButton}`} disabled={unavailable(action)} aria-label={`${extraLabels[action]} (${controlLabels[action]})`} title={controlLabels[action]} key={action} onClick={() => onControl(action)}><PlayerIcon name={action} /> {extraLabels[action]}</button>)}
            {lyrics && <button type="button" className={`${subtleButton} btn-sm`} aria-expanded={lyrics.open} aria-controls={lyrics.open ? lyrics.panelId : undefined} onClick={lyrics.onToggle}>
                <PlayerIcon name="lyrics" /> {lyrics.open ? 'Hide lyrics' : 'Show lyrics'}
            </button>}
        </div>
    </div>;
}
