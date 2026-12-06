import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';

// Run after db:generate, db:deploy and build, against a disposable database.
const require = createRequire(import.meta.url);
require('tsconfig-paths').register({
    baseUrl: new URL('../dist/', import.meta.url).pathname,
    paths: { 'src/*': ['*'] },
});
const { PrismaService } = require('../dist/platform/prisma.service');
const { PlaybackService } = require('../dist/app/playback/playback.service');
const { AnalyticsService } = require('../dist/app/analytics/analytics.service');
const prisma = new PrismaService();
const playback = new PlaybackService(prisma);
const analytics = new AnalyticsService(prisma);
const roomId = randomUUID();
const topicRoomId = randomUUID();
const chatlessRooms = [randomUUID(), randomUUID()];
try {
    prisma.onModuleInit();
    await playback.addRoom(roomId, roomId, null, 'Integration test');
    await playback.addRoom(topicRoomId, roomId, 42, 'Topic');
    for (const id of chatlessRooms) {
        await playback.addRoom(id, null, null, 'Web room');
        const room = await prisma.room.findUnique({
            where: { id }, include: { Feature: true },
        });
        assert.equal(room.chatId, null);
        assert.equal(room.shareCode, null);
        assert.equal(room.ownerUserRef, null);
        assert.equal(room.Feature.minimumVotes, 5);
    }
    await prisma.room.update({ where: { id: chatlessRooms[0] }, data: { shareCode: roomId } });
    await assert.rejects(
        prisma.room.update({ where: { id: chatlessRooms[1] }, data: { shareCode: roomId } }),
        { code: 'P2002' },
    );
    assert.equal((await playback.getRoomByChatId(roomId)).id, roomId);
    assert.equal((await playback.getRoomByChatId(roomId, 42)).id, topicRoomId);
    await assert.rejects(
        playback.addRoom(randomUUID(), roomId, 42, 'Duplicate'),
        { code: 'P2002' },
    );
    assert.equal(
        (await playback.getRoomByChatId(roomId)).Feature.minimumVotes,
        5,
    );
    await playback.setFeature(roomId, 'minimumVotes', 2);
    assert.equal(
        (await playback.getRoomByChatId(roomId)).Feature.minimumVotes,
        2,
    );
    await playback.addToQueue(roomId, 'first', 'First');
    await playback.addPlayNext(roomId, 'next', 'Next');
    assert.equal((await playback.getQueue(roomId)).url, 'next');
    await playback.addDevice(roomId, 'old', 'Old');
    await playback.addDevice(roomId, 'new', 'New');
    await playback.removeOtherDevices(roomId, 'new');
    assert.equal((await playback.getRoomDevices(roomId)).length, 1);
    await Promise.all(
        Array.from({ length: 8 }, (_, i) =>
            playback.addVote(roomId, `telegram:${i + 1}`),
        ),
    );
    assert.equal(await playback.countVotes(roomId), 8);
    const requestId = await analytics.recordRequest({
        roomId,
        videoId: 'first',
        title: 'First',
        artist: 'Artist',
        requesterId: 'telegram:123',
        source: 'queue',
    });
    const report = {
        roomId,
        playbackId: randomUUID(),
        videoId: 'first',
        requestId,
        title: 'First',
        artist: 'Artist',
        source: 'requested',
        event: 'end',
        startedAt: new Date().toISOString(),
        endedAt: new Date().toISOString(),
        durationMs: 60_000,
        listenedMs: 60_000,
        endReason: 'completed',
    };
    await analytics.recordPlayback(report);
    await analytics.recordPlayback(report);
    assert.equal(await prisma.playbackSession.count({ where: { roomId } }), 1);
    assert.equal(
        (await analytics.getTopPlayedSongs(roomId, 'today'))[0].count,
        1,
    );
    assert.equal(
        (await analytics.getTopRequestedSongs(roomId, 'all'))[0].count,
        1,
    );
    assert.equal(
        (await analytics.getTopArtists(roomId, 'all'))[0].listenedMs,
        60_000,
    );
    const overview = await analytics.getRoomOverview(roomId, 'all');
    assert.equal(overview.completed, 1);
    assert.equal(overview.listenedMs, 60_000);

    const asOf = new Date();
    const recentAt = new Date(asOf.getTime() - 60_000);
    const videoId = 'dQw4w9WgXcQ';
    const insertPlay = (id, fields = {}) => prisma.playbackSession.create({ data: {
        id, roomId, videoId, startedAt: recentAt, qualified: true, status: 'closed', ...fields,
    } });
    const repeatIds = Array.from({ length: 12 }, () => randomUUID()).sort().reverse();
    for (const id of repeatIds) await insertPlay(id);
    const activeId = randomUUID();
    await insertPlay(activeId, { startedAt: asOf, status: 'open' });
    await insertPlay(randomUUID(), { startedAt: asOf, qualified: false });
    await insertPlay(randomUUID(), { startedAt: asOf, roomId: topicRoomId });
    await insertPlay(randomUUID(), { startedAt: new Date(asOf.getTime() - 86_400_000) });
    for (let i = 0; i < 21; i++) await insertPlay(randomUUID(), { startedAt: asOf, videoId: 'invalid' });
    const recent = await analytics.listQualifiedRecentPlays(roomId, activeId, false, asOf);
    assert.deepEqual(recent.map(({ id }) => id), repeatIds.slice(0, 10));
    assert.ok(recent.every((item) => item.videoId === videoId));
    const unknown = await analytics.listQualifiedRecentPlays(roomId, null, true, asOf);
    assert.deepEqual(unknown.map(({ id }) => id), repeatIds.slice(0, 10));

    await prisma.$disconnect();
    await prisma.$connect();
    assert.equal((await playback.getRoom(roomId)).name, 'Integration test');
    await prisma.songRequest.delete({ where: { id: requestId } });
    assert.equal(
        (
            await prisma.playbackSession.findUnique({
                where: { id: report.playbackId },
            })
        ).requestId,
        null,
    );
    const oldRequest = await prisma.songRequest.create({
        data: {
            roomId,
            videoId: 'old',
            title: 'Old',
            artist: '',
            requestedAt: new Date(Date.now() - 400 * 86_400_000),
        },
    });
    await analytics.purgeExpiredAnalytics(365);
    assert.equal(
        await prisma.songRequest.findUnique({ where: { id: oldRequest.id } }),
        null,
    );
    await playback.removeRoom(roomId);
    for (const model of [
        'device',
        'queue',
        'vote',
        'feature',
        'songRequest',
        'playbackSession',
    ]) {
        assert.equal(
            await prisma[model].count({ where: { roomId } }),
            0,
            `${model} cascades`,
        );
    }
    console.log(
        `Database integration checks passed (${process.env.DATABASE_PROVIDER || 'postgresql'})`,
    );
} finally {
    await prisma.room.deleteMany({
        where: { id: { in: [roomId, topicRoomId, ...chatlessRooms] } },
    });
    await prisma.$disconnect();
}
