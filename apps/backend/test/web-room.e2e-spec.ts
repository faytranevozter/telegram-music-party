import { Global, Module, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createHash, randomUUID } from 'node:crypto';
import { io, type Socket } from 'socket.io-client';
import Keyv from 'keyv';
import KeyvRedis from '@keyv/redis';
import { GuestRequestQuotaService } from 'src/app/playback/core/guest-request-quota.service';
import { PlaybackGateway } from 'src/app/playback/playback.gateway';
import { ENV } from 'src/config/env';
import { PlaybackModule } from 'src/app/playback/playback.module';
import { PlaybackService } from 'src/app/playback/playback.service';
import { QueueRequestService } from 'src/app/playback/core/queue-request.service';
import { TelegramNotifier } from 'src/app/playback/telegram-notifier';
import { WebRoomAccessService } from 'src/app/playback/web/web-room-access.service';
import { PrismaService } from 'src/platform/prisma.service';
import { YTMusicService } from 'src/platform/yt-music.service';
import { KeyvProvider } from 'src/providers/keyv.provider';

@Global()
@Module({
    providers: [PrismaService, KeyvProvider],
    exports: [PrismaService, 'KEYV_CACHE'],
})
class Infrastructure {}

const suite = process.env.WEB_ROOM_E2E === 'true' ? describe : describe.skip;
const song = {
    videoId: 'dQw4w9WgXcQ',
    title: 'Test song',
    artistName: 'Artist',
    channelName: null,
    thumbnailUrl: null,
    durationSeconds: 60,
};

suite('shared web room HTTP and observer contract', () => {
    let app: INestApplication;
    let base: string;
    const roomId = randomUUID();
    const clients: Socket[] = [];
    const telegramNotifications = jest.fn<
        Promise<void>,
        Parameters<TelegramNotifier['sendPlaybackNotification']>
    >();
    const isRoomAdmin = jest.fn<Promise<boolean>, [string, number]>();

    beforeAll(async () => {
        if (!process.env.DATABASE_URL || !process.env.REDIS_URL)
            throw new Error(
                'Explicit disposable DATABASE_URL and REDIS_URL required',
            );
        if (!ENV.WEB_ROOMS.enabled)
            throw new Error(
                'Enable web rooms and supply disposable storage for this suite',
            );
        const module = await Test.createTestingModule({
            imports: [Infrastructure, PlaybackModule],
        })
            .overrideProvider(YTMusicService)
            .useValue({ searchSongs: () => Promise.resolve([song]) })
            .overrideProvider(TelegramNotifier)
            .useValue({
                sendMessage: jest.fn(),
                isRoomAdmin,
                sendPlaybackNotification: telegramNotifications,
            })
            .compile();
        app = module.createNestApplication();
        await app.listen(0, '127.0.0.1');
        base = await app.getUrl();
        const playback = app.get(PlaybackService);
        await playback.addRoom(roomId, `test-${roomId}`, 42, 'Shared room');
        await playback.setFeature(roomId, 'nextCommand', true);
    });

    afterAll(async () => {
        for (const client of clients) client.disconnect();
        if (!app) return;
        const prisma = app.get(PrismaService);
        const cache = app.get<Keyv>('KEYV_CACHE');
        await prisma.room.deleteMany({ where: { id: roomId } });
        await app.close();
        await cache.disconnect();
        await prisma.$disconnect();
    });

    function route(
        path: string,
        body?: object,
        token?: string,
        origin?: string,
    ) {
        return fetch(`${base}/api/web/v1/${path}`, {
            method: body ? 'POST' : 'GET',
            headers: {
                ...(body ? { 'content-type': 'application/json' } : {}),
                ...(token ? { authorization: `Bearer ${token}` } : {}),
                ...(origin ? { origin } : {}),
            },
            body: body ? JSON.stringify(body) : undefined,
        });
    }

    function event<T>(
        socket: Socket,
        name: string,
        accept: (value: T) => boolean = () => true,
    ): Promise<T> {
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                socket.off(name, receive);
                reject(new Error(`Missing event ${name}`));
            }, 3000);
            function receive(value: T) {
                if (!accept(value)) return;
                clearTimeout(timer);
                socket.off(name, receive);
                resolve(value);
            }
            socket.on(name, receive);
        });
    }

    beforeEach(async () => {
        // Only the disposable test server's entry budget is reset; production
        // and other Redis keys are never touched.
        const store = app.get<Keyv>('KEYV_CACHE').store as KeyvRedis<unknown>;
        const digest = createHash('sha256').update('127.0.0.1').digest('hex');
        await store.client.del(`ytparty:web-limit:entry:${digest}`);
    });

    it('publishes qualified recent plays after a committed report and queues an exact offline replay', async () => {
        if (!ENV.WEB_ROOMS.enabled) throw new Error('Web rooms disabled');
        const origin = ENV.WEB_ROOMS.origin;
        const ownerResponse = await route(
            'rooms',
            { name: 'Recent plays', nickname: 'Host' },
            undefined,
            origin,
        );
        expect(ownerResponse.status).toBe(201);
        const owner = (await ownerResponse.json()) as {
            roomId: string;
            shareCode: string;
            token: string;
        };
        const guestResponse = await route(
            'rooms/join',
            { shareCode: owner.shareCode, nickname: 'Guest' },
            undefined,
            origin,
        );
        expect(guestResponse.status).toBe(201);
        const guest = (await guestResponse.json()) as { token: string };
        const observer = io(`${base}/web-room`, {
            auth: { token: guest.token },
            autoConnect: false,
            transports: ['websocket'],
            extraHeaders: { Origin: origin },
        });
        const player = io(base, {
            autoConnect: false,
            transports: ['websocket'],
        });
        clients.push(observer, player);
        try {
            const initial = event(observer, 'room:state');
            observer.connect();
            await initial;
            const joined = event(player, 'joined');
            player
                .connect()
                .emit('join', {
                    id: owner.roomId,
                    fingerprint: 'recent-player',
                    browser: 'Test',
                });
            await joined;

            type State = {
                recentlyPlayedRevision: number;
                playerOnline: boolean;
                nowPlaying: { videoId: string } | null;
            };
            const started = event<State>(
                observer,
                'room:state',
                ({ nowPlaying }) => nowPlaying?.videoId === song.videoId,
            );
            const playbackId = randomUUID();
            const report = {
                roomId: owner.roomId,
                playbackId,
                videoId: song.videoId,
                title: song.title,
                artist: song.artistName,
                startedAt: new Date().toISOString(),
                source: 'manual',
                listenedMs: 31_000,
            };
            player.emit('playback-report', { ...report, event: 'start' });
            const firstState = await started;
            const feed = () =>
                route('room/recently-played', undefined, guest.token, origin);
            expect(await (await feed()).json()).toMatchObject({ items: [] });

            const ended = event<State>(
                observer,
                'room:state',
                (state) =>
                    state.recentlyPlayedRevision !==
                        firstState.recentlyPlayedRevision && !state.nowPlaying,
            );
            player.emit('playback-report', {
                ...report,
                event: 'end',
                endReason: 'skipped',
            });
            await ended;
            expect(await (await feed()).json()).toMatchObject({
                windowSeconds: 86400,
                items: [
                    {
                        playbackId,
                        videoId: song.videoId,
                        title: song.title,
                        artist: song.artistName,
                        startedAt: report.startedAt,
                    },
                ],
            });
            const offline = event<State>(
                observer,
                'room:state',
                (state) => !state.playerOnline,
            );
            player.disconnect();
            await offline;

            const replay = () =>
                route(
                    'room/recently-played/requests',
                    { playbackId },
                    guest.token,
                    origin,
                );
            expect((await replay()).status).toBe(201);
            expect((await replay()).status).toBe(409);
            const prisma = app.get(PrismaService);
            const requests = await prisma.songRequest.findMany({
                where: { roomId: owner.roomId },
            });
            expect(requests).toHaveLength(1);
            expect(requests[0]).toMatchObject({
                videoId: song.videoId,
                requesterId: expect.stringMatching(/^web:/),
                source: 'queue',
            });
            expect(
                (
                    await route(
                        'room/invite',
                        { mode: 'rotate' },
                        owner.token,
                        origin,
                    )
                ).status,
            ).toBe(201);
            expect((await feed()).status).toBe(401);
            expect((await replay()).status).toBe(401);
        } finally {
            observer.disconnect();
            player.disconnect();
            await app
                .get(PrismaService)
                .room.deleteMany({ where: { id: owner.roomId } });
        }
    });

    it('exchanges a Telegram host link once and rechecks admin access', async () => {
        const access = app.get(WebRoomAccessService);
        const playback = app.get(PlaybackService);
        const hostRoomId = randomUUID();
        await playback.addRoom(hostRoomId, '-1001234', 42, 'Hosted room');
        await playback.setFeature(hostRoomId, 'nextCommand', true);
        await playback.setFeature(hostRoomId, 'nextOnlyAdmin', true);
        const issue = () =>
            access.issueTelegramHostLink(
                hostRoomId,
                '-1001234',
                17,
                'Topic admin',
            );
        const exchange = (code: string) =>
            route('rooms/telegram-host', { code });
        const player = io(base, {
            transports: ['websocket'],
            autoConnect: false,
            reconnection: false,
        });
        try {
            isRoomAdmin.mockResolvedValue(false);
            expect((await exchange(await issue())).status).toBe(401);
            isRoomAdmin.mockResolvedValue(true);
            const code = await issue();
            expect(
                (
                    await route('rooms/join', {
                        shareCode: code,
                        nickname: 'Guest',
                    })
                ).status,
            ).toBe(404);
            const responses = await Promise.all([
                exchange(code),
                exchange(code),
            ]);
            expect(responses.map(({ status }) => status).sort()).toEqual([
                201, 401,
            ]);
            const { token } = (await responses
                .find(({ ok }) => ok)!
                .json()) as { token: string };
            const { actor } = await access.authenticate(token);
            expect(actor).toMatchObject({
                userRef: 'telegram:17',
                source: 'web',
            });
            expect(isRoomAdmin).toHaveBeenCalledWith('-1001234', 17);
            const state = (await (
                await route('room', undefined, token)
            ).json()) as {
                role: string;
                telegramHost: boolean;
                capabilities: { controls: string[] };
            };
            expect(state).toMatchObject({ role: 'owner', telegramHost: true });
            expect(state.capabilities.controls).toContain('next');
            expect(
                await (await route('room/setup', undefined, token)).json(),
            ).toEqual({ roomId: hostRoomId, shareCode: null });
            const settings = await route('room/settings', undefined, token);
            expect(settings.status).toBe(200);
            expect(await settings.json()).toMatchObject({
                nextOnlyAdmin: true,
            });
            expect(
                (
                    await route(
                        'room/settings',
                        {
                            minimumVotes: 3,
                            radioCommand: true,
                            radioOnlyAdmin: true,
                        },
                        token,
                    )
                ).status,
            ).toBe(201);
            expect(
                (await playback.getRoomByChatId('-1001234', 42))?.Feature,
            ).toMatchObject({
                minimumVotes: 3,
                radioCommand: true,
                radioOnlyAdmin: true,
            });
            const invite = await route(
                'room/invite',
                { mode: 'enable' },
                token,
            );
            expect(invite.status).toBe(201);
            const { url } = (await invite.json()) as { url: string };
            const shareCode = new URL(url).hash.slice(1);
            const joined = await route('rooms/join', {
                shareCode,
                nickname: 'Guest',
            });
            expect(joined.status).toBe(201);
            const { token: guest } = (await joined.json()) as { token: string };
            expect(
                (await route('room/settings', undefined, guest)).status,
            ).toBe(403);
            expect(
                (await route('room/settings', { minimumVotes: 9 }, guest))
                    .status,
            ).toBe(403);
            expect(
                (await route('room/invite', { mode: 'disable' }, guest)).status,
            ).toBe(403);
            expect(
                (await route('room/invite', { mode: 'disable' }, token)).status,
            ).toBe(201);
            expect((await route('room', undefined, guest)).status).toBe(401);
            expect((await route('room/close', {}, token)).status).toBe(403);
            expect((await route('room', undefined, token)).status).toBe(200);
            const admitted = event(player, 'joined');
            player.connect().emit('join', {
                id: hostRoomId,
                fingerprint: 'telegram-host-player',
                browser: 'Test',
            });
            await admitted;
            const next = event(player, 'next');
            expect(
                (await route('room/control', { action: 'next' }, token)).status,
            ).toBe(201);
            await next;
            isRoomAdmin.mockResolvedValue(false);
            expect(
                (await route('room/settings', { minimumVotes: 9 }, token))
                    .status,
            ).toBe(401);
            expect(
                (await route('room/control', { action: 'next' }, token)).status,
            ).toBe(401);
        } finally {
            player.disconnect();
            await app
                .get(PrismaService)
                .room.delete({ where: { id: hostRoomId } });
            isRoomAdmin.mockReset();
        }
    });

    it('shares requests with Telegram and streams player state until the invite is rotated', async () => {
        const access = app.get(WebRoomAccessService);
        const origin = ENV.WEB_ROOMS.enabled ? ENV.WEB_ROOMS.origin : '';
        const shareCode = await access.setInvite(roomId, 'enable');
        const join = await route(
            'rooms/join',
            { shareCode, nickname: 'Guest' },
            undefined,
            origin,
        );
        expect(join.status).toBe(201);
        expect(join.headers.get('access-control-allow-origin')).toBe(origin);
        const { token } = (await join.json()) as { token: string };
        expect(
            (await route('room', undefined, token, 'https://other.example'))
                .status,
        ).toBe(403);
        expect(
            (await route('room/control', { action: 'next' }, token)).status,
        ).toBe(403);
        expect((await route('room/setup', undefined, token)).status).toBe(403);
        expect(
            (await route('room/control', { action: 'volume-up' }, token))
                .status,
        ).toBe(403);
        expect(
            (await route('room/control', { action: 'volume-down' }, token))
                .status,
        ).toBe(403);
        const invalid = io(`${base}/web-room`, {
            auth: { token: 'invalid' },
            extraHeaders: { Origin: origin },
            transports: ['websocket'],
            autoConnect: false,
            reconnection: false,
        });
        clients.push(invalid);
        const denied = event(invalid, 'connect_error');
        invalid.connect();
        await denied;
        const observer = io(`${base}/web-room`, {
            auth: { token },
            extraHeaders: { Origin: origin },
            transports: ['websocket'],
            autoConnect: false,
            reconnection: false,
        });
        clients.push(observer);
        const playerOnly = jest.fn();
        observer.on('addToQueue', playerOnly);
        type State = {
            playerOnline: boolean;
            queue: unknown[];
            nowPlaying: { title: string } | null;
            playerState: {
                state: string;
                volume: number;
                muted: boolean;
            } | null;
        };
        const starting = event<State>(observer, 'room:state');
        observer.connect();
        expect(await starting).toMatchObject({
            playerOnline: false,
            queue: [],
        });
        const player = io(base, {
            transports: ['websocket'],
            autoConnect: false,
            reconnection: false,
        });
        clients.push(player);
        const admitted = event(player, 'joined');
        const online = event<State>(
            observer,
            'room:state',
            (state) => state.playerOnline,
        );
        player.connect().emit('join', {
            id: roomId,
            fingerprint: 'integration-player',
            browser: 'Test',
        });
        await admitted;
        await online;
        player.on('get-player-queue', (reply: (value: unknown) => void) =>
            reply({
                available: true,
                items: [
                    {
                        url: 'history',
                        title: 'Earlier track',
                        artist: '',
                        current: false,
                    },
                    {
                        url: 'current',
                        title: 'Current track',
                        artist: '',
                        current: true,
                    },
                    {
                        url: 'recommendation',
                        title: 'Recommended track',
                        artist: 'Artist',
                        current: false,
                    },
                ],
            }),
        );
        expect((await route('room/autoplay')).status).toBe(401);
        const preview = await route('room/autoplay', undefined, token);
        expect(preview.status).toBe(200);
        expect(await preview.json()).toEqual({
            status: 'ok',
            tracks: [
                {
                    videoId: 'recommendation',
                    title: 'Recommended track',
                    artist: 'Artist',
                },
            ],
        });
        const search = await route(
            'room/search',
            { query: 'test song' },
            token,
        );
        expect(search.status).toBe(201);
        const [selection] = (await search.json()) as { selectionId: string }[];
        const second = await route('rooms/join', {
            shareCode,
            nickname: 'Other',
        });
        const { token: other } = (await second.json()) as { token: string };
        expect(
            (
                await route(
                    'room/requests',
                    { selectionId: selection.selectionId, position: 'end' },
                    other,
                )
            ).status,
        ).toBe(404);
        const playerRequest = event(player, 'addToQueue');
        const queued = event<State>(
            observer,
            'room:state',
            (state) => state.queue.length === 1,
        );
        await app.get(PlaybackService).setFeature(roomId, 'maxQueueSize', 1);
        expect(
            (
                await route(
                    'room/requests',
                    { selectionId: selection.selectionId, position: 'end' },
                    token,
                )
            ).status,
        ).toBe(201);
        await playerRequest;
        await queued;
        expect(playerOnly).not.toHaveBeenCalled();
        const playback = app.get(PlaybackService);
        const named = event<{ queue: { requesterLabel?: string }[] }>(
            observer,
            'room:state',
            (state) => state.queue[0]?.requesterLabel === 'Guest',
        );
        await playback.setFeature(roomId, 'requesterDisplay', 'name');
        app.get(PlaybackGateway).roomChanged(roomId);
        expect((await named).queue).toEqual([
            {
                videoId: song.videoId,
                title: expect.any(String) as unknown,
                requesterLabel: 'Guest',
            },
        ]);
        const telegramRoom = await playback.getRoomByChatId(
            `test-${roomId}`,
            42,
        );
        expect(await playback.getQueues(telegramRoom!.id)).toMatchObject([
            { url: song.videoId },
        ]);
        const queueService = app.get(QueueRequestService);
        await playback.setFeature(roomId, 'maxQueueSize', 2);
        const room = (await playback.getRoomWithFeatures(roomId))!;
        const telegramActor = {
            userRef: 'telegram:42',
            displayName: 'Test',
            source: 'telegram' as const,
            isAdmin: () => Promise.resolve(false),
        };
        const before = await route(
            'room/search',
            { query: 'test song' },
            token,
        );
        expect(before.status).toBe(201);
        const [webSelection] = (await before.json()) as {
            selectionId: string;
        }[];
        // Two distinct tracks vie for the final slot through the same core.
        await playback.removeQueue(roomId, song.videoId);
        await playback.addToQueue(roomId, 'filler', 'Existing song');
        const telegramSong = { ...song, videoId: 'abcdefghijk' };
        const [telegram, web] = await Promise.all([
            queueService.request({
                room,
                actor: telegramActor,
                position: 'end',
                videoId: telegramSong.videoId,
                loadSong: () => Promise.resolve(telegramSong),
            }),
            route(
                'room/requests',
                { selectionId: webSelection.selectionId, position: 'end' },
                token,
            ),
        ]);
        if (telegram.status === 'added') {
            expect(web.status).toBe(409);
            expect(await web.json()).toEqual({ status: 'queue-full' });
        } else {
            expect(telegram.status).toBe('queue-full');
            expect(web.status).toBe(201);
        }
        expect(await playback.getQueues(roomId)).toHaveLength(2);
        expect(
            await app.get(PrismaService).songRequest.findFirst({
                where: { roomId, videoId: song.videoId },
            }),
        ).toMatchObject({
            requesterId: expect.stringMatching(/^web:/) as unknown,
        });
        const observedTrack = event<State>(
            observer,
            'room:state',
            (state) => state.nowPlaying?.title === song.title,
        );
        player.emit('playback-report', {
            roomId,
            playbackId: 'test-play',
            videoId: song.videoId,
            title: song.title,
            artist: 'Artist',
            source: 'requested',
            event: 'start',
            startedAt: new Date().toISOString(),
            listenedMs: 0,
        });
        await observedTrack;
        const baseline = event<State>(
            observer,
            'room:state',
            (state) => state.playerState?.state === 'playing',
        );
        const stateReport = {
            roomId,
            videoId: song.videoId,
            song: song.title,
            artist: 'Artist',
            muted: false,
        };
        player.emit('player-state', {
            ...stateReport,
            state: 'playing',
            volume: 25,
        });
        expect(await baseline).toMatchObject({
            playerState: { state: 'playing', volume: 25, muted: false },
        });
        expect(telegramNotifications).not.toHaveBeenCalled();

        expect(
            await (await route('room/lyrics', undefined, token)).json(),
        ).toEqual({ status: 'disabled' });
        {
            const originalFetch = globalThis.fetch;
            const provider = jest.spyOn(globalThis, 'fetch');
            const lyrics =
                '<tt xmlns="http://www.w3.org/ns/ttml"><body><div><p begin="1s" end="3s">Test line</p></div></body></tt>';
            provider.mockImplementation((input, init) =>
                (input instanceof Request
                    ? input.url
                    : input.toString()
                ).startsWith('https://api.betterlyrics.org/')
                    ? Promise.resolve(Response.json({ ttml: lyrics }))
                    : originalFetch(input, init),
            );
            try {
                const update = event<{ sample: { trackId: string } }>(
                    observer,
                    'room:playback-clock',
                );
                player.emit('playback-clock', {
                    roomId,
                    clock: {
                        videoId: song.videoId,
                        generation: 1,
                        positionMs: 1100,
                        durationMs: 60000,
                        rate: 1,
                        advancing: true,
                    },
                });
                const { sample } = await update;
                expect(
                    await (await route('room', undefined, token)).json(),
                ).toMatchObject({
                    syncedLyrics: false,
                    timelineClock: { sample: { trackId: sample.trackId } },
                });
                const enabledState = event(
                    observer,
                    'room:state',
                    (state: { syncedLyrics?: boolean }) =>
                        state.syncedLyrics === true,
                );
                await playback.setFeature(roomId, 'syncedLyrics', true);
                app.get(PlaybackGateway).roomChanged(roomId);
                await enabledState;
                const response = await route('room/lyrics', undefined, token);
                expect(response.status).toBe(200);
                expect(await response.json()).toMatchObject({
                    status: 'ok',
                    videoId: song.videoId,
                    trackId: sample.trackId,
                    lines: [{ startMs: 1000, endMs: 3000, text: 'Test line' }],
                });
                expect((await route('room/lyrics')).status).toBe(401);
                const disabledState = event(
                    observer,
                    'room:state',
                    (state: { playbackClock?: unknown }) =>
                        !state.playbackClock,
                );
                await playback.setFeature(roomId, 'syncedLyrics', false);
                app.get(PlaybackGateway).roomChanged(roomId);
                expect(await disabledState).toMatchObject({
                    syncedLyrics: false,
                    timelineClock: { sample: { trackId: sample.trackId } },
                });
                expect(
                    await (await route('room/lyrics', undefined, token)).json(),
                ).toEqual({ status: 'disabled' });
            } finally {
                provider.mockRestore();
            }
        }

        const paused = event<State>(
            observer,
            'room:state',
            (state) => state.playerState?.state === 'paused',
        );
        player.emit('player-state', {
            ...stateReport,
            state: 'paused',
            volume: 70,
        });
        expect(await paused).toMatchObject({
            playerState: { state: 'paused', volume: 70, muted: false },
        });
        expect(telegramNotifications.mock.calls.map((call) => call[2])).toEqual(
            [
                { type: 'paused', song: song.title, artist: 'Artist' },
                { type: 'volume-changed', direction: 'increased', volume: 70 },
            ],
        );
        const offline = event<State>(
            observer,
            'room:state',
            (state) => !state.playerOnline,
        );
        player.disconnect();
        expect(await offline).toMatchObject({
            nowPlaying: null,
            playerState: null,
        });
        const disconnected = event(observer, 'disconnect');
        await access.setInvite(roomId, 'rotate');
        await disconnected;
        expect((await route('room', undefined, token)).status).toBe(401);
        expect((await route('room/autoplay', undefined, token)).status).toBe(
            401,
        );
    }, 15_000);

    it('reserves guest quota atomically and retains history across policy changes', async () => {
        const quota = app.get(GuestRequestQuotaService);
        const id = randomUUID();
        const results = await Promise.all(
            Array.from({ length: 4 }, () => quota.reserve(id, 'guest', 3, 10)),
        );
        const accepted = results.filter((result) => result.allowed);
        expect(accepted).toHaveLength(3);
        const denied = results.find((result) => !result.allowed)!;
        const lowered = await quota.reserve(id, 'guest', 1, 20);
        expect(lowered).toMatchObject({ allowed: false });
        if (!lowered.allowed)
            expect(lowered.retryAt).toBeGreaterThanOrEqual(
                denied.retryAt + 600_000,
            );
        expect(await quota.reserve(id, 'fresh-session', 1, 10)).toMatchObject({
            allowed: true,
        });
        expect(await quota.reserve(randomUUID(), 'guest', 1, 10)).toMatchObject(
            { allowed: true },
        );
        await quota.release(id, 'guest', accepted[0].reservationId);
        expect(await quota.reserve(id, 'guest', 3, 10)).toMatchObject({
            allowed: true,
        });
    });

    it('enables both volume controls for a web host without changing guest permissions', async () => {
        const created = await route('rooms', {
            name: 'Volume room',
            nickname: 'Host',
        });
        expect(created.status).toBe(201);
        const {
            token: owner,
            roomId: id,
            shareCode,
        } = (await created.json()) as {
            token: string;
            roomId: string;
            shareCode: string;
        };
        const playback = app.get(PlaybackService);
        const player = io(base, {
            transports: ['websocket'],
            autoConnect: false,
            reconnection: false,
        });
        const actions = [
            ['volume-up', 'volumeUp'],
            ['volume-down', 'volumeDown'],
        ] as const;
        const capabilities = async (token: string) => {
            const response = await route('room', undefined, token);
            expect(response.status).toBe(200);
            return (
                (await response.json()) as {
                    capabilities: { controls: string[] };
                }
            ).capabilities.controls;
        };
        try {
            await playback.setFeature(id, 'volumeCommand', false);
            const joined = await route('rooms/join', {
                shareCode,
                nickname: 'Guest',
            });
            expect(joined.status).toBe(201);
            const { token: guest } = (await joined.json()) as { token: string };
            expect(
                (await route('room/settings', { syncedLyrics: true }, guest))
                    .status,
            ).toBe(403);
            expect(
                await (await route('room/settings', undefined, owner)).json(),
            ).toMatchObject({ syncedLyrics: false });
            expect(
                await (
                    await route('room/settings', { syncedLyrics: true }, owner)
                ).json(),
            ).toMatchObject({ syncedLyrics: true });
            expect(
                await (await route('room', undefined, guest)).json(),
            ).toHaveProperty('playbackClock');
            const ownerControls = await capabilities(owner);
            const guestControls = await capabilities(guest);
            for (const [action] of actions) {
                expect(ownerControls).toContain(action);
                expect(guestControls).not.toContain(action);
                expect(
                    (await route('room/control', { action }, guest)).status,
                ).toBe(403);
                const offline = await route('room/control', { action }, owner);
                expect(offline.status).toBe(409);
                expect(await offline.json()).toMatchObject({
                    status: 'player-offline',
                });
            }

            const admitted = event(player, 'joined');
            player.connect().emit('join', {
                id,
                fingerprint: 'volume-player',
                browser: 'Test',
            });
            await admitted;
            for (const [action, socketEvent] of actions) {
                const [response] = await Promise.all([
                    route('room/control', { action }, owner),
                    event(player, socketEvent),
                ]);
                expect(response.status).toBe(201);
            }

            await playback.setFeature(id, 'volumeCommand', true);
            expect(await capabilities(guest)).toEqual(
                expect.arrayContaining(['volume-up', 'volume-down']),
            );
            for (const [action, socketEvent] of actions) {
                const [response] = await Promise.all([
                    route('room/control', { action }, guest),
                    event(player, socketEvent),
                ]);
                expect(response.status).toBe(201);
            }
        } finally {
            player.disconnect();
            await playback.removeRoom(id);
        }
    });

    it('publishes host settings changes to guests and enforces video search', async () => {
        const created = await route('rooms', {
            name: 'Settings room',
            nickname: 'Host',
        });
        const {
            token: owner,
            roomId: id,
            shareCode,
        } = (await created.json()) as {
            token: string;
            roomId: string;
            shareCode: string;
        };
        try {
            const joined = await route('rooms/join', {
                shareCode,
                nickname: 'Guest',
            });
            const { token: guest } = (await joined.json()) as { token: string };
            const ownerState = (await (
                await route('room', undefined, owner)
            ).json()) as { capabilities: { controls: string[] } };
            const guestState = (await (
                await route('room', undefined, guest)
            ).json()) as { capabilities: { controls: string[] } };
            expect(ownerState.capabilities.controls).toEqual(
                expect.arrayContaining(['next', 'previous']),
            );
            expect(guestState.capabilities.controls).not.toEqual(
                expect.arrayContaining(['next']),
            );
            expect(guestState.capabilities.controls).not.toEqual(
                expect.arrayContaining(['previous']),
            );
            for (const action of ['next', 'previous']) {
                expect(
                    (await route('room/control', { action }, guest)).status,
                ).toBe(403);
                expect(
                    (await route('room/control', { action }, owner)).status,
                ).toBe(409);
            }
            const origin = ENV.WEB_ROOMS.enabled ? ENV.WEB_ROOMS.origin : '';
            const observer = io(`${base}/web-room`, {
                auth: { token: guest },
                extraHeaders: { Origin: origin },
                autoConnect: false,
                transports: ['websocket'],
                reconnection: false,
            });
            clients.push(observer);
            const initial = event(observer, 'room:state');
            observer.connect();
            await initial;
            type State = {
                capabilities: { playNext: boolean; videoSearch: boolean };
            };
            const enabled = event<State>(
                observer,
                'room:state',
                (state) =>
                    state.capabilities.videoSearch &&
                    state.capabilities.playNext,
            );
            expect(
                (
                    await route(
                        'room/settings',
                        { allowVideoSearch: true, playNextCommand: true },
                        owner,
                    )
                ).status,
            ).toBe(201);
            expect(await enabled).not.toHaveProperty('settings');
            const search = await route(
                'room/search',
                { query: 'test song' },
                guest,
            );
            const [selection] = (await search.json()) as {
                selectionId: string;
            }[];
            const playback = app.get(PlaybackService);
            await playback.addToQueue(id, 'existing', 'Existing');
            await playback.addVote(id, 'web:existing');
            const disabled = event<State>(
                observer,
                'room:state',
                (state) =>
                    !state.capabilities.videoSearch &&
                    !state.capabilities.playNext,
            );
            expect(
                (
                    await route(
                        'room/settings',
                        {
                            allowVideoSearch: false,
                            playNextCommand: false,
                            maxQueueSize: 1,
                        },
                        owner,
                    )
                ).status,
            ).toBe(201);
            await disabled;
            expect(
                (
                    await route(
                        'room/search',
                        { query: 'test song', type: 'video' },
                        guest,
                    )
                ).status,
            ).toBe(403);
            expect(
                (
                    await route(
                        'room/requests',
                        {
                            selectionId: selection.selectionId,
                            position: 'next',
                        },
                        guest,
                    )
                ).status,
            ).toBe(403);
            expect(
                (
                    await route(
                        'room/requests',
                        { selectionId: selection.selectionId, position: 'end' },
                        guest,
                    )
                ).status,
            ).toBe(409);
            expect(await playback.getQueues(id)).toHaveLength(1);
            expect(await playback.countVotes(id)).toBe(1);
            expect(
                await (await route('room/settings', undefined, owner)).json(),
            ).toMatchObject({
                maxQueueSize: 1,
                playNextCommand: false,
                allowVideoSearch: false,
            });
            expect(
                (await route('room/settings', undefined, guest)).status,
            ).toBe(403);
            const reenabled = event<State>(
                observer,
                'room:state',
                (state) =>
                    state.capabilities.videoSearch &&
                    state.capabilities.playNext,
            );
            expect(
                (
                    await route(
                        'room/settings',
                        { allowVideoSearch: true, playNextCommand: true },
                        owner,
                    )
                ).status,
            ).toBe(201);
            await reenabled;
            await playback.removeQueue(id, 'existing');
            expect(
                (await route('room/settings', { dailyPlayNextLimit: 1 }, owner))
                    .status,
            ).toBe(201);
            expect(
                (
                    await route(
                        'room/requests',
                        {
                            selectionId: selection.selectionId,
                            position: 'next',
                        },
                        guest,
                    )
                ).status,
            ).toBe(201);
            expect(
                (
                    await route(
                        'room/settings',
                        { requesterDisplay: 'name' },
                        guest,
                    )
                ).status,
            ).toBe(403);
            expect(
                await (await route('room/settings', undefined, owner)).json(),
            ).toMatchObject({ requesterDisplay: 'hidden' });
            for (const [requesterDisplay, label] of [
                ['name', 'Guest'],
                ['anonymous', 'Anonymous'],
                ['hidden', undefined],
            ] as const) {
                type QueueState = {
                    queue: { videoId: string; requesterLabel?: string }[];
                };
                const updated = event<QueueState>(
                    observer,
                    'room:state',
                    (state) =>
                        state.queue.some(
                            (track) =>
                                track.videoId === song.videoId &&
                                track.requesterLabel === label,
                        ),
                );
                const saved = await route(
                    'room/settings',
                    { requesterDisplay },
                    owner,
                );
                expect(saved.status).toBe(201);
                const expectedQueue = [
                    {
                        title: expect.any(String) as unknown,
                        videoId: song.videoId,
                        ...(label ? { requesterLabel: label } : {}),
                    },
                ];
                expect((await updated).queue).toEqual(expectedQueue);
                const { queue } = (await (
                    await route('room', undefined, guest)
                ).json()) as QueueState;
                expect(queue).toEqual(expectedQueue);
            }
            await playback.removeQueue(id, song.videoId);
            const quota = await route(
                'room/requests',
                { selectionId: selection.selectionId, position: 'next' },
                guest,
            );
            expect(quota.status).toBe(409);
            expect(await quota.json()).toMatchObject({
                status: 'limit-reached',
            });

            expect(
                (
                    await route(
                        'room/settings',
                        {
                            guestRequestLimit: 1,
                            guestRequestPeriodMinutes: 10,
                            dailyPlayNextLimit: 0,
                        },
                        owner,
                    )
                ).status,
            ).toBe(201);
            const request = (position: 'end' | 'next') =>
                route(
                    'room/requests',
                    { selectionId: selection.selectionId, position },
                    guest,
                );
            expect((await request('end')).status).toBe(201);
            await playback.removeQueue(id, song.videoId);
            const limited = await request('next');
            expect(limited.status).toBe(429);
            expect(await limited.json()).toMatchObject({
                status: 'guest-request-limit',
                retryAt: expect.any(Number) as unknown,
            });
        } finally {
            await app.get(PlaybackService).removeRoom(id);
        }
    }, 15000);

    it('closes a web-only room and revokes guests and the player only when the owner leaves', async () => {
        const created = await route('rooms', {
            name: 'Closing room',
            nickname: 'Host',
        });
        expect(created.status).toBe(201);
        const {
            token,
            roomId: id,
            shareCode,
        } = (await created.json()) as {
            token: string;
            roomId: string;
            shareCode: string;
        };
        const player = io(base, {
            transports: ['websocket'],
            autoConnect: false,
            reconnection: false,
        });
        const prisma = app.get(PrismaService);
        try {
            const join = () =>
                route('rooms/join', { shareCode, nickname: 'Guest' });
            const joined = await join();
            expect(joined.status).toBe(201);
            const { token: guest } = (await joined.json()) as { token: string };
            expect((await route('room/close', {}, guest)).status).toBe(403);
            expect((await route('room', undefined, guest)).status).toBe(200);
            const observer = io(`${base}/web-room`, {
                auth: { token: guest },
                extraHeaders: {
                    Origin: ENV.WEB_ROOMS.enabled ? ENV.WEB_ROOMS.origin : '',
                },
                transports: ['websocket'],
                autoConnect: false,
                reconnection: false,
            });
            clients.push(observer);
            const observing = event(observer, 'room:state');
            observer.connect();
            await observing;
            const admitted = event(player, 'joined');
            player.connect().emit('join', {
                id,
                fingerprint: 'closing-room-player',
                browser: 'Test',
            });
            await admitted;
            await app
                .get(PlaybackService)
                .addToQueue(id, song.videoId, song.title);
            const left = event(player, 'leave');
            const disconnected = event(observer, 'disconnect');
            expect((await route('room/close', {}, token)).status).toBe(201);
            await left;
            await disconnected;
            expect(await prisma.room.findUnique({ where: { id } })).toBeNull();
            expect(await prisma.queue.count({ where: { roomId: id } })).toBe(0);
            expect(await prisma.device.count({ where: { roomId: id } })).toBe(
                0,
            );
            expect((await route('room', undefined, token)).status).toBe(401);
            expect((await route('room', undefined, guest)).status).toBe(401);
            expect((await join()).status).toBe(404);
        } finally {
            player.disconnect();
            await prisma.room.deleteMany({ where: { id } });
        }
    });

    it('creates a web-only owner and throttles concurrent entry requests in Redis', async () => {
        const created = await route('rooms', {
            name: 'Web only',
            nickname: 'Owner',
        });
        expect(created.status).toBe(201);
        const { token, roomId: id } = (await created.json()) as {
            token: string;
            roomId: string;
        };
        try {
            const setup = await route('room/setup', undefined, token);
            expect(setup.status).toBe(200);
            expect(await setup.json()).toMatchObject({ roomId: id });
            expect(
                (await route('room/control', { action: 'play' }, token)).status,
            ).toBe(409);
            const results = await Promise.all(
                Array.from({ length: 11 }, () =>
                    route('rooms/join', {
                        shareCode: 'a'.repeat(32),
                        nickname: 'Test',
                    }),
                ),
            );
            const statuses = results.map((response) => response.status);
            expect(statuses.filter((status) => status === 404)).toHaveLength(9);
            expect(statuses.filter((status) => status === 429)).toHaveLength(2);
            expect(
                statuses.every((status) => status === 404 || status === 429),
            ).toBe(true);
        } finally {
            await app.get(PlaybackService).removeRoom(id);
        }
    });
});
