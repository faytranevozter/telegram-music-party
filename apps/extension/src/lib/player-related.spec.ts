import { describe, expect, it, vi } from 'vitest';
import { parseRelatedSongs, readPlayerRelated } from './player-related';

const song = (videoId: string, title: string, type = 'MUSIC_VIDEO_TYPE_ATV') => ({
    musicResponsiveListItemRenderer: {
        playlistItemData: { videoId },
        flexColumns: [
            { musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: title, navigationEndpoint: { watchEndpoint: {
                videoId, watchEndpointMusicSupportedConfigs: { watchEndpointMusicConfig: { musicVideoType: type } },
            } } }] } } },
            { musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: 'Artist' }] } } },
        ],
    },
});

const data = { contents: { sectionListRenderer: { contents: [
    { musicCarouselShelfRenderer: { contents: [song('aaaaaaaaaaa', 'First')] } },
] } } };

function playerState(videoId: string, loaded = false) {
    return {
        player: { playerResponse: { videoDetails: { videoId } } },
        playerPage: {
            playerPageWatchNextResponse: { currentVideoEndpoint: { watchEndpoint: { videoId } } },
            playerPageTabs: [{ tabRenderer: { endpoint: { browseEndpoint: {
                browseId: 'MPTRexample',
                browseEndpointContextSupportedConfigs: { browseEndpointContextMusicConfig: { pageType: 'MUSIC_PAGE_TYPE_TRACK_RELATED' } },
            } } } }],
            playerPageTabsContent: loaded ? { MPTRexample: data } : {},
        },
    };
}

describe('Related tab response', () => {
    it('keeps playable songs in display order and skips unrelated rows, duplicates and the source', () => {
        const first = song('aaaaaaaaaaa', 'First');
        const second = song('bbbbbbbbbbb', 'Second');
        const data = { contents: { sectionListRenderer: { contents: [
            { musicCarouselShelfRenderer: { contents: [first, song('ccccccccccc', 'Source'), first] } },
            { musicCarouselShelfRenderer: { contents: [{ musicTwoRowItemRenderer: {} }, song('ddddddddddd', 'Video', 'MUSIC_VIDEO_TYPE_UGC'), second] } },
        ] } } };
        expect(parseRelatedSongs(data, 'ccccccccccc')).toEqual([
            { videoId: 'aaaaaaaaaaa', title: 'First', artist: 'Artist' },
            { videoId: 'bbbbbbbbbbb', title: 'Second', artist: 'Artist' },
        ]);
    });

    it('distinguishes a readable empty list from an unrecognized response', () => {
        expect(parseRelatedSongs({ contents: { sectionListRenderer: { contents: [] } } }, '')).toEqual([]);
        expect(parseRelatedSongs({}, '')).toBeNull();
    });

    it('prefers the host’s loaded Related list without making a browse request', async () => {
        const browse = vi.fn();
        expect(await readPlayerRelated('bbbbbbbbbbb', () => playerState('bbbbbbbbbbb', true), browse)).toEqual({
            status: 'ok', tracks: [{ videoId: 'aaaaaaaaaaa', title: 'First', artist: 'Artist' }],
        });
        expect(browse).not.toHaveBeenCalled();
    });

    it('discards the response if the host switches to a different song during the read', async () => {
        let state = playerState('bbbbbbbbbbb');
        const browse = vi.fn(async () => {
            state = playerState('ccccccccccc');
            return data;
        });
        expect(await readPlayerRelated('bbbbbbbbbbb', () => state, browse)).toEqual({ status: 'unavailable' });
        expect(browse).toHaveBeenCalledWith(expect.objectContaining({ browseId: 'MPTRexample' }));
    });
});
