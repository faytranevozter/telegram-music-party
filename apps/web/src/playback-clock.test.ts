import { expect, it } from 'vitest';
import { playbackPosition } from './playback-clock';
import type { ReceivedClock } from './use-room';

const track = { videoId: 'abcdefghijk', trackId: 'track' };
const sample = { ...track, durationMs: 10_000, positionMs: 4000, rate: 2, advancing: true, sampledAt: 1000 };
const clock: ReceivedClock = { revision: 1, track, sentAt: 1100, receivedAt: 500, sample };

it('advances using local elapsed time and host speed without exceeding the duration', () => {
    expect(playbackPosition(clock, 1000)).toBe(5200);
    expect(playbackPosition(clock, 9000)).toBe(10_000);
});

it('applies seek corrections and holds the position while paused or buffering', () => {
    expect(playbackPosition({ ...clock, sample: { ...sample, advancing: false, positionMs: 1200 } }, 5000)).toBe(1200);
});

it('hides paused or playing samples after expiry and when the player clears its sample', () => {
    expect(playbackPosition(clock, 20_500)).toBeNull();
    expect(playbackPosition({ ...clock, sample: { ...sample, advancing: false } }, 20_500)).toBeNull();
    expect(playbackPosition({ ...clock, sample: null }, 500)).toBeNull();
});
