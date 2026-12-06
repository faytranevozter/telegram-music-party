import { Test } from '@nestjs/testing';
import { WebRoomController } from './web-room.controller';
import { WebRoomService } from './web-room.service';
import { WebRoomAccessService } from './web-room-access.service';
import { WebRateLimitService } from './web-rate-limit.service';
import { WebRoomStateService } from './web-room-state.service';
import { WebRoomSettingsService } from './web-room-settings.service';

it('joins through HTTP, rejects extra fields, and requires room authentication', async () => {
    const join = jest
        .fn()
        .mockResolvedValue({ token: 'test-session', room: { name: 'Party' } });
    const requireLimit = jest.fn().mockResolvedValue(undefined);
    const actor = { userRef: 'web:guest' };
    const authenticate = jest
        .fn()
        .mockResolvedValue({ room: { id: 'room-id' }, actor });
    const search = jest.fn().mockResolvedValue([]);
    const recentlyPlayed = jest
        .fn()
        .mockResolvedValue({ items: [], windowSeconds: 86400 });
    const requestRecentPlay = jest.fn().mockResolvedValue({ status: 'added' });
    const module = await Test.createTestingModule({
        controllers: [WebRoomController],
        providers: [
            { provide: WebRoomAccessService, useValue: { join, authenticate } },
            {
                provide: WebRateLimitService,
                useValue: { require: requireLimit },
            },
            {
                provide: WebRoomService,
                useValue: { search, recentlyPlayed, requestRecentPlay },
            },
            { provide: WebRoomStateService, useValue: {} },
            { provide: WebRoomSettingsService, useValue: {} },
        ],
    }).compile();
    const app = module.createNestApplication();
    await app.listen(0, '127.0.0.1');
    try {
        const url = `${await app.getUrl()}/api/web/v1`;
        const post = (body: object) =>
            fetch(`${url}/rooms/join`, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify(body),
            });
        expect(
            (
                await post({
                    nickname: 'Guest',
                    shareCode: 'a'.repeat(32),
                    isAdmin: true,
                })
            ).status,
        ).toBe(400);
        expect(
            (await post({ nickname: ' Guest ', shareCode: 'a'.repeat(32) }))
                .status,
        ).toBe(201);
        expect(join).toHaveBeenCalledWith('a'.repeat(32), 'Guest');
        expect(requireLimit).toHaveBeenCalledWith('entry', '127.0.0.1', 10);
        expect((await fetch(`${url}/room`)).status).toBe(401);

        const postSearch = (body: object) =>
            fetch(`${url}/room/search`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    authorization: 'Bearer test-session',
                },
                body: JSON.stringify(body),
            });
        for (const location of [null, 123, '', 'ZZ', 'US-CA']) {
            expect(
                (await postSearch({ query: 'test song', location })).status,
            ).toBe(400);
        }
        expect(search).not.toHaveBeenCalled();
        expect((await postSearch({ query: 'test song' })).status).toBe(201);
        expect(
            (
                await postSearch({
                    query: 'test song',
                    type: 'video',
                    location: ' jp ',
                })
            ).status,
        ).toBe(201);
        expect(search.mock.calls).toEqual([
            ['room-id', actor, 'test song', 'song', undefined],
            ['room-id', actor, 'test song', 'video', 'JP'],
        ]);

        const recent = `${url}/room/recently-played`;
        const headers = {
            authorization: 'Bearer test-session',
            'content-type': 'application/json',
        };
        expect((await fetch(recent)).status).toBe(401);
        const response = await fetch(recent, { headers });
        expect(response.status).toBe(200);
        expect(response.headers.get('cache-control')).toBe('no-store');
        expect(await response.json()).toEqual({
            items: [],
            windowSeconds: 86400,
        });
        expect(recentlyPlayed).toHaveBeenCalledWith('room-id');
        expect(requireLimit).toHaveBeenCalledWith(
            'recently-played',
            actor.userRef,
            20,
        );

        const replay = (body: object) =>
            fetch(`${recent}/requests`, {
                method: 'POST',
                headers,
                body: JSON.stringify(body),
            });
        expect(
            (await replay({ playbackId: 'play-1', roomId: 'other' })).status,
        ).toBe(400);
        expect((await replay({ playbackId: '/bad' })).status).toBe(400);
        expect((await replay({ playbackId: 'play-1' })).status).toBe(201);
        expect(requestRecentPlay).toHaveBeenCalledTimes(1);
        expect(requestRecentPlay).toHaveBeenCalledWith(
            'room-id',
            actor,
            'play-1',
            expect.any(Function),
        );
    } finally {
        await app.close();
    }
});
