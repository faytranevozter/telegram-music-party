type Row = Record<string, unknown>;
const row = (value: unknown): Row => value && typeof value === "object" ? value as Row : {};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];

type RelatedSong = { videoId: string; title: string; artist: string; musicVideoType: "MUSIC_VIDEO_TYPE_ATV" | "MUSIC_VIDEO_TYPE_OMV" };
type RelatedResult = { status: "ok"; tracks: RelatedSong[] } | { status: "unavailable" };

export function parseRelatedSongs(value: unknown, sourceVideoId: string): RelatedSong[] | null {
    const sections = row(row(row(value).contents).sectionListRenderer).contents;
    if (!Array.isArray(sections)) return null;

    const songs: RelatedSong[] = [];
    const seen = new Set([sourceVideoId]);
    for (const section of sections) {
        for (const item of list(row(row(section).musicCarouselShelfRenderer).contents)) {
            const renderer = row(row(item).musicResponsiveListItemRenderer);
            if (renderer.musicItemRendererDisplayPolicy === "MUSIC_ITEM_RENDERER_DISPLAY_POLICY_GREY_OUT") continue;
            const [title, artist] = list(renderer.flexColumns).map((column) =>
                list(row(row(row(column).musicResponsiveListItemFlexColumnRenderer).text).runs).map(row),
            );
            const watch = row(row(title?.[0]?.navigationEndpoint).watchEndpoint);
            const { musicVideoType } = row(row(watch.watchEndpointMusicSupportedConfigs).watchEndpointMusicConfig);
            const id = watch.videoId;
            // Song and music-video entries only; omit ordinary videos and non-track shelves.
            if (musicVideoType !== "MUSIC_VIDEO_TYPE_ATV" && musicVideoType !== "MUSIC_VIDEO_TYPE_OMV") continue;
            if (typeof id !== "string" || !/^[\w-]{11}$/.test(id) || seen.has(id)) continue;
            const name = title.map((run) => run.text).join("").trim();
            if (!name) continue;
            seen.add(id);
            songs.push({ videoId: id, title: name, artist: artist?.map((run) => run.text).join("").trim() ?? "", musicVideoType });
            if (songs.length === 5) return songs;
        }
    }
    return songs;
}

export async function readPlayerRelated(
    videoId: string,
    getState: () => unknown,
    browse: (endpoint: Row) => Promise<unknown>,
): Promise<RelatedResult> {
    const unavailable = { status: "unavailable" } as const;
    function currentRelated() {
        const state = row(getState());
        const page = row(state.playerPage);
        const watch = row(row(row(page.playerPageWatchNextResponse).currentVideoEndpoint).watchEndpoint);
        const player = row(row(row(state.player).playerResponse).videoDetails);
        if (watch.videoId !== videoId || player.videoId !== videoId) return;

        for (const tab of list(page.playerPageTabs)) {
            const renderer = row(row(tab).tabRenderer);
            const endpoint = row(row(renderer.endpoint).browseEndpoint);
            const { pageType } = row(row(endpoint.browseEndpointContextSupportedConfigs).browseEndpointContextMusicConfig);
            const { browseId } = endpoint;
            if (pageType === "MUSIC_PAGE_TYPE_TRACK_RELATED" && typeof browseId === "string" && browseId.startsWith("MPTR")) {
                return { browseId, endpoint, content: row(page.playerPageTabsContent)[browseId] ?? renderer.content };
            }
        }
    }

    try {
        const source = currentRelated();
        if (!source) return unavailable;
        const loaded = parseRelatedSongs(source.content, videoId);
        if (loaded) return { status: "ok", tracks: loaded };

        // Read the tab's own data through the player client without selecting it.
        const data = await browse(source.endpoint);
        const current = currentRelated();
        if (current?.browseId !== source.browseId) return unavailable;
        const tracks = parseRelatedSongs(current.content, videoId) ?? parseRelatedSongs(data, videoId);
        return tracks ? { status: "ok", tracks } : unavailable;
    } catch {
        return unavailable;
    }
}
