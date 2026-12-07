import { useEffect, useState } from 'react';

export function useBrowserHistory<T>(history: {
    read: () => T[];
    expiresAt: (entry: T) => number;
    subscribe: (listener: () => void) => () => void;
}) {
    const [entries, setEntries] = useState(history.read);
    useEffect(() => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        function refresh() {
            clearTimeout(timer);
            const entries = history.read();
            setEntries(entries);
            const oldest = entries.at(-1);
            if (oldest) timer = setTimeout(refresh, Math.max(0, history.expiresAt(oldest) - Date.now()));
        }
        const unsubscribe = history.subscribe(refresh);
        refresh();
        return () => { unsubscribe(); clearTimeout(timer); };
    }, [history]);
    return entries;
}
