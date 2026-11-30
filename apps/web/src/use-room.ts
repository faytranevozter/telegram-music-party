import { useCallback, useEffect, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import { ApiError, explain, type PlaybackClock, type RoomState, type WebApi } from './api';
import { readOrder } from './room-order';

export type ReceivedClock = PlaybackClock & { receivedAt: number };

export function useRoom(api: WebApi, token: string, onRevoked: () => void) {
    const [state, setState] = useState<RoomState>();
    const [live, setLive] = useState(false);
    const [clock, setClock] = useState<ReceivedClock>();
    const [error, setError] = useState('');
    const [refusedRequest, setRefusedRequest] = useState<{ title: string } | null>(null);
    const handler = useRef(onRevoked);
    const reload = useRef<() => void>(() => undefined);
    useEffect(() => { handler.current = onRevoked; }, [onRevoked]);
    useEffect(() => {
        let open = true;
        let pending: AbortController | undefined;
        const order = readOrder();
        const receiveClock = (update?: PlaybackClock) => {
            if (!update) return;
            const receivedAt = performance.now();
            setClock((previous) => !previous || update.revision > previous.revision
                ? { ...update, receivedAt } : previous);
        };
        const socket = io(`${api.origin}/web-room`, { autoConnect: false, auth: { token }, transports: ['websocket'] });
        const load = async () => {
            pending?.abort();
            pending = new AbortController();
            const current = order.begin();
            try {
                const result = await api.state(token, pending.signal);
                if (open && current()) { setState(result); receiveClock(result.timelineClock ?? result.playbackClock); setError(''); }
            } catch (cause) {
                if (!open || !current()) return;
                if (cause instanceof ApiError && cause.http === 401) handler.current();
                else setError(explain(cause));
            }
        };
        reload.current = () => { if (!socket.connected) socket.connect(); void load(); };
        socket.on('room:state', (result: RoomState) => {
            if (!open) return;
            order.invalidate();
            pending?.abort();
            setState(result); receiveClock(result.timelineClock ?? result.playbackClock); setLive(true); setError('');
        });
        socket.on('room:playback-clock', (update: PlaybackClock) => {
            if (open) receiveClock(update);
        });
        socket.on('room:request-unavailable', (result: { title: string }) => {
            if (open && typeof result?.title === 'string' && result.title.trim()) {
                setRefusedRequest({ title: result.title });
            }
        });
        const interrupted = () => { if (open) { setLive(false); setClock(undefined); void load(); } };
        socket.on('disconnect', interrupted);
        socket.on('connect_error', interrupted);
        reload.current();
        return () => { open = false; pending?.abort(); socket.removeAllListeners(); socket.disconnect(); };
    }, [api, token]);
    const refresh = useCallback(() => reload.current(), []);
    const dismissRefusedRequest = useCallback(() => setRefusedRequest(null), []);
    return { state, live, clock, error, refresh, refusedRequest, dismissRefusedRequest };
}
