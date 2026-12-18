import { PlaybackGateway } from './playback.gateway';
import { PlaybackService } from './playback.service';
import { TelegramNotifier } from './telegram-notifier';
import type { AnalyticsService } from 'src/app/analytics/analytics.service';
import type { Server } from 'socket.io';
import { ENV } from 'src/config/env';

describe('PlaybackGateway player queue', () => {
    const fetchSockets = jest.fn();
    const emitWithAck = jest.fn();
    const timeout = jest.fn(() => ({ emitWithAck }));
    const to = jest.fn(() => ({ timeout }));
    const inRoom = jest.fn(() => ({ fetchSockets }));
    let gateway: PlaybackGateway;

    beforeEach(() => {
        jest.clearAllMocks();
        gateway = new PlaybackGateway(
            {} as PlaybackService,
            {} as AnalyticsService,
            {} as TelegramNotifier,
        );
        gateway.wss = {
            in: inRoom,
            to,
        } as unknown as Server;
        fetchSockets.mockResolvedValue([{ id: 'player' }]);
    });

    it('requests a fresh snapshot from only the room player', async () => {
        emitWithAck.mockResolvedValue([{ available: true, items: [] }]);
        expect(await gateway.getPlayerQueue('room')).toEqual({
            status: 'ok',
            items: [],
        });
        expect(inRoom).toHaveBeenCalledWith('room');
        expect(to).toHaveBeenCalledWith('player');
        expect(timeout).toHaveBeenCalledWith(5000);
        expect(emitWithAck).toHaveBeenCalledWith('get-player-queue');
    });

    it('reports disconnected players without requesting a snapshot', async () => {
        fetchSockets.mockResolvedValue([]);
        expect(await gateway.getPlayerQueue('room')).toEqual({
            status: 'offline',
        });
        expect(to).not.toHaveBeenCalled();
    });

    it('reports a bounded request timeout', async () => {
        emitWithAck.mockRejectedValue(new Error('timeout'));
        expect(await gateway.getPlayerQueue('room')).toEqual({
            status: 'timeout',
        });
    });

    it('discards snapshots from a replaced player', async () => {
        fetchSockets
            .mockResolvedValueOnce([{ id: 'player' }])
            .mockResolvedValueOnce([{ id: 'replacement' }]);
        emitWithAck.mockResolvedValue([{ available: true, items: [] }]);
        expect(await gateway.getPlayerQueue('room')).toEqual({
            status: 'offline',
        });
    });
});

describe('PlaybackGateway autoplay commands', () => {
    const fetchSockets = jest.fn();
    const emitWithAck = jest.fn();
    const timeout = jest.fn(() => ({ emitWithAck }));
    const to = jest.fn(() => ({ timeout }));
    const inRoom = jest.fn(() => ({ fetchSockets }));
    let gateway: PlaybackGateway;

    beforeEach(() => {
        jest.clearAllMocks();
        gateway = new PlaybackGateway(
            {} as PlaybackService,
            {} as AnalyticsService,
            {} as TelegramNotifier,
        );
        gateway.wss = {
            in: inRoom,
            to,
        } as unknown as Server;
        fetchSockets.mockResolvedValue([{ id: 'player' }]);
    });

    it('asks only the room player to start the current song radio', async () => {
        emitWithAck.mockResolvedValue([
            {
                status: 'ok',
                videoId: 'dQw4w9WgXcQ',
                song: 'Never Gonna Give You Up',
                artist: 'Rick Astley',
            },
        ]);

        expect(await gateway.startRadio('room')).toEqual({
            status: 'ok',
            videoId: 'dQw4w9WgXcQ',
            song: 'Never Gonna Give You Up',
            artist: 'Rick Astley',
        });
        expect(inRoom).toHaveBeenCalledWith('room');
        expect(to).toHaveBeenCalledWith('player');
        expect(timeout).toHaveBeenCalledWith(10000);
        expect(emitWithAck).toHaveBeenCalledWith('start-radio');
    });

    it('asks only the room player to rebuild its autoplay queue', async () => {
        emitWithAck.mockResolvedValue([
            {
                status: 'ok',
                videoId: 'dQw4w9WgXcQ',
                song: 'Never Gonna Give You Up',
                artist: 'Rick Astley',
            },
        ]);

        expect(await gateway.refreshAutoplay('room')).toEqual({
            status: 'ok',
            videoId: 'dQw4w9WgXcQ',
            song: 'Never Gonna Give You Up',
            artist: 'Rick Astley',
        });
        expect(inRoom).toHaveBeenCalledWith('room');
        expect(to).toHaveBeenCalledWith('player');
        expect(timeout).toHaveBeenCalledWith(10000);
        expect(emitWithAck).toHaveBeenCalledWith('refresh-autoplay');
    });

    it('returns player-reported refresh failures', async () => {
        emitWithAck.mockResolvedValue([{ status: 'no-current-song' }]);
        expect(await gateway.refreshAutoplay('room')).toEqual({
            status: 'no-current-song',
        });
    });

    it('rejects malformed player responses', async () => {
        emitWithAck.mockResolvedValue([{ status: 'ok', videoId: '' }]);
        expect(await gateway.refreshAutoplay('room')).toEqual({
            status: 'unavailable',
        });
    });

    it('reports disconnected players without sending a request', async () => {
        fetchSockets.mockResolvedValue([]);
        expect(await gateway.refreshAutoplay('room')).toEqual({
            status: 'offline',
        });
        expect(to).not.toHaveBeenCalled();
    });

    it('reports a bounded request timeout', async () => {
        emitWithAck.mockRejectedValue(new Error('timeout'));
        expect(await gateway.refreshAutoplay('room')).toEqual({
            status: 'timeout',
        });
    });

    it('discards responses from a replaced player', async () => {
        fetchSockets
            .mockResolvedValueOnce([{ id: 'player' }])
            .mockResolvedValueOnce([{ id: 'replacement' }]);
        emitWithAck.mockResolvedValue([
            {
                status: 'ok',
                videoId: 'dQw4w9WgXcQ',
                song: 'Song',
                artist: 'Artist',
            },
        ]);
        expect(await gateway.refreshAutoplay('room')).toEqual({
            status: 'offline',
        });
    });
});

describe('PlaybackGateway room admission', () => {
    const room = { id: 'room', chatId: 'chat', threadId: null };
    let gateway: PlaybackGateway;
    let analytics: { closeRoomSessions: jest.Mock };
    let notifier: {
        sendMessage: jest.Mock;
        sendPlaybackNotification: jest.Mock;
    };
    let service: {
        getRoom: jest.Mock;
        getRoomFeature: jest.Mock;
        getRoomDevices: jest.Mock;
        getRoomDevice: jest.Mock;
        addDevice: jest.Mock;
        removeDevice: jest.Mock;
        getQueues: jest.Mock;
    };

    function makeSocket(id = 'socket-1') {
        const socket = {
            id,
            data: {} as Record<string, unknown>,
            emit: jest.fn(),
            join: jest.fn(),
            leave: jest.fn(),
        };
        return socket as unknown as {
            id: string;
            data: Record<string, unknown>;
            emit: jest.Mock;
            join: jest.Mock;
            leave: jest.Mock;
        };
    }

    beforeEach(() => {
        analytics = {
            closeRoomSessions: jest.fn().mockResolvedValue(undefined),
        };
        service = {
            getRoom: jest.fn().mockResolvedValue(room),
            getRoomFeature: jest
                .fn()
                .mockResolvedValue({ syncedLyrics: false }),
            getRoomDevices: jest.fn().mockResolvedValue([]),
            getRoomDevice: jest.fn().mockResolvedValue(null),
            addDevice: jest.fn().mockResolvedValue(undefined),
            removeDevice: jest.fn().mockResolvedValue(undefined),
            getQueues: jest.fn().mockResolvedValue([]),
        };
        notifier = {
            sendMessage: jest.fn().mockResolvedValue(undefined),
            sendPlaybackNotification: jest.fn().mockResolvedValue(undefined),
        };
        gateway = new PlaybackGateway(
            service as unknown as PlaybackService,
            analytics as unknown as AnalyticsService,
            notifier as unknown as TelegramNotifier,
        );
        gateway.wss = {
            in: jest.fn(() => ({
                fetchSockets: jest.fn().mockResolvedValue([]),
            })),
        } as unknown as Server;
    });

    const playing = {
        roomId: 'room',
        state: 'playing',
        videoId: 'dQw4w9WgXcQ',
        song: 'Title',
        artist: 'Artist',
        volume: 25,
        muted: false,
    };

    async function admitPlayer(id?: string) {
        const socket = Object.assign(makeSocket(id), {
            connected: true,
            rooms: new Set(['room']),
        });
        await gateway.onJoin(socket as never, {
            id: 'room',
            browser: 'Chrome',
            fingerprint: 'mine',
        });
        return socket;
    }

    it('publishes the initial state silently and notifies only on observed changes', async () => {
        const player = await admitPlayer();
        const changed = jest.fn();
        gateway.watchRoomChanges(changed);
        await gateway.onPlayerState(player as never, playing);
        expect(gateway.currentPlayerState('room')).toEqual({
            state: 'playing',
            volume: 25,
            muted: false,
        });
        expect(changed).toHaveBeenCalledWith('room');
        expect(notifier.sendPlaybackNotification).not.toHaveBeenCalled();

        const paused = { ...playing, state: 'paused' };
        await gateway.onPlayerState(player as never, paused);
        await gateway.onPlayerState(player as never, paused);
        await gateway.onPlayerState(player as never, {
            ...playing,
            volume: 70,
            muted: true,
        });
        expect(notifier.sendPlaybackNotification.mock.calls).toEqual([
            ['chat', null, { type: 'paused', song: 'Title', artist: 'Artist' }],
            [
                'chat',
                null,
                { type: 'resumed', song: 'Title', artist: 'Artist' },
            ],
            [
                'chat',
                null,
                { type: 'volume-changed', direction: 'increased', volume: 70 },
            ],
            ['chat', null, { type: 'mute-changed', muted: true }],
        ]);
        expect(changed).toHaveBeenCalledTimes(3);
    });

    it('publishes playlist mode changes even if playback stays the same', async () => {
        const player = await admitPlayer();
        await gateway.onPlayerState(player as never, {
            ...playing,
            mix: false,
        });
        const changed = jest.fn();
        gateway.watchRoomChanges(changed);
        await gateway.onPlayerState(player as never, { ...playing, mix: true });
        expect(gateway.currentPlayerState('room')?.mix).toBe(true);
        await gateway.onPlayerState(player as never, {
            ...playing,
            mix: false,
        });
        expect(gateway.currentPlayerState('room')?.mix).toBe(false);
        expect(changed).toHaveBeenCalledTimes(2);
    });

    it('publishes only admitted playback clocks and separates same-track replays', async () => {
        const webRooms = ENV.WEB_ROOMS;
        ENV.WEB_ROOMS = {
            enabled: true,
            origin: 'https://example.test',
            secret: Buffer.alloc(32),
        };
        try {
            const player = await admitPlayer();
            const changed = jest.fn();
            const published = jest.fn();
            gateway.watchRoomChanges(changed);
            gateway.watchPlaybackClocks(published);
            const clock = {
                videoId: 'abcdefghijk',
                generation: 1,
                positionMs: 1000,
                durationMs: 90000,
                rate: 1,
                advancing: true,
            };
            expect(player.emit).toHaveBeenCalledWith('joined', [], {
                playerState: true,
                playbackClock: true,
            });
            gateway.onPlaybackClock({ ...player, id: 'other' } as never, {
                roomId: 'room',
                clock,
            });
            gateway.onPlaybackClock(player as never, {
                roomId: 'room',
                clock: { ...clock, positionMs: NaN },
            });
            expect(published).not.toHaveBeenCalled();
            gateway.onPlaybackClock(player as never, { roomId: 'room', clock });
            const first = gateway.playbackClock('room').sample?.trackId;
            expect(first).toBeDefined();
            gateway.onPlaybackClock(player as never, {
                roomId: 'room',
                clock: null,
            });
            expect(gateway.playbackClock('room')).toMatchObject({
                track: { trackId: first },
                sample: null,
            });
            gateway.onPlaybackClock(player as never, {
                roomId: 'room',
                clock: { ...clock, generation: 2 },
            });
            expect(gateway.playbackClock('room').sample?.trackId).not.toBe(
                first,
            );
            gateway.onPlaybackClock(player as never, { roomId: 'room', clock });
            expect(published).toHaveBeenCalledTimes(3);
            expect(changed).not.toHaveBeenCalled();
            expect(notifier.sendPlaybackNotification).not.toHaveBeenCalled();
        } finally {
            ENV.WEB_ROOMS = webRooms;
        }
    });

    it.each(['same-video replay', 'player replacement'])('discards Related after %s during a player read', async (change) => {
        const webRooms = ENV.WEB_ROOMS;
        ENV.WEB_ROOMS = { enabled: true, origin: 'https://example.test', secret: Buffer.alloc(32) };
        try {
            const player = await admitPlayer();
            let active = player;
            service.getRoomDevice.mockResolvedValue({ name: 'Chrome' });
            const clock = { videoId: playing.videoId, generation: 1, positionMs: 1000, durationMs: 90000, rate: 1, advancing: true };
            gateway.onPlaybackClock(player as never, { roomId: 'room', clock });
            const source = gateway.relatedTrack('room')!;
            const emitWithAck = jest.fn(async () => {
                if (change === 'player replacement') {
                    await gateway.handleDisconnect(player as never);
                    active = await admitPlayer('replacement');
                }
                gateway.onPlaybackClock(active as never, {
                    roomId: 'room', clock: { ...clock, generation: active === player ? 2 : 1 },
                });
                return [{ status: 'ok', tracks: [] }];
            });
            const to = jest.fn(() => ({ timeout: () => ({ emitWithAck }) }));
            gateway.wss = { in: () => ({ fetchSockets: async () => [active] }), to } as unknown as Server;
            await expect(gateway.getPlayerRelated('room', source)).resolves.toEqual({ status: 'unavailable' });
            expect(to).toHaveBeenCalledWith(player.id);
            expect(emitWithAck).toHaveBeenCalledWith('get-player-related', playing.videoId);
            expect(gateway.relatedTrack('room')).toMatchObject({ playerId: active.id, videoId: source.videoId });
            expect(gateway.relatedTrack('room')?.trackId).not.toBe(source.trackId);
        } finally {
            ENV.WEB_ROOMS = webRooms;
        }
    });

    it('does not announce pause or resume for track changes or standby', async () => {
        const player = await admitPlayer();
        await gateway.onPlayerState(player as never, playing);
        await gateway.onPlayerState(player as never, {
            ...playing,
            state: 'paused',
            videoId: 'abcdefghijk',
        });
        await gateway.onPlayerState(player as never, {
            ...playing,
            state: 'standby',
            videoId: null,
        });
        await gateway.onPlayerState(player as never, playing);
        expect(notifier.sendPlaybackNotification).not.toHaveBeenCalled();
    });

    it('ignores invalid reports and reports from other or disconnected sockets', async () => {
        const player = await admitPlayer();
        await gateway.onPlayerState(player as never, {
            ...playing,
            volume: 101,
        });
        await gateway.onPlayerState(player as never, {
            ...playing,
            roomId: 'other',
        });
        await gateway.onPlayerState(
            { ...player, id: 'other' } as never,
            playing,
        );
        expect(gateway.currentPlayerState('room')).toBeNull();

        await gateway.onPlayerState(player as never, playing);
        player.connected = false;
        await gateway.handleDisconnect(player as never);
        await gateway.onPlayerState(player as never, playing);
        expect(gateway.currentPlayerState('room')).toBeNull();
    });

    it('keeps a replacement player baseline when the old socket disconnects', async () => {
        const first = await admitPlayer();
        await gateway.onPlayerState(first as never, playing);
        const replacement = { ...first, id: 'replacement', data: {} };
        await gateway.onJoin(replacement as never, {
            id: 'room',
            browser: 'Chrome',
            fingerprint: 'mine',
        });
        await gateway.onPlayerState(replacement as never, {
            ...playing,
            state: 'paused',
        });
        await gateway.handleDisconnect(first as never);
        expect(gateway.currentPlayerState('room')?.state).toBe('paused');
        expect(notifier.sendPlaybackNotification).not.toHaveBeenCalled();
    });

    it('removes the old socket before admitting a same-device replacement', async () => {
        const first = await admitPlayer();
        const sockets = new Map([[first.id, first]]);
        first.leave.mockImplementation(() => {
            sockets.delete(first.id);
        });
        gateway.wss = {
            in: () => ({
                fetchSockets: () => Promise.resolve([...sockets.values()]),
            }),
        } as unknown as Server;
        const replacement = Object.assign(makeSocket('replacement'), {
            connected: true,
            rooms: new Set(['room']),
        });
        replacement.join.mockImplementation(() => {
            sockets.set(replacement.id, replacement);
        });
        await gateway.onJoin(replacement as never, {
            id: 'room',
            browser: 'Chrome',
            fingerprint: 'mine',
        });
        service.getRoomDevice.mockResolvedValue({
            fingerprint: 'mine',
            name: 'Chrome',
        });
        expect(first.leave).toHaveBeenCalledWith('room');
        expect(await gateway.playerOnline('room')).toBe(true);
        expect(replacement.emit).toHaveBeenCalledWith('joined', [], {
            playerState: true,
            ...(ENV.WEB_ROOMS.enabled ? { playbackClock: true } : {}),
        });
    });

    it('rejects a join when a different device already occupies the room', async () => {
        service.getRoomDevices.mockResolvedValue([
            { id: 'd1', name: 'Other', fingerprint: 'other' },
        ]);
        const socket = makeSocket();

        await gateway.onJoin(socket as never, {
            id: 'room',
            browser: 'Chrome',
            fingerprint: 'mine',
        });

        expect(socket.emit).toHaveBeenCalledWith('join-rejected', {
            reason: 'room-busy',
        });
        expect(socket.join).not.toHaveBeenCalled();
        expect(service.addDevice).not.toHaveBeenCalled();
    });

    it('allows the same fingerprint to reconnect', async () => {
        const queueRow = {
            id: 'request',
            roomId: 'room',
            url: 'video',
            title: 'Track',
            createdAt: new Date(),
            updatedAt: new Date(),
        };
        service.getQueues.mockResolvedValue([
            { ...queueRow, requesterDisplayName: 'Alex' },
        ]);
        service.getRoomDevices.mockResolvedValue([
            { id: 'd1', name: 'Mine', fingerprint: 'mine' },
        ]);
        service.getRoomDevice.mockResolvedValue({
            id: 'd1',
            name: 'Mine',
            fingerprint: 'mine',
        });
        const socket = makeSocket();

        await gateway.onJoin(socket as never, {
            id: 'room',
            browser: 'Chrome',
            fingerprint: 'mine',
        });

        expect(socket.emit).toHaveBeenCalledWith('joined', [queueRow], {
            playerState: true,
            ...(ENV.WEB_ROOMS.enabled ? { playbackClock: true } : {}),
        });
        expect(socket.join).toHaveBeenCalledWith('room');
        expect(service.addDevice).not.toHaveBeenCalled();
    });

    it('admits the first player into an empty room', async () => {
        const socket = makeSocket();

        await gateway.onJoin(socket as never, {
            id: 'room',
            browser: 'Chrome',
            fingerprint: 'mine',
        });

        expect(service.addDevice).toHaveBeenCalledWith(
            'room',
            'mine',
            'Chrome',
        );
        expect(socket.join).toHaveBeenCalledWith('room');
        expect(socket.emit).toHaveBeenCalledWith('joined', [], {
            playerState: true,
            ...(ENV.WEB_ROOMS.enabled ? { playbackClock: true } : {}),
        });
        expect(socket.data.session).toEqual({
            roomId: 'room',
            fingerprint: 'mine',
        });
    });

    it('announces a new player in the room chat', async () => {
        const socket = makeSocket();

        await gateway.onJoin(socket as never, {
            id: 'room',
            browser: 'Chrome',
            fingerprint: 'mine',
        });

        expect(notifier.sendMessage).toHaveBeenCalledWith(
            'chat',
            null,
            'Chrome joined',
        );
    });

    it('stays silent when the room has no Telegram chat', async () => {
        service.getRoom.mockResolvedValue({
            id: 'room',
            chatId: '',
            threadId: null,
        });
        const socket = makeSocket();

        await gateway.onJoin(socket as never, {
            id: 'room',
            browser: 'Chrome',
            fingerprint: 'mine',
        });

        expect(notifier.sendMessage).not.toHaveBeenCalled();
        expect(socket.emit).toHaveBeenCalledWith('joined', [], {
            playerState: true,
            ...(ENV.WEB_ROOMS.enabled ? { playbackClock: true } : {}),
        });
    });

    it('frees the room when the owning socket disconnects', async () => {
        service.getRoomDevice.mockResolvedValue({
            id: 'd1',
            name: 'Mine',
            fingerprint: 'mine',
        });
        const socket = makeSocket();
        socket.data.session = { roomId: 'room', fingerprint: 'mine' };

        await gateway.handleDisconnect(socket as never);

        expect(service.removeDevice).toHaveBeenCalledWith('room', 'mine');
        expect(analytics.closeRoomSessions).toHaveBeenCalledWith(
            'room',
            'interrupted',
        );
    });

    it('does not free the room when the same device reconnected elsewhere', async () => {
        service.getRoomDevice.mockResolvedValue({
            id: 'd1',
            name: 'Mine',
            fingerprint: 'mine',
        });
        gateway.wss = {
            in: jest.fn(() => ({
                fetchSockets: jest.fn().mockResolvedValue([
                    {
                        id: 'socket-2',
                        data: { session: { fingerprint: 'mine' } },
                    },
                ]),
            })),
        } as unknown as Server;
        const socket = makeSocket('socket-1');
        socket.data.session = { roomId: 'room', fingerprint: 'mine' };

        await gateway.handleDisconnect(socket as never);

        expect(service.removeDevice).not.toHaveBeenCalled();
    });

    it('leaves the socket room on explicit leave', async () => {
        service.getRoomDevice.mockResolvedValue({
            id: 'd1',
            name: 'Mine',
            fingerprint: 'mine',
            room,
        });
        const socket = makeSocket();

        socket.data.session = { roomId: 'room', fingerprint: 'mine' };
        await gateway.onLeave(
            { ...socket, rooms: new Set(['room']) } as never,
            {
                roomId: 'room',
                fingerprint: 'mine',
            },
        );

        expect(socket.leave).toHaveBeenCalledWith('room');
        expect(service.removeDevice).toHaveBeenCalledWith('room', 'mine');
        expect(analytics.closeRoomSessions).toHaveBeenCalledWith(
            'room',
            'interrupted',
        );
    });
});

describe('PlaybackGateway playback reports', () => {
    const getRoomDevice = jest.fn();
    const recordPlayback = jest.fn();
    const sendPlaybackNotification = jest.fn();
    const notifier = {
        sendPlaybackNotification,
    } as unknown as TelegramNotifier;
    let gateway: PlaybackGateway;

    const report = () => ({
        roomId: 'room',
        playbackId: 'playback-1',
        videoId: 'dQw4w9WgXcQ',
        title: 'Song',
        artist: 'Artist',
        durationMs: 200_000,
        source: 'requested' as const,
        event: 'start' as const,
        startedAt: new Date().toISOString(),
        listenedMs: 0,
    });

    function makeSocket(inRoom = true) {
        return {
            id: 'socket-1',
            data: { session: { roomId: 'room', fingerprint: 'device-1' } },
            rooms: new Set(inRoom ? ['room'] : []),
        };
    }

    beforeEach(() => {
        jest.clearAllMocks();
        getRoomDevice.mockResolvedValue({
            id: 'device',
            fingerprint: 'device-1',
        });
        recordPlayback.mockResolvedValue(false);
        gateway = new PlaybackGateway(
            {
                getRoomDevice,
            } as unknown as PlaybackService,
            { recordPlayback } as unknown as AnalyticsService,
            notifier,
        );
    });

    it('records reports from the admitted device in the room', async () => {
        await gateway.onPlaybackReport(makeSocket() as never, report());
        expect(getRoomDevice).toHaveBeenCalledWith('room', 'device-1');
        expect(recordPlayback).toHaveBeenCalledWith(
            expect.objectContaining({
                playbackId: 'playback-1',
                roomId: 'room',
            }),
        );
        // Analytics is independent of Telegram notifications.
        expect(sendPlaybackNotification).not.toHaveBeenCalled();
    });

    it('invalidates recent plays after persistence and ignores late reports for active identity', async () => {
        const changed = jest.fn();
        gateway.watchRoomChanges(changed);
        const socket = makeSocket() as never;
        const first = report();
        let commit!: (changed: boolean) => void;
        recordPlayback.mockReturnValueOnce(
            new Promise<boolean>((resolve) => {
                commit = resolve;
            }),
        );
        const writing = gateway.onPlaybackReport(socket, first);
        const next = {
            ...first,
            playbackId: 'newer',
            startedAt: new Date(Date.parse(first.startedAt) + 1).toISOString(),
        };
        const starting = gateway.onPlaybackReport(socket, next);
        expect(gateway.recentlyPlayedRevision('room')).toBe(0);
        expect(changed).not.toHaveBeenCalled();
        commit(true);
        await Promise.all([writing, starting]);
        const revision = gateway.recentlyPlayedRevision('room');
        await gateway.onPlaybackReport(socket, { ...first, event: 'progress' });
        await gateway.onPlaybackReport(socket, { ...first, event: 'end' });
        expect(gateway.recentPlaybackContext('room', true).activeId).toBe(
            'newer',
        );
        expect(gateway.recentlyPlayedRevision('room')).toBe(revision);
    });

    it('ignores sockets that are not in the room channel', async () => {
        await gateway.onPlaybackReport(makeSocket(false) as never, report());
        expect(recordPlayback).not.toHaveBeenCalled();
    });

    it('ignores devices that are no longer admitted', async () => {
        getRoomDevice.mockResolvedValue(null);
        await gateway.onPlaybackReport(makeSocket() as never, report());
        expect(recordPlayback).not.toHaveBeenCalled();
    });

    it('ignores the old device after another device takes over the room', async () => {
        // The room is now admitted to a different fingerprint; the old socket
        // may still be connected and buffering reports.
        getRoomDevice.mockResolvedValue(null);
        await gateway.onPlaybackReport(makeSocket() as never, {
            ...report(),
            playbackId: 'old-playback',
        });
        expect(getRoomDevice).toHaveBeenCalledWith('room', 'device-1');
        expect(recordPlayback).not.toHaveBeenCalled();
    });

    it('ignores reports for a different room', async () => {
        await gateway.onPlaybackReport(makeSocket() as never, {
            ...report(),
            roomId: 'other-room',
        });
        expect(recordPlayback).not.toHaveBeenCalled();
    });

    it('ignores malformed reports before querying admission', async () => {
        await gateway.onPlaybackReport(makeSocket() as never, {
            ...report(),
            videoId: '',
        });
        expect(getRoomDevice).not.toHaveBeenCalled();
        expect(recordPlayback).not.toHaveBeenCalled();
    });
});

describe('PlaybackGateway song starts', () => {
    const player = (roomId = 'room-id') =>
        ({
            data: { session: { roomId, fingerprint: 'device' } },
            rooms: new Set([roomId]),
        }) as never;
    const getRoom = jest.fn();
    const removeQueue = jest.fn();
    const removeQueueBefore = jest.fn();
    const removeRoomVotes = jest.fn();
    const findQueueRequest = jest.fn();
    const getRoomFeature = jest.fn();
    const sendPlaybackNotification = jest.fn();
    let gateway: PlaybackGateway;

    beforeEach(() => {
        jest.clearAllMocks();
        getRoom.mockResolvedValue({ id: 'room-id' });
        removeQueue.mockResolvedValue(undefined);
        removeQueueBefore.mockResolvedValue(undefined);
        removeRoomVotes.mockResolvedValue(undefined);
        findQueueRequest.mockResolvedValue(null);
        getRoomFeature.mockResolvedValue({ requesterDisplay: 'name' });
        sendPlaybackNotification.mockResolvedValue(undefined);
        gateway = new PlaybackGateway(
            {
                getRoom,
                getRoomDevice: jest.fn().mockResolvedValue({ id: 'device' }),
                removeQueue,
                removeQueueBefore,
                removeRoomVotes,
                findQueueRequest,
                getRoomFeature,
            } as unknown as PlaybackService,
            {} as AnalyticsService,
            { sendPlaybackNotification } as unknown as TelegramNotifier,
        );
    });

    const nowPlaying = (song = 'Song') => ({
        roomId: 'room-id',
        type: 'now-playing' as const,
        song,
        artist: 'Artist',
    });

    it('labels the Telegram now-playing message with the stored requester', async () => {
        getRoom.mockResolvedValue({
            id: 'room-id',
            chatId: 'chat',
            threadId: null,
        });
        findQueueRequest.mockResolvedValue({ requesterDisplayName: 'Alex' });
        // The extension sends both events back to back; the notification must
        // wait for the start to capture the requester.
        const started = gateway.onStartedNewSong(
            { roomId: 'room-id', videoId: 'song', requestId: 'request-1' },
            player(),
        );
        await gateway.onPlaybackNotification(player(), nowPlaying());
        await started;

        expect(findQueueRequest).toHaveBeenCalledWith(
            'room-id',
            'song',
            'request-1',
        );
        expect(sendPlaybackNotification).toHaveBeenCalledWith('chat', null, {
            type: 'now-playing',
            song: 'Song',
            artist: 'Artist',
            requesterLabel: 'Alex',
        });
    });

    it('follows the room requester display mode and ignores client labels', async () => {
        getRoom.mockResolvedValue({
            id: 'room-id',
            chatId: 'chat',
            threadId: null,
        });
        getRoomFeature.mockResolvedValue({ requesterDisplay: 'hidden' });
        findQueueRequest.mockResolvedValue({ requesterDisplayName: 'Alex' });
        await gateway.onStartedNewSong(
            { roomId: 'room-id', videoId: 'song' },
            player(),
        );
        await gateway.onPlaybackNotification(player(), {
            ...nowPlaying(),
            requesterLabel: 'Spoofed',
        });

        expect(sendPlaybackNotification).toHaveBeenCalledWith('chat', null, {
            type: 'now-playing',
            song: 'Song',
            artist: 'Artist',
        });
    });

    it('forgets the requester when an unrequested track starts', async () => {
        getRoom.mockResolvedValue({
            id: 'room-id',
            chatId: 'chat',
            threadId: null,
        });
        findQueueRequest.mockResolvedValueOnce({
            requesterDisplayName: 'Alex',
        });
        await gateway.onStartedNewSong(
            { roomId: 'room-id', videoId: 'first' },
            player(),
        );
        await gateway.onStartedNewSong(
            { roomId: 'room-id', videoId: 'autoplay' },
            player(),
        );
        await gateway.onPlaybackNotification(player(), nowPlaying('Autoplay'));

        expect(sendPlaybackNotification).toHaveBeenCalledWith('chat', null, {
            type: 'now-playing',
            song: 'Autoplay',
            artist: 'Artist',
        });
    });

    it('clears the started track and the one it replaced', async () => {
        await gateway.onStartedNewSong(
            { roomId: 'room-id', videoId: 'first' },
            player(),
        );
        await gateway.onStartedNewSong(
            {
                roomId: 'room-id',
                videoId: 'second',
            },
            player(),
        );

        expect(removeQueue).toHaveBeenLastCalledWith('room-id', 'second');
        expect(removeQueueBefore).toHaveBeenCalledTimes(1);
        expect(removeQueueBefore).toHaveBeenCalledWith(
            'room-id',
            'first',
            expect.any(Date),
        );
        expect(removeRoomVotes).toHaveBeenCalledTimes(2);
    });

    it('never deletes a repeat through the previous-track path', async () => {
        await gateway.onStartedNewSong(
            { roomId: 'room-id', videoId: 'song' },
            player(),
        );
        await gateway.onStartedNewSong(
            { roomId: 'room-id', videoId: 'song' },
            player(),
        );

        expect(removeQueueBefore).not.toHaveBeenCalled();
    });

    it('ignores starts reported for unknown rooms', async () => {
        getRoom.mockResolvedValue(null);

        await gateway.onStartedNewSong(
            {
                roomId: 'missing-room',
                videoId: 'song',
            },
            player('missing-room'),
        );

        expect(removeQueue).not.toHaveBeenCalled();
        expect(removeRoomVotes).not.toHaveBeenCalled();
    });

    it('does not change votes or queue for a socket that was not admitted', async () => {
        await gateway.onStartedNewSong({ roomId: 'room-id', videoId: 'song' }, {
            data: {},
            rooms: new Set(),
        } as never);
        expect(removeQueue).not.toHaveBeenCalled();
        expect(removeRoomVotes).not.toHaveBeenCalled();
    });
});

describe('PlaybackGateway notifications', () => {
    const getRoom = jest.fn();
    const sendPlaybackNotification = jest.fn();
    const removeQueue = jest.fn();
    const removeQueueRequest = jest.fn();
    const findRequestOwner = jest.fn();
    const playbackService = {
        getRoom,
        removeQueue,
        removeQueueRequest,
    } as unknown as PlaybackService;
    const notifier = {
        sendPlaybackNotification,
    } as unknown as TelegramNotifier;
    let gateway: PlaybackGateway;

    beforeEach(() => {
        getRoom.mockReset();
        sendPlaybackNotification.mockReset();
        removeQueue.mockReset();
        removeQueue.mockResolvedValue(undefined);
        removeQueueRequest.mockReset();
        findRequestOwner.mockReset();
        gateway = new PlaybackGateway(
            playbackService,
            { findRequestOwner } as unknown as AnalyticsService,
            notifier,
        );
    });

    /** The admitted player socket, as the gateway records it on join. */
    function makeSocket(inRoom = true) {
        return {
            id: 'socket-1',
            data: { session: { roomId: 'room-id', fingerprint: 'device-1' } },
            rooms: new Set(inRoom ? ['room-id'] : []),
        };
    }

    it('routes typed notifications through the room Telegram chat', async () => {
        getRoom.mockResolvedValue({
            id: 'room-id',
            chatId: 'chat-id',
            threadId: 42,
        });
        const notification = {
            roomId: 'room-id',
            type: 'queue-empty' as const,
        };

        await gateway.onPlaybackNotification(
            makeSocket() as never,
            notification,
        );

        expect(sendPlaybackNotification).toHaveBeenCalledWith(
            'chat-id',
            42,
            notification,
        );
    });

    it('does not send notifications for unknown rooms', async () => {
        getRoom.mockResolvedValue(null);

        await gateway.onPlaybackNotification(makeSocket() as never, {
            roomId: 'missing-room',
            type: 'queue-empty',
        });

        expect(sendPlaybackNotification).not.toHaveBeenCalled();
    });

    it('drops a refused track from the room queue before notifying', async () => {
        getRoom.mockResolvedValue({
            id: 'room-id',
            chatId: 'chat-id',
            threadId: 42,
        });

        await gateway.onPlaybackNotification(makeSocket() as never, {
            roomId: 'room-id',
            type: 'queue-unavailable',
            videoId: 'dQw4w9WgXcQ',
            song: 'Title',
        });

        expect(removeQueue).toHaveBeenCalledWith('room-id', 'dQw4w9WgXcQ');
        expect(sendPlaybackNotification).toHaveBeenCalledWith(
            'chat-id',
            42,
            expect.objectContaining({ type: 'queue-unavailable' }),
        );
    });

    it('leaves the room queue alone for other notifications', async () => {
        getRoom.mockResolvedValue({
            id: 'room-id',
            chatId: 'chat-id',
            threadId: null,
        });

        await gateway.onPlaybackNotification(makeSocket() as never, {
            roomId: 'room-id',
            type: 'now-playing',
            song: 'Title',
            artist: 'Artist',
        });

        expect(removeQueue).not.toHaveBeenCalled();
    });

    it('notifies the stored requester once and never removes a newer request by video ID', async () => {
        getRoom.mockResolvedValue({ id: 'room-id', chatId: null });
        removeQueueRequest
            .mockResolvedValueOnce(true)
            .mockResolvedValueOnce(false);
        findRequestOwner.mockResolvedValue({
            requesterId: 'web:guest',
            title: 'Good Life',
        });
        const refused = jest.fn();
        gateway.watchQueueRefusals(refused);
        const payload = {
            roomId: 'room-id',
            type: 'queue-unavailable' as const,
            videoId: 'M2VSZYdDkKc',
            requestId: 'original-request',
            song: 'Untrusted label',
        };
        await gateway.onPlaybackNotification(makeSocket() as never, payload);
        await gateway.onPlaybackNotification(makeSocket() as never, payload);
        expect(removeQueueRequest).toHaveBeenCalledWith(
            'room-id',
            'M2VSZYdDkKc',
            'original-request',
        );
        expect(removeQueue).not.toHaveBeenCalled();
        expect(refused).toHaveBeenCalledTimes(1);
        expect(refused).toHaveBeenCalledWith(
            'room-id',
            'web:guest',
            'Good Life',
        );
    });

    it('ignores refused tracks from a socket that is not the admitted device', async () => {
        getRoom.mockResolvedValue({
            id: 'room-id',
            chatId: 'chat-id',
            threadId: 42,
        });

        await gateway.onPlaybackNotification(makeSocket(false) as never, {
            roomId: 'room-id',
            type: 'queue-unavailable',
            videoId: 'dQw4w9WgXcQ',
            song: 'Title',
        });

        expect(removeQueue).not.toHaveBeenCalled();
        expect(sendPlaybackNotification).not.toHaveBeenCalled();
    });

    it('sends nothing for a room with no Telegram chat', async () => {
        getRoom.mockResolvedValue({
            id: 'room-id',
            chatId: '',
            threadId: null,
        });

        await gateway.onPlaybackNotification(makeSocket() as never, {
            roomId: 'room-id',
            type: 'now-playing',
            song: 'Title',
            artist: 'Artist',
        });

        expect(sendPlaybackNotification).not.toHaveBeenCalled();
    });

    it('still drops a refused track in a room with no Telegram chat', async () => {
        getRoom.mockResolvedValue({
            id: 'room-id',
            chatId: '',
            threadId: null,
        });

        await gateway.onPlaybackNotification(makeSocket() as never, {
            roomId: 'room-id',
            type: 'queue-unavailable',
            videoId: 'dQw4w9WgXcQ',
            song: 'Title',
        });

        expect(removeQueue).toHaveBeenCalledWith('room-id', 'dQw4w9WgXcQ');
        expect(sendPlaybackNotification).not.toHaveBeenCalled();
    });
});
