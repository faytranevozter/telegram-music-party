import { isSavedSearch, recentSearches, SEARCH_WINDOW_MS, type SavedSearch } from './search-history';
import type { SelectionSearch } from './queue-selection';

export type SavedRequest = {
    title: string;
    artist: string | null;
    videoId?: string;
    thumbnailUrl?: string | null;
    search?: SelectionSearch;
    position: 'end' | 'next';
    requestedAt: number;
};
const REQUEST_WINDOW_MS = 7 * 24 * 60 * 60_000;

function isSavedRequest(value: unknown): value is SavedRequest {
    if (!value || typeof value !== 'object') return false;
    const { title, artist, videoId, thumbnailUrl, search, position, requestedAt } = value as Partial<SavedRequest>;
    return typeof title === 'string' && (typeof artist === 'string' || artist === null) &&
        (videoId === undefined || typeof videoId === 'string') &&
        (thumbnailUrl == null || typeof thumbnailUrl === 'string') &&
        (search === undefined || isSavedSearch({ ...search, searchedAt: requestedAt })) &&
        (position === 'end' || position === 'next') && typeof requestedAt === 'number' && Number.isFinite(requestedAt);
}

function recentRequests(entries: SavedRequest[], now = Date.now()) {
    return entries.filter(({ requestedAt }) => requestedAt > now - REQUEST_WINDOW_MS && requestedAt <= now)
        .sort((a, b) => b.requestedAt - a.requestedAt).slice(0, 20);
}

function history<T>(key: string, valid: (entry: unknown) => entry is T, recent: (entries: T[]) => T[], expiresAt: (entry: T) => number) {
    const listeners = new Set<() => void>();
    let memory: T[] = [];
    let unsaved = false;
    let clearGeneration = 0;

    function read() {
        if (!unsaved) {
            try {
                const value: unknown = JSON.parse(window.localStorage.getItem(key) ?? '[]');
                memory = Array.isArray(value) ? value.filter(valid) : [];
            } catch { /* Storage is optional. */ }
        }
        return recent(memory);
    }

    function write(entries: T[]) {
        memory = entries;
        try {
            if (entries.length) window.localStorage.setItem(key, JSON.stringify(entries));
            else window.localStorage.removeItem(key);
            unsaved = false;
        } catch { unsaved = true; }
        listeners.forEach((listener) => listener());
    }

    return {
        read,
        expiresAt,
        record: (entry: T) => write(recent([entry, ...read()])),
        clear: () => { clearGeneration++; write([]); },
        generation: () => clearGeneration,
        subscribe(listener: () => void) {
            const onStorage = (event: StorageEvent) => {
                if (event.key !== key && event.key !== null) return;
                if (event.newValue === null) clearGeneration++;
                listener();
            };
            listeners.add(listener);
            window.addEventListener('storage', onStorage);
            return () => {
                listeners.delete(listener);
                window.removeEventListener('storage', onStorage);
            };
        },
    };
}

export const browserSearches = history<SavedSearch>('ytparty-browser-searches', isSavedSearch, recentSearches, ({ searchedAt }) => searchedAt + SEARCH_WINDOW_MS);
export const browserRequests = history<SavedRequest>('ytparty-browser-requests', isSavedRequest, recentRequests, ({ requestedAt }) => requestedAt + REQUEST_WINDOW_MS);
