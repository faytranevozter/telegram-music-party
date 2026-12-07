// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { ApiError, type RoomState, type WebApi } from './api';
import { RecentlyPlayedPanel } from './RecentlyPlayedPanel';

it('keeps repeat rows, uses the search queue button, and blocks queueing during Mix', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.useFakeTimers();
    const container = document.createElement('div');
    const root = createRoot(container);
    const videoId = 'dQw4w9WgXcQ';
    const asOf = new Date().toISOString();
    const items = Array.from({ length: 4 }, (_, i) => ({ playbackId: `play-${i}`, videoId, title: 'Song', artist: 'Artist', startedAt: asOf }));
    const recentlyPlayed = vi.fn().mockResolvedValueOnce({ asOf, windowSeconds: 86400, items }).mockRejectedValueOnce(new ApiError(401));
    const queueRecentPlay = vi.fn().mockResolvedValue({ status: 'added' });
    const api = { recentlyPlayed, queueRecentPlay } as unknown as WebApi;
    const onRevoked = vi.fn();
    const base: RoomState = {
        name: 'Party', role: 'guest', queue: [], playerOnline: false, nowPlaying: null,
        capabilities: { controls: [], playNext: false, playNextRemaining: null, videoSearch: false },
    };
    const render = (state: RoomState) => act(() => root.render(<RecentlyPlayedPanel api={api} token="token" state={state} live busy={false}
        act={async (fn) => { await fn(); }} refreshRoom={vi.fn()} onRevoked={onRevoked} />));
    const buttons = () => [...container.querySelectorAll('button')];
    try {
        await render(base);
        expect(container.textContent).toContain('Loading recent plays');
        await act(() => vi.advanceTimersByTimeAsync(150));
        expect(container.querySelectorAll('li')).toHaveLength(3);
        const covers = [...container.querySelectorAll('li img')];
        expect(covers).toHaveLength(3);
        expect(covers[0].getAttribute('src')).toBe(`https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`);
        expect(container.querySelector('a')).toBeNull();
        expect(container.querySelector('button[aria-label="Requeue Song"]')?.className).toBe('btn btn-primary btn-soft btn-sm');
        const disclosure = container.querySelector<HTMLButtonElement>('header button[aria-expanded]');
        expect(disclosure?.getAttribute('aria-expanded')).toBe('false');
        await act(() => disclosure?.click());
        expect(disclosure?.getAttribute('aria-expanded')).toBe('true');
        expect(container.querySelectorAll('li')).toHaveLength(4);
        await act(() => disclosure?.click());
        expect(container.querySelectorAll('li')).toHaveLength(3);
        await act(() => disclosure?.click());
        await act(() => buttons().find((button) => button.textContent === 'Requeue')?.click());
        expect(queueRecentPlay).toHaveBeenCalledWith('token', 'play-0');
        await render({ ...base, playerOnline: true, playerState: { state: 'playing', mix: true, muted: null, volume: null } });
        expect(buttons().filter((button) => button.disabled)).toHaveLength(4);
        await render({ ...base, recentlyPlayedRevision: 1 });
        await act(() => vi.advanceTimersByTimeAsync(150));
        expect(onRevoked).toHaveBeenCalledOnce();
        expect(container.querySelectorAll('li')).toHaveLength(0);
    } finally {
        await act(() => root.unmount());
        vi.useRealTimers();
        vi.unstubAllGlobals();
    }
});

it('ignores a superseded response and expires stale rows using server time', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const container = document.createElement('div');
    const root = createRoot(container);
    const asOf = Date.parse('2026-12-03T12:00:00Z');
    const result = { asOf: new Date(asOf).toISOString(), windowSeconds: 86400, items: [
        { playbackId: 'recent', videoId: 'dQw4w9WgXcQ', title: 'Fresh response', artist: null,
            startedAt: new Date(asOf - 86_400_000 + 1000).toISOString() },
    ] };
    let finish: ((value: typeof result) => void) | undefined;
    const recentlyPlayed = vi.fn()
        .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }))
        .mockResolvedValueOnce(result)
        .mockRejectedValueOnce(new ApiError(503));
    const api = { recentlyPlayed } as unknown as WebApi;
    const state: RoomState = {
        name: 'Party', role: 'guest', queue: [], playerOnline: true, nowPlaying: null,
        capabilities: { controls: [], playNext: false, playNextRemaining: null, videoSearch: false },
    };
    const render = (revision: number) => act(() => root.render(<RecentlyPlayedPanel api={api} token="token" state={{ ...state, recentlyPlayedRevision: revision }} live busy={false}
        act={async () => undefined} refreshRoom={vi.fn()} onRevoked={vi.fn()} />));
    try {
        await render(1);
        await act(() => vi.advanceTimersByTimeAsync(150));
        await render(2);
        await act(() => vi.advanceTimersByTimeAsync(150));
        expect((recentlyPlayed.mock.calls[0][1] as AbortSignal).aborted).toBe(true);
        await act(() => finish?.({ ...result, items: [] }));
        expect(container.textContent).toContain('Fresh response');
        await act(() => vi.advanceTimersByTimeAsync(1000));
        expect(container.textContent).not.toContain('Fresh response');
        await act(() => vi.advanceTimersByTimeAsync(150));
        expect(container.textContent).toContain('Recent plays couldn’t load');
    } finally {
        await act(() => root.unmount());
        vi.useRealTimers();
        vi.unstubAllGlobals();
    }
});
