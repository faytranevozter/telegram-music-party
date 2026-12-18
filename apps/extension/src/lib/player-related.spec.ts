import { describe, expect, it, vi } from 'vitest';
import { parseRelatedSongs, readPlayerRelated } from './player-related';

const audio = 'MUSIC_VIDEO_TYPE_ATV';
const video = 'MUSIC_VIDEO_TYPE_OMV';
const song = (videoId: string, title: string, type = audio, greyedOut = false) => ({
    musicResponsiveListItemRenderer: {
        playlistItemData: { videoId },
        ...(greyedOut ? { musicItemRendererDisplayPolicy: 'MUSIC_ITEM_RENDERER_DISPLAY_POLICY_GREY_OUT' } : {}),
        flexColumns: [
            { musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: title, navigationEndpoint: { watchEndpoint: {
                videoId, watchEndpointMusicSupportedConfigs: { watchEndpointMusicConfig: { musicVideoType: type } },
            } } }] } } },
            { musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: 'Artist' }] } } },
        ],
    },
});

// Reduced from a live Related browse row: title, artist and a third metadata column.
const liveRow = song('aaaaaaaaaaa', 'First');
liveRow.musicResponsiveListItemRenderer.flexColumns.push({
    musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: 'Example' }] } },
});
const data = { contents: { sectionListRenderer: { contents: [
    { musicCarouselShelfRenderer: { contents: [liveRow] } },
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
        const second = song('bbbbbbbbbbb', 'Second', video);
        const data = { contents: { sectionListRenderer: { contents: [
            { musicCarouselShelfRenderer: { contents: [first, song('ccccccccccc', 'Source'), first, song('eeeeeeeeeee', 'Unavailable', audio, true)] } },
            { musicCarouselShelfRenderer: { contents: [{ musicTwoRowItemRenderer: {} }, song('ddddddddddd', 'Video', 'MUSIC_VIDEO_TYPE_UGC'), second] } },
        ] } } };
        expect(parseRelatedSongs(data, 'ccccccccccc')).toEqual([
            { videoId: 'aaaaaaaaaaa', title: 'First', artist: 'Artist', musicVideoType: audio },
            { videoId: 'bbbbbbbbbbb', title: 'Second', artist: 'Artist', musicVideoType: video },
        ]);
    });

    it('distinguishes a readable empty list from an unrecognized response', () => {
        expect(parseRelatedSongs({ contents: { sectionListRenderer: { contents: [] } } }, '')).toEqual([]);
        expect(parseRelatedSongs({}, '')).toBeNull();
    });

    it('prefers the host’s loaded Related list without making a browse request', async () => {
        const browse = vi.fn();
        expect(await readPlayerRelated('bbbbbbbbbbb', () => playerState('bbbbbbbbbbb', true), browse)).toEqual({
            status: 'ok', tracks: [{ videoId: 'aaaaaaaaaaa', title: 'First', artist: 'Artist', musicVideoType: audio }],
        });
        expect(browse).not.toHaveBeenCalled();
    });

    const freshIds = ['bbbbbbbbbbb', 'ccccccccccc', 'ddddddddddd', 'eeeeeeeeeee', 'fffffffffff', 'ggggggggggg'];
    const fresh = { contents: { sectionListRenderer: { contents: [
        { musicCarouselShelfRenderer: { contents: freshIds.map((id) => song(id, id)) } },
    ] } } };

    it('reads the unloaded descriptor and caps the results in their original order', async () => {
        const browse = vi.fn().mockResolvedValue(fresh);
        const result = await readPlayerRelated('hhhhhhhhhhh', () => playerState('hhhhhhhhhhh'), browse);
        expect(browse).toHaveBeenCalledWith(expect.objectContaining({ browseId: 'MPTRexample' }));
        expect(result.status === 'ok' && result.tracks.map(({ videoId }) => videoId)).toEqual(freshIds.slice(0, 5));
    });

    it('uses the loaded list if the host opens Related during the browse', async () => {
        const source = 'hhhhhhhhhhh';
        let state = playerState(source);
        const browse = async () => {
            state = playerState(source, true);
            return fresh;
        };
        await expect(readPlayerRelated(source, () => state, browse)).resolves.toEqual({
            status: 'ok', tracks: [{ videoId: 'aaaaaaaaaaa', title: 'First', artist: 'Artist', musicVideoType: audio }],
        });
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
