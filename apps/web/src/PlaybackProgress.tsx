import { useEffect, useState } from 'react';
import { playbackPosition } from './playback-clock';
import type { ReceivedClock } from './use-room';

function timestamp(ms: number) {
    const seconds = Math.floor(ms / 1000);
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor(seconds / 60) % 60;
    const rest = String(seconds % 60).padStart(2, '0');
    return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${rest}` : `${minutes}:${rest}`;
}

export function PlaybackProgress({ clock }: { clock: ReceivedClock }) {
    const [now, setNow] = useState(() => performance.now());
    useEffect(() => {
        const timer = window.setInterval(() => setNow(performance.now()), 1000);
        return () => window.clearInterval(timer);
    }, []);

    const position = playbackPosition(clock, now);
    if (position === null || !clock.sample) return null;
    const duration = clock.sample.durationMs;
    const elapsedLabel = timestamp(position);
    const durationLabel = timestamp(duration);
    return <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 px-4 pb-3 text-xs tabular-nums text-neutral-content/85 sm:px-5">
        <span aria-hidden="true">{elapsedLabel}</span>
        <progress className="progress h-1.5 w-full bg-neutral-content/20 text-neutral-content/80" aria-label="Playback progress"
            aria-valuetext={`${elapsedLabel} of ${durationLabel}`} value={position} max={duration} />
        <span aria-hidden="true">{durationLabel}</span>
    </div>;
}
