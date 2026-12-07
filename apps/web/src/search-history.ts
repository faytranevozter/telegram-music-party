import type { SelectionSearch } from './queue-selection';

export type SavedSearch = SelectionSearch & { searchedAt: number };
export const SEARCH_WINDOW_MS = 24 * 60 * 60_000;

export function validSearchQuery(query: string) {
    const length = [...query.trim()].length;
    return length >= 3 && length <= 200 && !/\p{Cc}/u.test(query);
}

export function searchKey({ query, type }: SelectionSearch) {
    return `${type}:${query.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase()}`;
}

export function recentSearches(entries: SavedSearch[], now = Date.now()) {
    const seen = new Set<string>();
    return entries.filter(({ searchedAt }) => searchedAt > now - SEARCH_WINDOW_MS && searchedAt <= now)
        .sort((a, b) => b.searchedAt - a.searchedAt)
        .filter((entry) => {
            const id = searchKey(entry);
            if (seen.has(id)) return false;
            seen.add(id);
            return true;
        }).slice(0, 10);
}

export function isSavedSearch(entry: unknown): entry is SavedSearch {
    if (!entry || typeof entry !== 'object') return false;
    const { query, type, searchedAt } = entry as Partial<SavedSearch>;
    return typeof query === 'string' && validSearchQuery(query) &&
        (type === 'song' || type === 'video') && typeof searchedAt === 'number' && Number.isFinite(searchedAt);
}
