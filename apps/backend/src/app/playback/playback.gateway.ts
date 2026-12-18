import {
    ConnectedSocket,
    MessageBody,
    OnGatewayDisconnect,
    SubscribeMessage,
    WebSocketGateway,
    WebSocketServer,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { PlaybackService } from './playback.service';
import { TelegramNotifier } from './telegram-notifier';
import {
    AutoplayResult,
    Join,
    PlaybackNotification,
    PlaybackNotificationPayload,
    PlayerQueueResult,
    PlayerState,
    validateAutoplayResult,
    validatePlayerQueue,
    validatePlayerState,
} from 'src/types/playback.type';
import { validatePlaybackReport } from 'src/types/analytics.type';
import { type PlayerRelatedResult, validatePlayerRelated } from 'src/types/player-related';
import { AnalyticsService } from 'src/app/analytics/analytics.service';
import { from, map } from 'rxjs';
import { requesterLabel } from './core/requester-display';
import { randomUUID } from 'node:crypto';
import { ENV } from 'src/config/env';
import {
    validatePlaybackClock,
    type RoomPlaybackClock,
} from 'src/types/playback-clock';

type PlayerSession = { roomId: string; fingerprint: string };

@WebSocketGateway({ cors: { origin: '*' } })
export class PlaybackGateway implements OnGatewayDisconnect {
    constructor(
        private readonly playbackService: PlaybackService,
        private readonly analyticsService: AnalyticsService,
        private readonly telegramNotifier: TelegramNotifier,
    ) {}
    @WebSocketServer() wss: Server;

    /** Serializes admission, departure and playback reports per room. */
    private readonly roomLocks = new Map<string, Promise<void>>();

    /**
     * Last track each room's player reported starting. The room queue is only
     * told what *started*, so a track that was skipped (or that played right
     * after a Play Next) never announces its own departure and would stay
     * queued forever.
     */
    private readonly lastStarted = new Map<
        string,
        { videoId: string; at: Date }
    >();

    private withRoomLock<T>(roomId: string, fn: () => Promise<T>): Promise<T> {
        const previous = this.roomLocks.get(roomId) ?? Promise.resolve();
        const run = previous.then(fn, fn);
        const settled = run.then(
            () => undefined,
            () => undefined,
        );
        this.roomLocks.set(roomId, settled);
        void settled.then(() => {
            if (this.roomLocks.get(roomId) === settled)
                this.roomLocks.delete(roomId);
        });
        return run;
    }

    private setSession(
        socket: Socket,
        session: { roomId: string; fingerprint: string } | null,
    ) {
        const data = socket.data as { session?: PlayerSession };
        if (session) {
            data.session = session;
        } else {
            delete data.session;
        }
    }

    private getSession(socket: { data: unknown }): PlayerSession | undefined {
        const data = socket.data as { session?: PlayerSession } | undefined;
        return data?.session;
    }

    async getPlayerQueue(roomId: string): Promise<PlayerQueueResult> {
        const sockets = await this.wss.in(roomId).fetchSockets();
        if (sockets.length !== 1) return { status: 'offline' };
        const playerId = sockets[0].id;
        try {
            const responses = (await this.wss
                .to(playerId)
                .timeout(5000)
                .emitWithAck('get-player-queue')) as unknown[];
            const active = await this.wss.in(roomId).fetchSockets();
            if (active.length !== 1 || active[0].id !== playerId)
                return { status: 'offline' };
            return validatePlayerQueue(responses[0]);
        } catch {
            return { status: 'timeout' };
        }
    }

    relatedTrack(roomId: string) {
        const player = this.playerStates.get(roomId);
        const clock = this.playbackClocks.get(roomId)?.update;
        const track = clock?.track;
        if (!player || !track || player.snapshot?.state === 'standby') return;
        if (player.snapshot?.videoId && player.snapshot.videoId !== track.videoId) return;
        return { ...track, playerId: player.socketId };
    }

    async getPlayerRelated(
        roomId: string,
        source: NonNullable<ReturnType<PlaybackGateway['relatedTrack']>>,
    ): Promise<PlayerRelatedResult> {
        if (!(await this.playerOnline(roomId))) return { status: 'offline' };
        if (this.relatedTrack(roomId)?.trackId !== source.trackId)
            return { status: 'unavailable' };
        try {
            const responses = (await this.wss
                .to(source.playerId)
                .timeout(5000)
                .emitWithAck('get-player-related', source.videoId)) as unknown[];
            if (!(await this.playerOnline(roomId))) return { status: 'offline' };
            if (this.relatedTrack(roomId)?.trackId !== source.trackId)
                return { status: 'unavailable' };
            return validatePlayerRelated(responses[0]);
        } catch {
            return { status: 'timeout' };
        }
    }

    private async requestAutoplay(
        roomId: string,
        event: 'start-radio' | 'refresh-autoplay',
    ): Promise<AutoplayResult> {
        const sockets = await this.wss.in(roomId).fetchSockets();
        if (sockets.length !== 1) return { status: 'offline' };
        const playerId = sockets[0].id;
        try {
            const responses = (await this.wss
                .to(playerId)
                .timeout(10000)
                .emitWithAck(event)) as unknown[];
            const active = await this.wss.in(roomId).fetchSockets();
            if (active.length !== 1 || active[0].id !== playerId)
                return { status: 'offline' };
            return validateAutoplayResult(responses[0]);
        } catch {
            return { status: 'timeout' };
        }
    }

    startRadio(roomId: string): Promise<AutoplayResult> {
        return this.requestAutoplay(roomId, 'start-radio');
    }

    refreshAutoplay(roomId: string): Promise<AutoplayResult> {
        return this.requestAutoplay(roomId, 'refresh-autoplay');
    }

    // Function to emit events from the server
    playCommand(roomID: string) {
        console.log(`Emitting 'play' event to ${roomID}`);
        this.wss.to(roomID).emit('play');
    }

    countConnectedClients(roomID: string) {
        console.log(`Emitting 'count' event to ${roomID}`);
        return from(this.wss.in(roomID).fetchSockets()).pipe(
            map((sockets) => sockets.length),
        );
    }

    async playerOnline(roomId: string): Promise<boolean> {
        const sockets = await this.wss.in(roomId).fetchSockets();
        const sessions = sockets.map((socket) => this.getSession(socket));
        return (
            sessions.length === 1 &&
            sessions[0]?.roomId === roomId &&
            Boolean(
                await this.playbackService.getRoomDevice(
                    roomId,
                    sessions[0].fingerprint,
                ),
            )
        );
    }

    private readonly webTracks = new Map<
        string,
        { playbackId: string; videoId: string; title: string; artist: string }
    >();
    private readonly webChanges = new Set<(roomId: string) => void>();
    private readonly playerStates = new Map<
        string,
        {
            socketId: string;
            snapshot: NonNullable<
                ReturnType<typeof validatePlayerState>
            > | null;
        }
    >();

    currentPlayerState(roomId: string): PlayerState | null {
        const snapshot = this.playerStates.get(roomId)?.snapshot;
        if (!snapshot) return null;
        const { state, volume, muted, mix, adPlaying } = snapshot;
        return {
            state,
            volume,
            muted,
            ...(mix !== undefined ? { mix } : {}),
            ...(adPlaying !== undefined ? { adPlaying } : {}),
        };
    }

    private clearPlayerState(roomId: string, socketId: string) {
        if (this.playerStates.get(roomId)?.socketId !== socketId) return;
        this.playerStates.delete(roomId);
        if (this.playbackClocks.delete(roomId)) this.clockRevision++;
        this.roomChanged(roomId);
    }

    private clockRevision = 0;
    private readonly playbackClocks = new Map<
        string,
        {
            update: RoomPlaybackClock;
            generation: number;
            trackId: string;
            videoId: string;
            album: string;
        }
    >();
    private readonly clockListeners = new Set<
        (roomId: string, clock: RoomPlaybackClock) => void
    >();

    watchPlaybackClocks(
        listener: (roomId: string, clock: RoomPlaybackClock) => void,
    ) {
        this.clockListeners.add(listener);
        return () => this.clockListeners.delete(listener);
    }

    playbackClock(roomId: string): RoomPlaybackClock {
        const clock = this.playbackClocks.get(roomId)?.update;
        return {
            revision: this.clockRevision,
            track: null,
            sample: null,
            ...clock,
            sentAt: Date.now(),
        };
    }

    lyricsTrack(roomId: string) {
        const clock = this.playbackClocks.get(roomId);
        const sample = clock?.update.sample;
        const track = this.webTracks.get(roomId);
        if (
            !clock ||
            !sample ||
            track?.videoId !== sample.videoId ||
            Date.now() - sample.sampledAt > 20_000
        )
            return;
        return {
            videoId: track.videoId,
            trackId: sample.trackId,
            title: track.title,
            artist: track.artist,
            album: clock.album,
            duration: Math.round(sample.durationMs / 1000),
        };
    }

    @SubscribeMessage('playback-clock')
    onPlaybackClock(
        @ConnectedSocket() socket: Socket,
        @MessageBody() data: unknown,
    ) {
        if (!ENV.WEB_ROOMS.enabled || !data || typeof data !== 'object') return;
        const { roomId, clock } = data as Record<string, unknown>;
        const player =
            typeof roomId === 'string'
                ? this.playerStates.get(roomId)
                : undefined;
        if (
            typeof roomId !== 'string' ||
            !socket.connected ||
            this.getSession(socket)?.roomId !== roomId ||
            !socket.rooms.has(roomId) ||
            player?.socketId !== socket.id
        )
            return;

        const previous = this.playbackClocks.get(roomId);
        if (clock === null) {
            if (!previous?.update.sample) return;
            previous.update = {
                ...previous.update,
                revision: ++this.clockRevision,
                sentAt: Date.now(),
                sample: null,
            };
            for (const listener of this.clockListeners)
                listener(roomId, previous.update);
            return;
        }
        const next = validatePlaybackClock(clock);
        if (
            !next ||
            (previous &&
                (next.generation < previous.generation ||
                    (next.generation === previous.generation &&
                        next.videoId !== previous.videoId)))
        )
            return;
        const { generation, album, ...sample } = next;
        const sameTrack =
            previous?.generation === generation &&
            previous.videoId === sample.videoId;
        const trackId = sameTrack ? previous.trackId : randomUUID();
        const now = Date.now();
        const update = {
            revision: ++this.clockRevision,
            sentAt: now,
            track: { videoId: sample.videoId, trackId },
            sample: { ...sample, sampledAt: now, trackId },
        };
        this.playbackClocks.set(roomId, {
            update,
            generation,
            trackId,
            videoId: sample.videoId,
            album: album || (sameTrack ? previous.album : ''),
        });
        for (const listener of this.clockListeners) listener(roomId, update);
    }

    /**
     * Requester of the track each room's player last started, captured before
     * its queue row is deleted. Absent for tracks that were never requested
     * (autoplay, radio). In memory only: lost on restart.
     */
    private readonly nowPlayingRequesters = new Map<
        string,
        { videoId: string; requesterDisplayName: string | null }
    >();
    /** The `started` handling in flight per room, so `now-playing` can wait for its requester. */
    private readonly pendingStarts = new Map<string, Promise<void>>();

    private readonly recentPlayRevisions = new Map<string, number>();
    private readonly latestObservation = new Map<
        string,
        { id: string; startedAt: string; ended: boolean }
    >();
    private recentPlayRevision = 0;

    recentlyPlayedRevision(roomId: string) {
        return this.recentPlayRevisions.get(roomId) ?? 0;
    }

    private invalidateRecentPlays(roomId: string) {
        this.recentPlayRevisions.set(roomId, ++this.recentPlayRevision);
    }

    recentPlaybackContext(roomId: string, online: boolean) {
        const track = online ? this.webTracks.get(roomId) : undefined;
        const state = online
            ? this.playerStates.get(roomId)?.snapshot
            : undefined;
        const currentVideoId =
            state?.state === 'standby'
                ? null
                : (state?.videoId ?? track?.videoId ?? null);
        return {
            activeId: track?.playbackId ?? null,
            currentVideoId,
            activeUnknown:
                online &&
                state?.state !== 'standby' &&
                (!track || track.videoId !== currentVideoId),
        };
    }

    private clearTrack(roomId: string) {
        this.webTracks.delete(roomId);
        this.latestObservation.delete(roomId);
        this.recentPlayRevisions.delete(roomId);
        this.trackEpochs.delete(roomId);
        this.nowPlayingRequesters.delete(roomId);
    }

    currentTrack(roomId: string) {
        const track = this.webTracks.get(roomId);
        if (!track) return null;
        const requester = this.nowPlayingRequesters.get(roomId);
        return {
            videoId: track.videoId,
            title: track.title,
            artist: track.artist,
            ...(requester?.videoId === track.videoId
                ? { requester: { displayName: requester.requesterDisplayName } }
                : {}),
        };
    }

    private readonly trackEpochs = new Map<string, object>();

    trackEpoch(roomId: string) {
        return this.trackEpochs.get(roomId);
    }

    private readonly queueRefusals = new Set<
        (roomId: string, userRef: string, title: string) => void
    >();

    watchQueueRefusals(
        listener: (roomId: string, userRef: string, title: string) => void,
    ) {
        this.queueRefusals.add(listener);
        return () => this.queueRefusals.delete(listener);
    }

    watchRoomChanges(listener: (roomId: string) => void) {
        this.webChanges.add(listener);
        return () => this.webChanges.delete(listener);
    }

    roomChanged(roomId: string) {
        for (const listener of this.webChanges) listener(roomId);
    }

    pauseCommand(roomID: string) {
        console.log(`Emitting 'pause' event to ${roomID}`);
        this.wss.to(roomID).emit('pause');
    }

    nextCommand(roomID: string) {
        console.log(`Emitting 'next' event to ${roomID}`);
        this.wss.to(roomID).emit('next');
    }

    previousCommand(roomID: string) {
        console.log(`Emitting 'prev' event to ${roomID}`);
        this.wss.to(roomID).emit('prev');
    }

    volumeUp(roomID: string) {
        console.log(`Emitting 'volumeUp' event to ${roomID}`);
        this.wss.to(roomID).emit('volumeUp');
    }

    volumeDown(roomID: string) {
        console.log(`Emitting 'volumeDown' event to ${roomID}`);
        this.wss.to(roomID).emit('volumeDown');
    }

    muteCommand(roomID: string) {
        console.log(`Emitting 'mute' event to ${roomID}`);
        this.wss.to(roomID).emit('mute');
    }

    unmuteCommand(roomID: string) {
        console.log(`Emitting 'unmute' event to ${roomID}`);
        this.wss.to(roomID).emit('unmute');
    }

    lyricsCommand(roomID: string) {
        console.log(`Emitting 'lyrics' event to ${roomID}`);
        this.wss.to(roomID).emit('lyrics');
    }

    addToQueueCommand(
        roomID: string,
        videoId: string,
        position: 'end' | 'next' = 'end',
        title?: string,
        requestId?: string,
    ) {
        console.log(`Emitting 'addToQueue' event to ${roomID}`);
        this.wss
            .to(roomID)
            .emit('addToQueue', { videoId, position, title, requestId });
        this.roomChanged(roomID);
    }

    leave(roomID: string) {
        console.log(`Emitting 'leave' event to ${roomID}`);
        this.wss.to(roomID).emit('leave');
        this.playerStates.delete(roomID);
        if (this.playbackClocks.delete(roomID)) this.clockRevision++;
        this.clearTrack(roomID);
        this.roomChanged(roomID);
    }

    @SubscribeMessage('join')
    async onJoin(@ConnectedSocket() socket: Socket, @MessageBody() data: Join) {
        // get room
        const room = await this.playbackService.getRoom(data.id);

        if (!room) {
            console.log('join: room not found');
            return;
        }

        // Admission control: at most one player per room.
        // The existing device must leave or disconnect before another can join.
        await this.withRoomLock(room.id, async () => {
            const devices = await this.playbackService.getRoomDevices(room.id);
            const occupant = devices.find(
                (device) => device.fingerprint !== data.fingerprint,
            );

            if (occupant) {
                console.log(`join: room ${room.id} is busy (${occupant.name})`);
                socket.emit('join-rejected', { reason: 'room-busy' });
                return;
            }

            // check device is already joined (same fingerprint reconnect)
            const device = await this.playbackService.getRoomDevice(
                room.id,
                data.fingerprint,
            );

            if (!device) {
                // add device
                await this.playbackService.addDevice(
                    room.id,
                    data.fingerprint,
                    data.browser,
                );

                // send message
                if (room.chatId) {
                    await this.telegramNotifier.sendMessage(
                        room.chatId,
                        room.threadId,
                        `${data.browser} joined`,
                    );
                }
            }

            const existing = await this.wss.in(room.id).fetchSockets();
            for (const other of existing) {
                const session = this.getSession(other);
                if (
                    other.id !== socket.id &&
                    session?.fingerprint === data.fingerprint
                ) {
                    other.leave(room.id);
                }
            }
            await socket.join(room.id);

            // remember what this socket owns, for disconnect cleanup
            this.setSession(socket, {
                roomId: room.id,
                fingerprint: data.fingerprint,
            });
            const player: NonNullable<
                ReturnType<typeof this.playerStates.get>
            > = {
                socketId: socket.id,
                snapshot: null,
            };
            this.playerStates.set(room.id, player);
            this.clearTrack(room.id);
            this.invalidateRecentPlays(room.id);
            if (this.playbackClocks.delete(room.id)) this.clockRevision++;

            // emit join with queue only to the joining socket
            const queues = await this.playbackService.getQueues(room.id);
            socket.emit(
                'joined',
                queues.map(
                    ({ id, roomId, url, title, createdAt, updatedAt }) => ({
                        id,
                        roomId,
                        url,
                        title,
                        createdAt,
                        updatedAt,
                    }),
                ),
                {
                    playerState: true,
                    ...(ENV.WEB_ROOMS.enabled ? { playbackClock: true } : {}),
                },
            );
            this.roomChanged(room.id);

            console.log('player joined', data.id);
        });
    }

    @SubscribeMessage('leave')
    async onLeave(
        @ConnectedSocket() socket: Socket,
        @MessageBody() data: { roomId: string; fingerprint: string },
    ) {
        const session = this.getSession(socket);
        if (
            !data ||
            !session ||
            session.roomId !== data.roomId ||
            session.fingerprint !== data.fingerprint
        )
            return;
        return this.withRoomLock(data.roomId, () =>
            this.leaveAdmittedPlayer(socket, data, session),
        );
    }

    private async leaveAdmittedPlayer(
        socket: Socket,
        data: { roomId: string; fingerprint: string },
        session: PlayerSession,
    ) {
        if (
            this.getSession(socket) !== session ||
            !socket.rooms.has(data.roomId)
        )
            return;
        console.log('Leaving', data);

        // get device
        const device = await this.playbackService.getRoomDevice(
            data.roomId,
            data.fingerprint,
        );

        if (!device) {
            console.log('Device not found');
            return;
        }

        if (device.room.chatId) {
            await this.telegramNotifier.sendMessage(
                device.room.chatId,
                device.room.threadId,
                `${device.name} leaved`,
            );
        }

        // remove device
        await this.playbackService.removeDevice(data.roomId, data.fingerprint);

        // The player is gone; close what it was observing as interrupted.
        await this.analyticsService
            .closeRoomSessions(data.roomId, 'interrupted')
            .catch((error) =>
                console.error('closing playback sessions failed', error),
            );

        // actually leave the Socket.IO room so it stops receiving playback events
        void socket.leave(data.roomId);
        this.setSession(socket, null);
        this.clearPlayerState(data.roomId, socket.id);
        this.clearTrack(data.roomId);
        this.roomChanged(data.roomId);
    }

    async handleDisconnect(socket: Socket) {
        const session = this.getSession(socket);
        if (!session) return;

        const { roomId, fingerprint } = session;
        this.setSession(socket, null);
        return this.withRoomLock(roomId, () =>
            this.disconnectPlayer(socket, roomId, fingerprint),
        );
    }

    private async disconnectPlayer(
        socket: Socket,
        roomId: string,
        fingerprint: string,
    ) {
        this.clearPlayerState(roomId, socket.id);

        const room = await this.playbackService.getRoom(roomId);
        if (!room) return;

        // Free the room only if this socket still owns the device and no
        // newer socket for the same fingerprint has taken over.
        const device = await this.playbackService.getRoomDevice(
            roomId,
            fingerprint,
        );
        if (!device) return;

        const active = await this.wss.in(roomId).fetchSockets();
        const stillConnected = active.some(
            (s) =>
                s.id !== socket.id &&
                this.getSession(s)?.fingerprint === fingerprint,
        );
        if (stillConnected) return;

        await this.playbackService.removeDevice(roomId, fingerprint);
        this.clearTrack(roomId);
        // Playback cannot be confirmed while disconnected. A reconnect with the
        // same playback ID reopens an interrupted session.
        await this.analyticsService
            .closeRoomSessions(roomId, 'interrupted')
            .catch((error) =>
                console.error('closing playback sessions failed', error),
            );
        this.roomChanged(roomId);
        console.log(`${device.name} disconnected from ${roomId}`);
    }

    /**
     * Requester of the track a `now-playing` notification is about. Waits for
     * the matching `started` event, which the extension sends just before.
     */
    private async nowPlayingRequester(roomId: string) {
        await this.pendingStarts.get(roomId);
        return this.nowPlayingRequesters.get(roomId);
    }

    @SubscribeMessage('started')
    async onStartedNewSong(
        @MessageBody()
        data: { roomId: string; videoId: string; requestId?: unknown },
        @ConnectedSocket() socket: Socket,
    ) {
        if (
            !data ||
            typeof data.roomId !== 'string' ||
            typeof data.videoId !== 'string'
        )
            return;
        // Registered before the first await so a `now-playing` sent right
        // after this event always finds it.
        const roomId = data.roomId;
        const run = (this.pendingStarts.get(roomId) ?? Promise.resolve())
            .then(() => this.handleStarted(data, socket))
            .catch((error) => console.error('started failed', error));
        this.pendingStarts.set(roomId, run);
        await run;
        if (this.pendingStarts.get(roomId) === run)
            this.pendingStarts.delete(roomId);
    }

    private async handleStarted(
        data: { roomId: string; videoId: string; requestId?: unknown },
        socket: Socket,
    ) {
        const session = this.getSession(socket);
        if (
            session?.roomId !== data.roomId ||
            !socket.rooms?.has(data.roomId) ||
            !(await this.playbackService.getRoomDevice(
                data.roomId,
                session.fingerprint,
            ))
        )
            return;
        console.log('Start new songs', data);

        // get room
        const room = await this.playbackService.getRoom(data.roomId);

        if (!room) {
            console.log('Room not found');
            return;
        }

        if (data.videoId) {
            const previous = this.lastStarted.get(data.roomId);
            this.lastStarted.set(data.roomId, {
                videoId: data.videoId,
                at: new Date(),
            });

            const requestId =
                typeof data.requestId === 'string' &&
                /^[\w-]{1,128}$/.test(data.requestId)
                    ? data.requestId
                    : undefined;
            const request = await this.playbackService.findQueueRequest(
                data.roomId,
                data.videoId,
                requestId,
            );
            if (request) {
                this.nowPlayingRequesters.set(data.roomId, {
                    videoId: data.videoId,
                    requesterDisplayName: request.requesterDisplayName,
                });
            } else {
                this.nowPlayingRequesters.delete(data.roomId);
            }

            await this.playbackService.removeQueue(data.roomId, data.videoId);

            // The queue also had to forget the track this one replaced: after a
            // skip or a Play Next it never played to its end, so nothing else
            // would remove it.
            if (previous && previous.videoId !== data.videoId) {
                await this.playbackService.removeQueueBefore(
                    data.roomId,
                    previous.videoId,
                    previous.at,
                );
            }
        } else {
            this.nowPlayingRequesters.delete(data.roomId);
        }

        // clear votes
        await this.playbackService.removeRoomVotes(data.roomId);
        this.trackEpochs.set(data.roomId, {});
        this.roomChanged(data.roomId);
    }

    /**
     * Analytics reports are accepted only from the device currently admitted
     * to the room. The report never triggers Telegram notifications.
     */
    @SubscribeMessage('playback-report')
    async onPlaybackReport(
        @ConnectedSocket() socket: Socket,
        @MessageBody() data: unknown,
    ) {
        const report = validatePlaybackReport(data);
        if (!report) return;
        const session = this.getSession(socket);
        if (!session || session.roomId !== report.roomId) return;
        await this.withRoomLock(report.roomId, () =>
            this.persistPlaybackReport(socket, session, report),
        );
    }

    private async persistPlaybackReport(
        socket: Socket,
        session: PlayerSession,
        report: NonNullable<ReturnType<typeof validatePlaybackReport>>,
    ) {
        if (this.getSession(socket) !== session) return;
        if (!socket.rooms?.has(report.roomId)) return;

        const device = await this.playbackService.getRoomDevice(
            report.roomId,
            session.fingerprint,
        );
        if (
            !device ||
            this.getSession(socket) !== session ||
            !socket.rooms.has(report.roomId)
        )
            return;

        let historyChanged: boolean | null;
        try {
            historyChanged = await this.analyticsService.recordPlayback(report);
        } catch (error) {
            console.error('playback-report failed', error);
            return;
        }
        if (historyChanged === null) return;

        if (this.webChanges.size) {
            const current = this.webTracks.get(report.roomId);
            const latest = this.latestObservation.get(report.roomId);
            const same = latest?.id === report.playbackId;
            const newest =
                !latest ||
                report.startedAt > latest.startedAt ||
                (report.startedAt === latest.startedAt &&
                    (same || report.event === 'start'));
            if (newest && report.event !== 'end' && (!same || !latest.ended)) {
                this.latestObservation.set(report.roomId, {
                    id: report.playbackId,
                    startedAt: report.startedAt,
                    ended: false,
                });
                this.webTracks.set(report.roomId, {
                    playbackId: report.playbackId,
                    videoId: report.videoId,
                    title: report.title || (same ? (current?.title ?? '') : ''),
                    artist:
                        report.artist || (same ? (current?.artist ?? '') : ''),
                });
            } else if (newest && report.event === 'end') {
                // Interrupted pagehide may be followed by a same-instance resume.
                this.latestObservation.set(report.roomId, {
                    id: report.playbackId,
                    startedAt: report.startedAt,
                    ended:
                        (same && latest.ended) ||
                        report.endReason !== 'interrupted',
                });
                this.webTracks.delete(report.roomId);
            }
            const next = this.webTracks.get(report.roomId);
            const activeChanged = current?.playbackId !== next?.playbackId;
            if (historyChanged || activeChanged)
                this.invalidateRecentPlays(report.roomId);
            if (
                historyChanged ||
                activeChanged ||
                current?.title !== next?.title ||
                current?.artist !== next?.artist
            )
                this.roomChanged(report.roomId);
        }
    }

    @SubscribeMessage('player-state')
    async onPlayerState(
        @ConnectedSocket() socket: Socket,
        @MessageBody() data: unknown,
    ) {
        const next = validatePlayerState(data);
        if (
            !next ||
            !socket.connected ||
            this.getSession(socket)?.roomId !== next.roomId ||
            !socket.rooms.has(next.roomId)
        ) {
            return;
        }
        const current = this.playerStates.get(next.roomId);
        if (!current || current.socketId !== socket.id) return;

        const previous = current.snapshot;
        current.snapshot = next;
        const historyContextChanged =
            !previous ||
            previous.videoId !== next.videoId ||
            (previous.state === 'standby') !== (next.state === 'standby');
        if (historyContextChanged) {
            this.invalidateRecentPlays(next.roomId);
        }
        if (
            historyContextChanged ||
            previous.state !== next.state ||
            previous.volume !== next.volume ||
            previous.muted !== next.muted ||
            previous.mix !== next.mix ||
            previous.adPlaying !== next.adPlaying
        ) {
            this.roomChanged(next.roomId);
        }
        if (!previous) return;

        const messages: PlaybackNotification[] = [];
        if (
            next.videoId &&
            previous.videoId === next.videoId &&
            previous.state !== 'standby' &&
            next.state !== 'standby' &&
            previous.state !== next.state
        ) {
            messages.push({
                type: next.state === 'paused' ? 'paused' : 'resumed',
                song: next.song || previous.song || next.videoId,
                artist: next.artist || previous.artist,
            });
        }
        if (
            previous.volume !== null &&
            next.volume !== null &&
            previous.volume !== next.volume
        ) {
            messages.push({
                type: 'volume-changed',
                direction:
                    next.volume > previous.volume ? 'increased' : 'decreased',
                volume: next.volume,
            });
        }
        if (
            previous.muted !== null &&
            next.muted !== null &&
            previous.muted !== next.muted
        ) {
            messages.push({ type: 'mute-changed', muted: next.muted });
        }
        if (!messages.length) return;

        const room = await this.playbackService.getRoom(next.roomId);
        if (!room?.chatId || this.playerStates.get(next.roomId) !== current)
            return;
        for (const message of messages) {
            await this.telegramNotifier.sendPlaybackNotification(
                room.chatId,
                room.threadId,
                message,
            );
        }
    }

    @SubscribeMessage('playback-notification')
    async onPlaybackNotification(
        @ConnectedSocket() socket: Socket,
        @MessageBody() data: PlaybackNotificationPayload,
    ) {
        // get room
        const room = await this.playbackService.getRoom(data.roomId);

        if (!room) {
            console.log('Room not found');
            return;
        }

        // A track the player refused must leave the room queue, otherwise every
        // later /play retries the same unavailable song. Only the admitted
        // device may report this, so a random socket cannot drop tracks.
        if (data.type === 'queue-unavailable') {
            const session = this.getSession(socket);
            if (!session || session.roomId !== data.roomId) return;
            if (!socket.rooms?.has(data.roomId)) return;
            if (data.requestId !== undefined) {
                if (
                    typeof data.requestId !== 'string' ||
                    !/^[\w-]{1,128}$/.test(data.requestId) ||
                    typeof data.videoId !== 'string' ||
                    !/^[\w-]{11}$/.test(data.videoId)
                )
                    return;
                if (
                    !(await this.playbackService.removeQueueRequest(
                        data.roomId,
                        data.videoId,
                        data.requestId,
                    ))
                )
                    return;
                this.roomChanged(data.roomId);
                try {
                    const request =
                        await this.analyticsService.findRequestOwner(
                            data.roomId,
                            data.videoId,
                            data.requestId,
                        );
                    if (request?.requesterId) {
                        for (const listener of this.queueRefusals)
                            listener(
                                data.roomId,
                                request.requesterId,
                                request.title,
                            );
                    }
                } catch (error) {
                    console.error(
                        'Could not identify refused queue requester',
                        error,
                    );
                }
            } else {
                await this.playbackService.removeQueue(
                    data.roomId,
                    data.videoId,
                );
                this.roomChanged(data.roomId);
            }
        }

        // Rooms without a Telegram chat (web-only rooms) have nowhere to send
        // the message; the notification still has no other side effect.
        if (!room.chatId) return;

        let notification: PlaybackNotification = data;
        if (data.type === 'now-playing') {
            // Never trust a label sent by the client; derive it from the room.
            const rest = {
                type: data.type,
                song: data.song,
                artist: data.artist,
            };
            notification = rest;
            const requester = await this.nowPlayingRequester(data.roomId);
            if (requester) {
                const feature = await this.playbackService.getRoomFeature(
                    data.roomId,
                );
                const label = requesterLabel(
                    feature?.requesterDisplay,
                    requester.requesterDisplayName,
                );
                if (label) notification = { ...rest, requesterLabel: label };
            }
        }

        await this.telegramNotifier.sendPlaybackNotification(
            room.chatId,
            room.threadId,
            notification,
        );
    }
}
