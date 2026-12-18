import { WebRoomService } from './web-room.service';
import type { Actor } from '../core/actor';
import { QueueRequestService } from '../core/queue-request.service';
import type { PlayerRelatedResult } from 'src/types/player-related';

const guest: Actor = {
    userRef: 'web:guest', displayName: 'Guest', source: 'web',
    isAdmin: () => Promise.resolve(false),
};
const result: PlayerRelatedResult = {
    status: 'ok', tracks: [{ videoId: 'bbbbbbbbbbb', title: 'Second', artist: 'Artist', musicVideoType: 'MUSIC_VIDEO_TYPE_ATV' }],
};

function setup() {
    const entries = new Map<string, unknown>();
    const player = {
        playerOnline: jest.fn().mockResolvedValue(true),
        relatedTrack: jest.fn().mockReturnValue({ trackId: 'first', videoId: 'aaaaaaaaaaa', playerId: 'socket' }),
        getPlayerRelated: jest.fn().mockResolvedValue(result),
        currentPlayerState: jest.fn(),
    };
    const feature = { guestRequestLimit: 3, guestRequestPeriodMinutes: 15, maxQueueSize: 10, allowVideoSearch: false };
    const playback = {
        getRoomWithFeatures: async () => ({ id: 'room', Feature: { ...feature } }),
        getQueues: jest.fn().mockResolvedValue([]),
        addToQueue: jest.fn().mockResolvedValue(undefined),
    };
    const analytics = {
        recordRequest: jest.fn().mockResolvedValue('request-id'),
        markRequestFailed: jest.fn().mockResolvedValue(undefined),
    };
    const quota = {
        reserve: jest.fn().mockResolvedValue({ allowed: true, reservationId: 'reservation' }),
        release: jest.fn().mockResolvedValue(undefined),
    };
    const gateway = { addToQueueCommand: jest.fn() };
    const queue = new QueueRequestService(playback as never, analytics as never, null!, gateway as never, quota as never);
    const service = new WebRoomService(
        { get: (key: string) => entries.get(key), set: (key: string, value: unknown) => entries.set(key, value) } as never,
        null!,
        playback as never,
        player as never,
        queue,
        null!,
        null!,
    );
    return { service, player, feature, playback, analytics, quota, gateway };
}

it('does not read Related from an offline player', async () => {
    const { service, player } = setup();
    player.playerOnline.mockResolvedValue(false);
    expect(await service.related('room', guest)).toEqual({ status: 'offline' });
    expect(player.getPlayerRelated).not.toHaveBeenCalled();
});

it('shares the player read but issues guest-scoped selections and uses the normal guest quota', async () => {
    const { service, player, quota } = setup();
    const other = { ...guest, userRef: 'web:other' };
    const [a, b] = await Promise.all([service.related('room', guest), service.related('room', other)]);
    expect(player.getPlayerRelated).toHaveBeenCalledTimes(1);
    if (a.status !== 'ok' || b.status !== 'ok') throw new Error('Missing Related selections');
    const id = a.tracks[0].selectionId;
    expect(id).not.toBe(b.tracks[0].selectionId);
    await expect(service.request('room', other, id, 'end')).rejects.toMatchObject({ response: { status: 'selection-not-found' } });
    await expect(service.request('room', guest, id, 'end')).resolves.toEqual({ status: 'added' });
    expect(quota.reserve).toHaveBeenCalledWith('room', guest.userRef, 3, 15);
});

it('rejects a selection when playback changes while the request is being processed', async () => {
    const { service, player, playback, analytics, quota, gateway } = setup();
    const response = await service.related('room', guest);
    if (response.status !== 'ok') throw new Error('Missing Related selections');
    analytics.recordRequest.mockImplementationOnce(async () => {
        player.relatedTrack.mockReturnValue(undefined);
        return 'request-id';
    });
    await expect(service.request('room', guest, response.tracks[0].selectionId, 'end'))
        .rejects.toMatchObject({ response: { status: 'related-track-changed' } });
    expect(playback.addToQueue).not.toHaveBeenCalled();
    expect(gateway.addToQueueCommand).not.toHaveBeenCalled();
    expect(quota.release).toHaveBeenCalledWith('room', guest.userRef, 'reservation');
    expect(analytics.markRequestFailed).toHaveBeenCalledWith('request-id');
});

it('checks the latest room video policy for a Related music video', async () => {
    const { service, player, feature, playback } = setup();
    feature.allowVideoSearch = true;
    player.getPlayerRelated.mockResolvedValue({ status: 'ok', tracks: [
        { videoId: 'bbbbbbbbbbb', title: 'Video', artist: 'Artist', musicVideoType: 'MUSIC_VIDEO_TYPE_OMV' },
    ] });
    const response = await service.related('room', guest);
    if (response.status !== 'ok') throw new Error('Missing Related selections');
    const id = response.tracks[0].selectionId;
    feature.allowVideoSearch = false;
    await expect(service.request('room', guest, id, 'end')).rejects.toMatchObject({ response: { status: 'video-disabled' } });
    expect(playback.addToQueue).not.toHaveBeenCalled();
    feature.allowVideoSearch = true;
    await expect(service.request('room', guest, id, 'end')).resolves.toEqual({ status: 'added' });
    expect(playback.addToQueue).toHaveBeenCalledTimes(1);
});

it('rejects Related requests at the guest quota ceiling', async () => {
    const { service, quota, playback, analytics, gateway } = setup();
    const response = await service.related('room', guest);
    if (response.status !== 'ok') throw new Error('Missing Related selections');
    quota.reserve.mockResolvedValue({ allowed: false, retryAt: 12345 });
    await expect(service.request('room', guest, response.tracks[0].selectionId, 'end'))
        .rejects.toMatchObject({ response: { status: 'guest-request-limit', retryAt: 12345 } });
    expect(playback.addToQueue).not.toHaveBeenCalled();
    expect(analytics.recordRequest).not.toHaveBeenCalled();
    expect(gateway.addToQueueCommand).not.toHaveBeenCalled();
});
