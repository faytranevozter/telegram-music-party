import { WebRoomService } from './web-room.service';
import type { RequestSongInput } from '../core/queue-request.service';

const asGuest = {
    source: 'web' as const,
    userRef: 'web:guest',
    displayName: 'Guest',
    isAdmin: async () => false,
};
const videoId = 'dQw4w9WgXcQ';
const startedAt = new Date();
const row = {
    id: 'play-1',
    videoId,
    startedAt,
    title: 'Song',
    artist: 'Artist',
    durationMs: 123_000,
    requestId: 'old',
};

function build() {
    const room = {
        id: 'room',
        Feature: {
            allowVideoSearch: false,
            guestRequestLimit: 2,
            guestRequestPeriodMinutes: 10,
            searchLocation: 'JP',
        },
    };
    const listQualifiedRecentPlays = jest.fn().mockResolvedValue([row]);
    const recentPlaybackContext = jest
        .fn()
        .mockReturnValue({
            activeId: null,
            currentVideoId: null,
            activeUnknown: false,
        });
    const playerOnline = jest.fn().mockResolvedValue(false);
    const searchSongs = jest
        .fn()
        .mockResolvedValue([
            {
                videoId,
                title: 'Exact song',
                artistName: 'Artist',
                channelName: null,
            },
        ]);
    const request = jest.fn(async (input: RequestSongInput) => {
        await input.refreshPolicy?.();
        return { status: 'added' };
    });
    const service = new WebRoomService(
        null!,
        { searchSongs } as never,
        { getRoomWithFeatures: async () => room } as never,
        {
            playerOnline,
            recentPlaybackContext,
            currentPlayerState: () => null,
        } as never,
        { request } as never,
        null!,
        { listQualifiedRecentPlays } as never,
    );
    return {
        service,
        room,
        searchSongs,
        request,
        listQualifiedRecentPlays,
        recentPlaybackContext,
        playerOnline,
    };
}

it('projects only guest-safe metadata and keeps distinct plays of the same track', async () => {
    const { service, listQualifiedRecentPlays } = build();
    listQualifiedRecentPlays.mockResolvedValue([row, { ...row, id: 'older' }]);
    const result = await service.recentlyPlayed('room');
    const track = { videoId, startedAt, title: 'Song', artist: 'Artist' };
    expect(result.items).toEqual([
        { ...track, playbackId: 'play-1' },
        { ...track, playbackId: 'older' },
    ]);
});

it('queues a fresh tail request for the guest using the exact catalog ID and current quota', async () => {
    const { service, request, searchSongs } = build();
    const reauthorize = jest.fn();
    await expect(
        service.requestRecentPlay('room', asGuest, row.id, reauthorize),
    ).resolves.toEqual({ status: 'added' });
    expect(searchSongs).toHaveBeenCalledWith('Song Artist', 'song', 'JP');
    const [input] = request.mock.calls[0];
    expect(input).toMatchObject({ videoId, actor: asGuest, position: 'end' });
    expect(await input.refreshPolicy?.()).toMatchObject({
        webGuestQuota: { limit: 2, periodMinutes: 10 },
    });
    expect(reauthorize).toHaveBeenCalled();
});

it('rejects stale plays and never substitutes a different search result', async () => {
    const { service, request, searchSongs, listQualifiedRecentPlays } = build();
    const enqueue = () =>
        service.requestRecentPlay(
            'room',
            asGuest,
            row.id,
            async () => undefined,
        );
    searchSongs.mockResolvedValueOnce([{ videoId: 'other-video' }]);
    await expect(enqueue()).rejects.toMatchObject({
        response: { status: 'video-disabled' },
    });
    listQualifiedRecentPlays.mockResolvedValueOnce([]);
    await expect(enqueue()).rejects.toMatchObject({
        response: { status: 'recent-play-not-found' },
    });
    expect(request).not.toHaveBeenCalled();
});

it('blocks an earlier instance of the currently playing video', async () => {
    const { service, request, playerOnline, recentPlaybackContext } = build();
    playerOnline.mockResolvedValue(true);
    recentPlaybackContext.mockReturnValue({
        activeId: 'other',
        currentVideoId: videoId,
        activeUnknown: false,
    });
    await expect(
        service.requestRecentPlay(
            'room',
            asGuest,
            row.id,
            async () => undefined,
        ),
    ).rejects.toMatchObject({
        response: { status: 'track-currently-playing' },
    });
    expect(request).not.toHaveBeenCalled();
});
