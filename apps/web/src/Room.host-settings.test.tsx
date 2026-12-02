// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { Room } from './Room';
import { createWebApi } from './api';

const room = vi.hoisted(() => ({ role: 'guest' as 'guest' | 'owner' }));
vi.mock('./use-room', () => ({ useRoom: () => ({ state: { name: 'Room', role: room.role, playerOnline: false, queue: [], nowPlaying: null, capabilities: { controls: [], playNext: false, playNextRemaining: null, videoSearch: false } }, live: true, error: '', refresh: vi.fn() }) }));

it('shows settings only for a host, not an invited guest', async () => {
    const container = document.createElement('div'); document.body.append(container);
    const root = createRoot(container);
    let settings = { maxQueueSize: 10, minimumVotes: 1, dailyPlayNextLimit: 0, playNextCommand: false, allowVideoSearch: false, searchLocation: null as string | null };
    const transport = vi.fn<typeof fetch>(async (url, options) => {
        if (String(url).endsWith('/settings') && options?.method === 'POST') {
            const patch = JSON.parse(options.body as string);
            expect(patch).not.toHaveProperty('searchLocations');
            settings = { ...settings, ...patch };
            return Response.json(settings);
        }
        return Response.json({ roomId: 'room', shareCode: null, ...settings, searchLocations: ['ID', 'JP', 'US'] });
    });
    const api = createWebApi('https://example.test', transport);
    const leave = vi.fn(); const revoked = vi.fn();
    room.role = 'guest';
    await act(async () => root.render(<Room api={api} token="token" onLeave={leave} onRevoked={revoked} />));
    expect(container.textContent).not.toContain('Room settings');
    expect(transport).not.toHaveBeenCalled();
    room.role = 'owner';
    await act(async () => root.render(<Room api={api} token="token" onLeave={leave} onRevoked={revoked} />));
    expect(container.textContent).toContain('Room settings');
    const panels = [...container.querySelectorAll('details')].filter((element) => element.textContent?.includes('Room settings'));
    expect(panels).toHaveLength(1);
    expect(panels[0].textContent).toContain('Guest access');
    expect(panels[0].textContent).toContain('Player setup');
    expect(panels[0].textContent).toContain('Maximum queue size');
    const label = [...container.querySelectorAll('label')].find((item) => item.textContent === 'Search region');
    const select = document.getElementById(label!.htmlFor) as HTMLSelectElement;
    expect(select.value).toBe('');
    expect([...select.options].map((option) => option.textContent)).toContain('Japan (JP)');
    const save = async (region: string) => {
        await act(async () => {
            select.value = region;
            select.dispatchEvent(new Event('change', { bubbles: true }));
        });
        await act(async () => select.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    };
    await save('JP');
    expect(settings.searchLocation).toBe('JP');
    expect(select.value).toBe('JP');
    await save('');
    expect(settings.searchLocation).toBeNull();
    expect(select.value).toBe('');
    await act(async () => root.unmount());
    container.remove();
});
