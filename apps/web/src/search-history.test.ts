// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { recentSearches, SEARCH_WINDOW_MS, type SavedSearch } from './search-history';
import { browserRequests, browserSearches } from './browser-activity';
import { clearSession, saveSession } from './session';

it('keeps the latest ten distinct query/type pairs in the rolling window and preserves display text', () => {
    const now = Date.now();
    const entry = (query: string, age: number, type: SavedSearch['type'] = 'song'): SavedSearch => ({ query, type, searchedAt: now - age });
    const latest = entry('  Cool   SONG ', 0);
    const video = entry('Cool song', 1, 'video');
    const others = Array.from({ length: 10 }, (_, index) => entry(`Track ${index}`, index + 3));
    expect(recentSearches([
        ...[...others].reverse(), entry('cool song', 2), video, latest, entry('Expired song', SEARCH_WINDOW_MS),
    ], now)).toEqual([latest, video, ...others.slice(0, 8)]);
    expect(recentSearches([entry('Boundary song', SEARCH_WINDOW_MS - 1), entry('Expired song', SEARCH_WINDOW_MS)], now))
        .toEqual([entry('Boundary song', SEARCH_WINDOW_MS - 1)]);
});

it('persists histories in browser storage independently of admissions and clears them separately', () => {
    const search = { query: 'My song', searchedAt: Date.now(), type: 'song' } as const;
    const request = { title: 'My song', artist: null, position: 'end', requestedAt: Date.now() } as const;
    try {
        browserSearches.record(search);
        browserRequests.record(request);
        expect(localStorage.getItem('ytparty-browser-searches')).toBe(JSON.stringify([search]));
        expect(localStorage.getItem('ytparty-browser-requests')).toBe(JSON.stringify([request]));
        saveSession(sessionStorage, { token: 'new', expiresAt: Date.now() + 1000, inviteKey: null, origin: 'https://example.test' });
        clearSession(sessionStorage, 'new');
        expect(browserSearches.read()).toEqual([search]);
        expect(browserRequests.read()).toEqual([request]);
        browserSearches.clear();
        expect(browserRequests.read()).toEqual([request]);
    } finally { browserSearches.clear(); browserRequests.clear(); }
});

it('keeps 20 requests within seven days and preserves repeated requests', () => {
    const now = Date.now();
    const request = { title: 'My song', artist: null, position: 'end' } as const;
    try {
        browserRequests.record({ ...request, requestedAt: now - 7 * SEARCH_WINDOW_MS });
        expect(browserRequests.read()).toEqual([]);
        for (let i = 20; i >= 0; i--) browserRequests.record({ ...request, requestedAt: now - i });
        expect(browserRequests.read().map(({ requestedAt }) => requestedAt)).toEqual(Array.from({ length: 20 }, (_, i) => now - i));
    } finally { browserRequests.clear(); }
});
