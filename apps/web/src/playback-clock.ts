import type { ReceivedClock } from './use-room';

export function playbackPosition(clock: ReceivedClock | undefined, now: number) {
    const sample = clock?.sample;
    if (!clock || !sample) return null;
    const elapsed = Math.max(0, clock.sentAt - sample.sampledAt) + Math.max(0, now - clock.receivedAt);
    if (elapsed > 20_000) return null;
    return Math.min(sample.durationMs, sample.positionMs + (sample.advancing ? elapsed * sample.rate : 0));
}
