import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, type RecentlyPlayed, type WebApi } from './api';

export function useRecentlyPlayed(api: WebApi, token: string, revision: number, live: boolean, onRevoked: () => void) {
    const [snapshot, setSnapshot] = useState<{ result: RecentlyPlayed; receivedAt: number }>();
    const [error, setError] = useState(false);
    const [now, setNow] = useState(0);
    const [retry, setRetry] = useState(0);
    const revoked = useRef(onRevoked);
    useEffect(() => { revoked.current = onRevoked; }, [onRevoked]);
    const refresh = useCallback(() => setRetry((value) => value + 1), []);

    useEffect(() => {
        let pending: AbortController | undefined;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let delay = 30_000;
        const load = async () => {
            clearTimeout(timer);
            timer = undefined;
            pending?.abort();
            const request = new AbortController();
            pending = request;
            try {
                const result = await api.recentlyPlayed(token, request.signal);
                if (request.signal.aborted) return;
                const receivedAt = performance.now();
                setNow(receivedAt);
                setSnapshot({ result, receivedAt });
                setError(false);
                delay = 30_000;
            } catch (cause) {
                if (request.signal.aborted) return;
                if (cause instanceof ApiError && cause.http === 401) {
                    setSnapshot(undefined);
                    revoked.current();
                    return;
                }
                setError(true);
                delay = Math.min(delay * 2, 120_000);
            }
            pending = undefined;
            if (!live && document.visibilityState !== 'hidden') timer = setTimeout(load, delay);
        };
        const onVisibility = () => {
            if (document.visibilityState === 'hidden') clearTimeout(timer);
            else if (!pending) void load();
        };
        const onFocus = () => { if (!pending) void load(); };
        timer = setTimeout(load, 150);
        document.addEventListener('visibilitychange', onVisibility);
        window.addEventListener('focus', onFocus);
        return () => {
            clearTimeout(timer);
            pending?.abort();
            document.removeEventListener('visibilitychange', onVisibility);
            window.removeEventListener('focus', onFocus);
        };
    }, [api, token, revision, live, retry]);

    const serverNow = snapshot ? Date.parse(snapshot.result.asOf) + Math.max(0, now - snapshot.receivedAt) : 0;
    const windowMs = (snapshot?.result.windowSeconds ?? 0) * 1000;
    const items = snapshot?.result.items.filter(({ startedAt }) => Date.parse(startedAt) + windowMs > serverNow) ?? [];
    const nextExpiry = Math.min(...items.map(({ startedAt }) => Date.parse(startedAt) + windowMs));
    useEffect(() => {
        if (!snapshot || !Number.isFinite(nextExpiry)) return;
        const untilExpiry = nextExpiry - Date.parse(snapshot.result.asOf) - (performance.now() - snapshot.receivedAt);
        const timer = setTimeout(() => {
            setNow(performance.now());
            if (untilExpiry <= 30_000 && document.visibilityState !== 'hidden') refresh();
        }, Math.max(0, Math.min(30_000, untilExpiry)));
        return () => clearTimeout(timer);
    }, [snapshot, nextExpiry, now, refresh]);

    return { items, serverNow, loading: !snapshot && !error, error, refresh };
}
