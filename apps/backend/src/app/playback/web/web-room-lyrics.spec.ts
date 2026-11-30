import { parseLrc, parseTtml, WebRoomLyrics } from './web-room-lyrics';

const track = {
    title: 'Example',
    artist: 'Artist',
    album: 'Album',
    duration: 180,
};

afterEach(() => jest.restoreAllMocks());

it('extracts timed TTML lines and preserves lyric text as text', () => {
    const ttml =
        '<tt xmlns="http://www.w3.org/ns/ttml"><head><metadata>Ignore</metadata></head>' +
        '<body><div><p begin="00:00:03.050" end="5s"><span>One &amp; </span><span>&lt;two&gt;</span></p></div></body></tt>';
    expect(parseTtml(ttml)).toEqual([
        { startMs: 3050, endMs: 5000, text: 'One & <two>' },
    ]);
    expect(() =>
        parseTtml('<!DOCTYPE tt SYSTEM "https://example.com/external"><tt/>'),
    ).toThrow();
});

it('preserves LRC silence markers as the previous line’s end time', () => {
    expect(parseLrc('[00:02.10]One\n[00:04.20]\n[00:06.00]Two')).toEqual([
        { startMs: 2100, endMs: 4200, text: 'One' },
        { startMs: 4200, endMs: 6000, text: '' },
        { startMs: 6000, text: 'Two' },
    ]);
});

it('coalesces requests and falls back from a key-required cache miss', async () => {
    const fetcher = jest
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(new Response(null, { status: 401 }))
        .mockResolvedValueOnce(Response.json({ lyrics: '[00:02.10]One' }));
    const provider = new WebRoomLyrics();
    const pending = provider.lookup(track);
    expect(provider.lookup(track)).toBe(pending);
    await expect(pending).resolves.toMatchObject({
        status: 'ok',
        source: 'Better Lyrics · Kugou',
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
});

it('rejects a different version and does not cache transient failures as a miss', async () => {
    const fetcher = jest
        .spyOn(globalThis, 'fetch')
        .mockRejectedValueOnce(new DOMException('Timed out', 'TimeoutError'))
        .mockResolvedValueOnce(new Response(null, { status: 404 }))
        .mockResolvedValueOnce(
            Response.json({ duration: 210, syncedLyrics: '[00:02.10]Wrong' }),
        )
        .mockResolvedValueOnce(new Response(null, { status: 404 }))
        .mockResolvedValueOnce(new Response(null, { status: 404 }))
        .mockResolvedValueOnce(
            Response.json({ duration: 180, syncedLyrics: '[00:02.10]Correct' }),
        );
    const provider = new WebRoomLyrics();
    await expect(provider.lookup(track)).resolves.toEqual({
        status: 'unavailable',
    });
    await expect(provider.lookup(track)).resolves.toMatchObject({
        status: 'ok',
        source: 'LRCLIB',
    });
    expect(fetcher).toHaveBeenCalledTimes(6);
});
