import { WebRoomService } from './web-room.service';
import type { Actor } from '../core/actor';

const song = { videoId: 'v1', title: 'Song', artist: 'Artist' };

function setup(chatId: string | null, feature: object) {
    const request = jest.fn().mockResolvedValue({ status: 'added' });
    const service = new WebRoomService(
        { get: jest.fn().mockResolvedValue(song) } as never,
        null!,
        {
            getRoomWithFeatures: jest
                .fn()
                .mockResolvedValue({ id: 'room', chatId, Feature: feature }),
        } as never,
        { currentPlayerState: jest.fn().mockReturnValue(null) } as never,
        { request } as never,
        null!,
        null!,
    );
    return { service, request };
}

const actor = (source: 'web' | 'telegram', admin = false): Actor => ({
    userRef: `${source}:1`,
    displayName: 'Ana',
    source,
    isAdmin: () => Promise.resolve(admin),
});

const limited = { guestRequestLimit: 3, guestRequestPeriodMinutes: 15 };

describe('guest request quota', () => {
    it('limits web guests in Telegram-linked rooms', async () => {
        const { service, request } = setup('-100', limited);
        await service.request('room', actor('web'), 'sel', 'end');
        expect(request).toHaveBeenCalledWith(
            expect.objectContaining({
                webGuestQuota: { limit: 3, periodMinutes: 15 },
            }),
        );
    });

    it('limits web guests in web-only rooms', async () => {
        const { service, request } = setup(null, limited);
        await service.request('room', actor('web'), 'sel', 'next');
        expect(request).toHaveBeenCalledWith(
            expect.objectContaining({
                webGuestQuota: { limit: 3, periodMinutes: 15 },
            }),
        );
    });

    it('never limits Telegram users', async () => {
        const { service, request } = setup('-100', limited);
        await service.request('room', actor('telegram'), 'sel', 'end');
        expect(request).toHaveBeenCalledWith(
            expect.objectContaining({ webGuestQuota: undefined }),
        );
    });

    it('never limits admins or hosts', async () => {
        const { service, request } = setup(null, limited);
        await service.request('room', actor('web', true), 'sel', 'end');
        expect(request).toHaveBeenCalledWith(
            expect.objectContaining({ webGuestQuota: undefined }),
        );
    });

    it('applies no quota when the limit is 0', async () => {
        const { service, request } = setup('-100', {
            guestRequestLimit: 0,
            guestRequestPeriodMinutes: 10,
        });
        await service.request('room', actor('web'), 'sel', 'end');
        expect(request).toHaveBeenCalledWith(
            expect.objectContaining({ webGuestQuota: undefined }),
        );
    });
});
