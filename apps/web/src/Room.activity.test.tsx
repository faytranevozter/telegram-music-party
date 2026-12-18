// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ApiError, createWebApi } from './api';
import { Room } from './Room';
import { browserRequests, browserSearches } from './browser-activity';

const room = vi.hoisted(() => ({ videoSearch: true, playNext: true, revoke: () => {}, trackId: '', queue: [] as { videoId: string; title: string }[] }));
vi.mock('./use-room', () => ({ useRoom: (_api: unknown, _token: string, revoke: () => void) => {
    room.revoke = revoke;
    return { clock: room.trackId ? { track: { videoId: 'current', trackId: room.trackId } } : undefined, state: {
        name: 'Party', role: 'guest', playerOnline: true, queue: room.queue, recentlyPlayedRevision: 0,
        nowPlaying: room.trackId ? { title: 'Current', videoId: 'current', artist: 'Host artist' } : null,
        capabilities: { controls: [], playNext: room.playNext, playNextRemaining: null, videoSearch: room.videoSearch },
    }, live: true, refresh: vi.fn() };
} }));

const origin = 'https://example.test';
const title = 'Test track';
const track = { selectionId: 'selection', videoId: 'dQw4w9WgXcQ', title, artistName: 'Artist', channelName: null, thumbnailUrl: 'https://example.test/album.jpg', durationSeconds: 10 };
const time = new Date().toISOString();
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

function fixture() {
    const api = {
        ...createWebApi(origin),
        search: vi.fn().mockResolvedValue([]),
        queue: vi.fn().mockResolvedValue({ status: 'added' }),
        related: vi.fn(),
        queueRecentPlay: vi.fn().mockResolvedValue({ status: 'added' }),
        recentlyPlayed: vi.fn().mockResolvedValue({ asOf: time, windowSeconds: 86400, items: [{ playbackId: 'play', videoId: 'other', title: 'Past track', artist: null, startedAt: time }] }),
    };
    const onLeave = vi.fn();
    const onRevoked = vi.fn();
    const render = (token = 'token') => act(async () => root.render(<Room key={token} api={api} token={token} onLeave={onLeave} onRevoked={onRevoked} />));
    return { api, render, onLeave, onRevoked };
}

function click(label: string) {
    const button = [...container.querySelectorAll('button')].find((node) => (node.getAttribute('aria-label') ?? node.querySelector('.sr-only')?.textContent ?? node.textContent) === label);
    expect(button, label).toBeDefined();
    return act(async () => button!.click());
}

async function enterQuery(query: string, submit = true) {
    const input = container.querySelector<HTMLInputElement>('input[type="search"]')!;
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, query);
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    if (submit) await click('Search');
}

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    browserRequests.clear();
    browserSearches.clear();
    room.videoSearch = true;
    room.playNext = true;
    room.trackId = '';
    room.queue = [];
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
});

afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

it('loads Related on demand, keeps the selected tab when added and clears it when playback changes', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
    room.trackId = 'first';
    const { api, render } = fixture();
    api.related.mockResolvedValueOnce({ status: 'ok', trackId: 'first', videoId: 'current', tracks: [
        { title: 'Related song', artist: 'Related artist', videoId: 'suggestion', selectionId: 'related-selection', musicVideoType: 'MUSIC_VIDEO_TYPE_ATV' },
    ] });
    await render();
    expect(api.related).not.toHaveBeenCalled();
    await click('Related');
    await click('Add Related song to queue');
    expect(api.queue).toHaveBeenCalledWith('token', 'related-selection', 'end');
    room.queue = [{ videoId: 'suggestion', title: 'Related song' }];
    await render();
    expect(container.querySelector('[aria-label="Related song is queued"]')).not.toBeNull();
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe('Related');

    room.queue = [];
    await render();
    expect(container.querySelector('[aria-label="Add Related song to queue"]:enabled')).not.toBeNull();
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe('Related');

    room.trackId = 'next';
    api.related.mockResolvedValueOnce({ status: 'ok', trackId: 'first', videoId: 'current', tracks: [] });
    await render();
    expect(container.querySelector('[aria-label="Related song is queued"]')).toBeNull();
    expect(container.textContent).toContain('Couldn’t read related songs');
});

it('records only successful Queue, Play Next and Requeue actions locally', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
    const { api, render } = fixture();
    api.search.mockResolvedValue([track]);
    await render();
    await click('My activity');
    expect(container.textContent).toContain('No requests in the last 7 days.');
    await enterQuery('  My original   keyword  ');
    expect(browserSearches.read()[0].query).toBe('  My original   keyword  ');
    api.queue.mockRejectedValueOnce(new ApiError(409, 'queue-full'));
    await click(`Add ${title} to queue`);
    expect(browserRequests.read()).toEqual([]);
    await click(`Add ${title} to queue`);
    await click(`Play ${title} next`);
    await act(async () => vi.advanceTimersByTimeAsync(150));
    await click('Requeue Past track');
    expect(api.queueRecentPlay).toHaveBeenCalledWith('token', 'play');
    expect(browserRequests.read().map(({ title, position }) => [title, position])).toEqual([
        ['Past track', 'end'], [title, 'next'], [title, 'end'],
    ]);

    await render('another-room');
    await click('My activity');
    expect(container.querySelector('[aria-label="Request history"] img')?.getAttribute('src')).toBe(track.thumbnailUrl);
    api.search.mockResolvedValueOnce([{ ...track, videoId: 'different' }]);
    await click(`Requeue ${title}`);
    expect(api.queue).toHaveBeenCalledTimes(3);
    expect(container.textContent).toContain('This track is no longer in the search results.');

    await click('Searches');
    await click('Clear searches');
    api.search.mockClear();
    api.queue.mockRejectedValueOnce(new ApiError(404, 'selection-not-found'));
    await click('Requests');
    await click(`Requeue ${title}`);
    expect(api.search).toHaveBeenCalledTimes(2);
    expect(api.search).toHaveBeenLastCalledWith('another-room', 'My original   keyword', 'song', expect.any(AbortSignal));
    expect(api.queue).toHaveBeenLastCalledWith('another-room', 'selection', 'end');
    expect(browserSearches.read()).toEqual([]);
    expect(browserRequests.read()).toHaveLength(4);
    await click(`Play ${title} next`);
    expect(api.queue).toHaveBeenLastCalledWith('another-room', 'selection', 'next');
    room.playNext = false;
    await render('another-room');
    expect(container.querySelector('[aria-label="Request history"] button[title="Play Next"]')).toBeNull();
    await click('Clear requests');
    expect(browserRequests.read()).toEqual([]);
});

it('shows five search results by default and resets the expanded list on a new search', async () => {
    const { api, render } = fixture();
    api.search.mockResolvedValue(Array.from({ length: 8 }, (_, index) => ({ ...track, selectionId: `selection-${index}` })));
    const visibleResults = () => container.querySelectorAll('[aria-label="Search results"] > li').length;
    await render();
    await enterQuery('First search');
    expect(visibleResults()).toBe(5);
    await click('Show 3 more results');
    expect(visibleResults()).toBe(8);
    await click('Show fewer results');
    expect(visibleResults()).toBe(5);
    await click('Show 3 more results');
    await enterQuery('Second search');
    expect(visibleResults()).toBe(5);
});

it('stores deliberate no-result searches, restores on remount, and requires explicit song fallback', async () => {
    const { api, render, onLeave } = fixture();
    await render();
    await enterQuery('Just typing', false);
    expect(browserSearches.read()).toEqual([]);
    const select = container.querySelector('select')!;
    await act(async () => { select.value = 'video'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    api.search.mockRejectedValueOnce(new ApiError(403));
    await enterQuery('Forbidden search');
    expect(browserSearches.read()).toEqual([]);
    await enterQuery(' Cool   Video ');
    expect(container.textContent).toContain('No results.');
    await act(async () => root.render(null));
    room.videoSearch = false;
    await render('new-room');
    await click('My activity');
    await click('Searches');
    expect(container.textContent).toContain('Video search is disabled in this room.');
    expect(api.search).toHaveBeenCalledTimes(2);
    await click('Search songs:  Cool   Video ');
    expect(api.search).toHaveBeenLastCalledWith('new-room', 'Cool   Video', 'song', expect.any(AbortSignal));
    await click('Clear searches');
    expect(browserSearches.read()).toEqual([]);
    expect(container.textContent).toContain('No results.');
    await enterQuery('Another song');
    await click('Leave room');
    await click('Confirm leave');
    expect(onLeave).toHaveBeenCalledOnce();
    expect(browserSearches.read().map(({ query }) => query)).toEqual(['Another song']);
});

it('keeps history in memory across room changes even when storage throws or access is revoked', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('storage unavailable'); });
    const { render, onRevoked } = fixture();
    await render();
    await enterQuery('Local song');
    await click('My activity');
    await click('Searches');
    expect(container.textContent).toContain('Local song');
    await act(async () => room.revoke());
    expect(onRevoked).toHaveBeenCalledOnce();
    await render('another-room');
    await click('My activity');
    await click('Searches');
    expect(container.textContent).toContain('Local song');
});

it('aborts superseded searches and does not restore entries cleared during a search', async () => {
    const { api, render } = fixture();
    await render();
    await enterQuery('First song');
    await click('My activity');
    await click('Searches');
    let finish!: (value: typeof track[]) => void;
    api.search.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    await click('Search again: First song');
    const signal = api.search.mock.calls.at(-1)?.[3];
    await enterQuery('Second song');
    expect(signal.aborted).toBe(true);
    await act(async () => finish([track]));
    expect(container.textContent).toContain('No results.');
    expect(browserSearches.read().map(({ query }) => query)).toEqual(['Second song', 'First song']);

    api.search.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    await click('Search again: First song');
    await click('Clear searches');
    await act(async () => finish([]));
    expect(browserSearches.read()).toEqual([]);
    expect(container.textContent).toContain('No results.');
});
