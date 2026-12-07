import type { ReactNode } from 'react';

export function HistoryDisclosure({ expanded, controls, onToggle, children }: {
    expanded: boolean;
    controls: string;
    onToggle: () => void;
    children: ReactNode;
}) {
    return <button type="button" className="btn btn-ghost btn-sm gap-1.5" aria-expanded={expanded} aria-controls={controls} onClick={onToggle}>
        {children}
        <svg aria-hidden="true" className={`size-4 ${expanded ? 'rotate-180' : ''}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m6 9 6 6 6-6" /></svg>
    </button>;
}
