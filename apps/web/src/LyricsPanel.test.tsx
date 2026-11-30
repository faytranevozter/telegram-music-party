// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { LyricsPanel } from './LyricsPanel';
import type { WebApi } from './api';

it('loads the next track when its lyrics are briefly waiting for the player', async () => {
    vi.useFakeTimers();
    const container = document.createElement('div');
    const root = createRoot(container);
    const lyrics = vi.fn<WebApi['lyrics']>()
        .mockResolvedValueOnce({ status: 'ok', videoId: 'first', trackId: 'first', source: 'Test', lines: [{ startMs: 0, text: 'First song' }] })
        .mockResolvedValueOnce({ status: 'waiting' })
        .mockResolvedValueOnce({ status: 'ok', videoId: 'next', trackId: 'next', source: 'Test', lines: [{ startMs: 0, text: 'Next song' }] });
    const api = { lyrics };
    const noop = () => undefined;
    async function render(trackId: string) {
        await act(async () => root.render(<LyricsPanel key={trackId} id="lyrics" api={api} token="test" trackId={trackId}
            live playerOnline hasTrack adPlaying={false} fullscreen={false} onRevoked={noop} onFullscreenChange={noop} />));
    }
    try {
        await render('first');
        expect(container.textContent).toContain('First song');
        await render('next');
        expect(container.textContent).not.toContain('First song');
        await act(async () => vi.advanceTimersByTimeAsync(1500));
        expect(container.textContent).toContain('Next song');
        expect(lyrics).toHaveBeenCalledTimes(3);
    } finally {
        await act(async () => root.unmount());
        vi.useRealTimers();
    }
});
