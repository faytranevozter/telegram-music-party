export function QueueButton({ title, queued, busy, replay = false, disabledLabel, onAdd }: { title: string; queued: boolean; busy: boolean; replay?: boolean; disabledLabel?: string; onAdd: () => void }) {
    const label = queued ? 'Queued' : disabledLabel ?? (replay ? 'Requeue' : 'Queue');
    const description = queued ? 'Already queued' : disabledLabel ?? (replay ? 'Requeue' : 'Add to queue');
    const actionLabel = replay ? `Requeue ${title}` : `Add ${title} to queue`;
    const accessibleLabel = queued ? `${title} is queued` : disabledLabel ? `${disabledLabel}: ${title}` : actionLabel;
    return <button type="button" className="btn btn-primary btn-soft btn-sm" disabled={busy || queued || !!disabledLabel} title={description} aria-label={accessibleLabel} onClick={onAdd}>
        <svg aria-hidden="true" className="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M4 6h10M4 10h10M4 14h6M18 12v8M14 16h8" /></svg>{label}
    </button>;
}

export function QueueActions({ title, queued, busy, playNext, remaining, onAdd, replay }: { title: string; queued: boolean; busy: boolean; playNext: boolean; remaining: number | null; onAdd: (position: 'end' | 'next') => void; replay?: boolean }) {
    return <>
        <QueueButton title={title} queued={queued} busy={busy} replay={replay} onAdd={() => onAdd('end')} />
        {playNext && !queued && <button type="button" className="btn btn-outline btn-sm" disabled={busy || remaining === 0} title="Play Next" aria-label={`Play ${title} next`} onClick={() => onAdd('next')}>
            <svg aria-hidden="true" className="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M4 6h11M4 10h11M4 14h6M14 14l5 3-5 3z" /></svg>Next
        </button>}
    </>;
}
