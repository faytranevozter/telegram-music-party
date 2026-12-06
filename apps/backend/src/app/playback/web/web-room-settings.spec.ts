import { Test } from '@nestjs/testing';
import { UnauthorizedException } from '@nestjs/common';
import { WebRoomController } from './web-room.controller';
import { WebRoomAccessService } from './web-room-access.service';
import { WebRateLimitService } from './web-rate-limit.service';
import { WebRoomService } from './web-room.service';
import { WebRoomStateService } from './web-room-state.service';
import {
    type RoomSettings,
    WebRoomSettingsService,
} from './web-room-settings.service';
import { PrismaService } from 'src/platform/prisma.service';
import { PlaybackGateway } from '../playback.gateway';
import { PlaybackService } from '../playback.service';
import { YTMusicService } from 'src/platform/yt-music.service';
import Keyv from 'keyv';
import { QueueRequestService } from '../core/queue-request.service';
import { VoteService } from '../core/vote.service';

const initial = {
    maxQueueSize: 10,
    minimumVotes: 2,
    playNextCommand: true,
    dailyPlayNextLimit: 3,
    allowVideoSearch: false,
    searchLocation: null,
    guestRequestLimit: 0,
    guestRequestPeriodMinutes: 10,
    requesterDisplay: 'hidden',
    nextCommand: true,
    nextOnlyAdmin: true,
    previousCommand: true,
    previousOnlyAdmin: true,
    radioCommand: false,
    radioOnlyAdmin: false,
    refreshCommand: false,
    refreshOnlyAdmin: false,
    muteCommand: false,
    unmuteCommand: false,
    volumeCommand: false,
};

describe('web room settings', () => {
    const update = jest.fn();
    const findUnique = jest.fn();
    const changed = jest.fn();
    let service: WebRoomSettingsService;

    beforeEach(() => {
        jest.resetAllMocks();
        findUnique.mockResolvedValue(initial);
        update.mockImplementation(({ data }) =>
            Promise.resolve({ ...initial, ...data }),
        );
        service = new WebRoomSettingsService(
            { feature: { findUnique, update } } as unknown as PrismaService,
            { roomChanged: changed } as unknown as PlaybackGateway,
        );
    });

    it('reads and atomically updates selected settings', async () => {
        expect(await service.get('room')).toEqual(initial);
        expect(
            await service.update('room', {
                minimumVotes: 1,
                dailyPlayNextLimit: 0,
            }),
        ).toEqual({ ...initial, minimumVotes: 1, dailyPlayNextLimit: 0 });
        expect(update).toHaveBeenCalledTimes(1);
        expect(changed).toHaveBeenCalledWith('room');
    });

    it.each([
        {},
        [],
        { roomId: 'other' },
        { minimumVotes: 0 },
        { maxQueueSize: -1 },
        { dailyPlayNextLimit: -1 },
        { minimumVotes: 1.5 },
        { minimumVotes: 2147483648 },
        { minimumVotes: '1' },
        { allowVideoSearch: 1 },
        { nextOnlyAdmin: 1 },
        { allowVideoSearch: true, maxQueueSize: 0 },
        { searchLocation: 'ZZ', maxQueueSize: 3 },
        { searchLocation: false },
    ])('rejects invalid input %p without writing', async (value) => {
        await expect(service.update('room', value)).rejects.toMatchObject({
            status: 400,
        });
        expect(update).not.toHaveBeenCalled();
        expect(changed).not.toHaveBeenCalled();
    });

    it('does not notify after a database failure', async () => {
        update.mockRejectedValue(new Error('database failure'));
        await expect(
            service.update('room', { maxQueueSize: 5 }),
        ).rejects.toThrow('database failure');
        expect(changed).not.toHaveBeenCalled();
    });

    it('enforces session ownership over HTTP', async () => {
        let feature: RoomSettings = { ...initial, syncedLyrics: false };
        findUnique.mockImplementation(() => Promise.resolve(feature));
        update.mockImplementation(({ data }) => {
            feature = { ...feature, ...data };
            return Promise.resolve(feature);
        });
        const searchSongs = jest.fn().mockResolvedValue([]);
        const rooms = new WebRoomService(
            new Keyv(),
            { searchSongs } as unknown as YTMusicService,
            {
                getRoomWithFeatures: () =>
                    Promise.resolve({ Feature: feature }),
            } as unknown as PlaybackService,
            {} as PlaybackGateway,
            {} as QueueRequestService,
            {} as VoteService,
            null!,
        );
        const access = {
            authenticate: jest.fn((token: string) => {
                if (token === 'expired')
                    return Promise.reject(new UnauthorizedException());
                return Promise.resolve({
                    room: { id: 'own-room', chatId: null },
                    actor: {
                        userRef: token,
                        isAdmin: () => Promise.resolve(token === 'owner'),
                    },
                });
            }),
        };
        const module = await Test.createTestingModule({
            controllers: [WebRoomController],
            providers: [
                { provide: WebRoomAccessService, useValue: access },
                {
                    provide: WebRateLimitService,
                    useValue: { require: jest.fn() },
                },
                { provide: WebRoomService, useValue: rooms },
                { provide: WebRoomStateService, useValue: {} },
                { provide: WebRoomSettingsService, useValue: service },
                { provide: PrismaService, useValue: {} },
                { provide: PlaybackGateway, useValue: {} },
            ],
        }).compile();
        const app = module.createNestApplication();
        await app.listen(0, '127.0.0.1');
        try {
            const url = `${await app.getUrl()}/api/web/v1/room`;
            const request = (
                token?: string,
                body?: object,
                path = 'settings',
            ) =>
                fetch(`${url}/${path}`, {
                    method: body ? 'POST' : 'GET',
                    headers: {
                        ...(token ? { authorization: `Bearer ${token}` } : {}),
                        ...(body ? { 'content-type': 'application/json' } : {}),
                    },
                    ...(body ? { body: JSON.stringify(body) } : {}),
                });
            expect((await request()).status).toBe(401);
            expect((await request('expired')).status).toBe(401);
            expect((await request('guest')).status).toBe(403);
            expect((await request('guest', { maxQueueSize: 3 })).status).toBe(
                403,
            );
            expect(
                (await request('guest', { searchLocation: 'JP' })).status,
            ).toBe(403);
            expect(await (await request('owner')).json()).toEqual({
                ...initial,
                syncedLyrics: false,
                searchLocations: expect.arrayContaining(['ID', 'JP', 'US']),
            });
            expect(
                (await request('owner', { roomId: 'other', maxQueueSize: 3 }))
                    .status,
            ).toBe(400);
            expect((await request('owner', { maxQueueSize: 3 })).status).toBe(
                201,
            );
            expect(update).toHaveBeenCalledWith(
                expect.objectContaining({ where: { roomId: 'own-room' } }),
            );
            const search = (token: string, body: object = {}) =>
                request(token, { query: 'test song', ...body }, 'search');
            expect(
                (await request('owner', { searchLocation: ' jp ' })).status,
            ).toBe(201);
            expect((await search('guest')).status).toBe(201);
            expect(searchSongs).toHaveBeenLastCalledWith(
                'test song',
                'song',
                'JP',
            );
            expect((await search('owner', { location: 'US' })).status).toBe(
                201,
            );
            expect(searchSongs).toHaveBeenLastCalledWith(
                'test song',
                'song',
                'US',
            );
            expect((await search('guest', { type: 'video' })).status).toBe(403);
            expect(
                (await request('owner', { searchLocation: null })).status,
            ).toBe(201);
            expect((await search('guest')).status).toBe(201);
            expect(searchSongs).toHaveBeenLastCalledWith(
                'test song',
                'song',
                undefined,
            );
        } finally {
            await app.close();
        }
    });
    it('saves valid guest request settings and rejects out-of-range values', async () => {
        await expect(
            service.update('room', {
                guestRequestLimit: 3,
                guestRequestPeriodMinutes: 10,
            }),
        ).resolves.toMatchObject({
            guestRequestLimit: 3,
            guestRequestPeriodMinutes: 10,
        });
        for (const patch of [
            { guestRequestLimit: 101 },
            { guestRequestPeriodMinutes: 0 },
            { guestRequestPeriodMinutes: 1441 },
            { guestRequestLimit: 1.5 },
            { guestRequestPeriodMinutes: '10' },
        ]) {
            await expect(service.update('room', patch)).rejects.toMatchObject({
                status: 400,
            });
        }
        expect(update).toHaveBeenCalledTimes(1);
    });
    it('accepts the three requester display modes and rejects other values', async () => {
        for (const requesterDisplay of ['name', 'anonymous', 'hidden']) {
            await expect(
                service.update('room', { requesterDisplay }),
            ).resolves.toMatchObject({ requesterDisplay });
        }
        for (const requesterDisplay of ['__proto__', 'public', true, null]) {
            await expect(
                service.update('room', { requesterDisplay }),
            ).rejects.toMatchObject({ status: 400 });
        }
        expect(update).toHaveBeenCalledTimes(3);
    });
});
