import { WebRoomService } from './web-room.service';
import type { Actor } from '../core/actor';
import type { RequestSongInput } from '../core/queue-request.service';
import type { PlayerRelatedResult } from 'src/types/player-related';

const guest: Actor = {
    userRef: 'web:guest', displayName: 'Guest', source: 'web',
    isAdmin: () => Promise.resolve(false),
};
const result: PlayerRelatedResult = {
    status: 'ok', tracks: [{ videoId: 'bbbbbbbbbbb', title: 'Second', artist: 'Artist' }],
};

function setup() {
    const entries = new Map<string, unknown>();
    const player = {
        playerOnline: jest.fn().mockResolvedValue(true),
        relatedTrack: jest.fn().mockReturnValue({ trackId: 'first', videoId: 'aaaaaaaaaaa', playerId: 'socket' }),
        getPlayerRelated: jest.fn().mockResolvedValue(result),
        currentPlayerState: jest.fn(),
    };
    const request = jest.fn(async (input: RequestSongInput) => {
        await input.refreshPolicy?.();
        input.beforeQueue?.();
        return { status: 'added' };
    });
    const service = new WebRoomService(
        { get: (key: string) => entries.get(key), set: (key: string, value: unknown) => entries.set(key, value) } as never,
        null!,
        { getRoomWithFeatures: async () => ({ id: 'room', Feature: { guestRequestLimit: 3, guestRequestPeriodMinutes: 15 } }) } as never,
        player as never,
        { request } as never,
        null!,
        null!,
    );
    return { service, player, request };
}

it('does not read Related from an offline player', async () => {
    const { service, player } = setup();
    player.playerOnline.mockResolvedValue(false);
    expect(await service.related('room', guest)).toEqual({ status: 'offline' });
    expect(player.getPlayerRelated).not.toHaveBeenCalled();
});

it('shares the player read but issues guest-scoped selections and uses the normal guest quota', async () => {
    const { service, player, request } = setup();
    const other = { ...guest, userRef: 'web:other' };
    const [a, b] = await Promise.all([service.related('room', guest), service.related('room', other)]);
    expect(player.getPlayerRelated).toHaveBeenCalledTimes(1);
    if (a.status !== 'ok' || b.status !== 'ok') throw new Error('Missing Related selections');
    const id = a.tracks[0].selectionId;
    expect(id).not.toBe(b.tracks[0].selectionId);
    await expect(service.request('room', other, id, 'end')).rejects.toMatchObject({ response: { status: 'selection-not-found' } });
    await expect(service.request('room', guest, id, 'end')).resolves.toEqual({ status: 'added' });
    await expect(request.mock.calls[0][0].refreshPolicy?.()).resolves.toMatchObject({ webGuestQuota: { limit: 3, periodMinutes: 15 } });
});

it('rejects a selection when playback changes while the request is being processed', async () => {
    const { service, player, request } = setup();
    const response = await service.related('room', guest);
    if (response.status !== 'ok') throw new Error('Missing Related selections');
    request.mockImplementationOnce(async (input) => {
        await input.refreshPolicy?.();
        player.relatedTrack.mockReturnValue(undefined);
        input.beforeQueue?.();
        return { status: 'added' };
    });
    await expect(service.request('room', guest, response.tracks[0].selectionId, 'end'))
        .rejects.toMatchObject({ response: { status: 'related-track-changed' } });
});
