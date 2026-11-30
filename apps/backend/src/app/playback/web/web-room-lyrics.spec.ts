import {
    parseLrc,
    parseQrc,
    parseTtml,
    WebRoomLyrics,
} from './web-room-lyrics';

const track = {
    title: 'Example',
    artist: 'Artist',
    album: 'Album',
    duration: 180,
};

afterEach(() => jest.restoreAllMocks());

it('preserves TTML line breaks and separates independently timed backing vocals', () => {
    const [line] =
        parseTtml(`<tt xmlns="http://www.w3.org/ns/ttml" xmlns:m="http://www.w3.org/ns/ttml#metadata">
        <body><p begin="1s" end="5s"><span begin="1s" end="2s">Lead</span><br/>continues<span m:role="x-bg"><span begin="3s" end="4s">(Backing)</span></span></p></body>
    </tt>`);
    expect(line.text).toBe('Lead\ncontinues');
    expect(line.background).toEqual([
        {
            startMs: 1000,
            endMs: 5000,
            text: '(Backing)',
            segments: [{ startMs: 3000, endMs: 4000, text: '(Backing)' }],
        },
    ]);
});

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
        .mockResolvedValueOnce(new Response(null, { status: 404 }))
        .mockResolvedValueOnce(new Response(null, { status: 404 }))
        .mockResolvedValueOnce(Response.json({ lyrics: '[00:02.10]One' }));
    const provider = new WebRoomLyrics();
    const pending = provider.lookup(track);
    expect(provider.lookup(track)).toBe(pending);
    await expect(pending).resolves.toMatchObject({
        status: 'ok',
        source: 'Better Lyrics Legato',
    });
    expect(fetcher).toHaveBeenCalledTimes(4);
});

it('prefers TTML syllables and preserves whitespace between words', async () => {
    const ttml =
        '<tt xmlns="http://www.w3.org/ns/ttml"><body><p begin="6.677" end="8.240"><span begin="6.677" end="7.066">아</span><span begin="7.066" end="7.439">파트</span> <span begin="7.439" end="8.240">아파트</span></p></body></tt>';
    const fetcher = jest
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(Response.json({ ttml }));
    await expect(new WebRoomLyrics().lookup(track)).resolves.toMatchObject({
        timing: 'syllable',
        lines: [
            {
                text: '아파트 아파트',
                segments: [
                    { text: '아', startMs: 6677, endMs: 7066 },
                    { text: '파트', startMs: 7066, endMs: 7439 },
                    { text: ' ' },
                    { text: '아파트', startMs: 7439, endMs: 8240 },
                ],
            },
        ],
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
});

it('prefers QQ word timing to an available line-only TTML result', async () => {
    const lineOnly =
        '<tt xmlns="http://www.w3.org/ns/ttml"><body><p begin="2s" end="4s">One line</p></body></tt>';
    const lyrics =
        '<QrcInfos><Lyric_1 LyricContent="[2000,2000]One(2000,500) &amp; two(2500,1500)"/></QrcInfos>';
    expect(parseQrc(lyrics)[0].text).toBe('One & two');
    jest.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(Response.json({ ttml: lineOnly }))
        .mockResolvedValueOnce(Response.json({ lyrics }));
    await expect(new WebRoomLyrics().lookup(track)).resolves.toMatchObject({
        source: 'Better Lyrics Portato',
        timing: 'word',
        lines: [{ text: 'One & two' }],
    });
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
    expect(fetcher).toHaveBeenCalledTimes(7);
});

it('tries Better Lyrics line timing before YouTube captions, as upstream does', async () => {
    const ttml =
        '<tt xmlns="http://www.w3.org/ns/ttml"><body><p begin="2s" end="4s">One line</p></body></tt>';
    const fetcher = jest
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(Response.json({ ttml }))
        .mockResolvedValueOnce(new Response(null, { status: 404 }))
        .mockResolvedValueOnce(new Response(null, { status: 404 }));
    const youtube = {
        getCaptions: jest
            .fn()
            .mockResolvedValue([
                { startMs: 1000, endMs: 2000, text: 'Caption' },
            ]),
        getPlainLyrics: jest.fn(),
    };
    await expect(
        new WebRoomLyrics(youtube).lookup({ ...track, videoId: 'abcdefghijk' }),
    ).resolves.toMatchObject({ source: 'Better Lyrics', timing: 'line' });
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(youtube.getCaptions).not.toHaveBeenCalled();
    expect(youtube.getPlainLyrics).not.toHaveBeenCalled();
});

it('tries unsynced YouTube lyrics before unsynced LRCLIB', async () => {
    jest.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(new Response(null, { status: 404 }))
        .mockResolvedValueOnce(new Response(null, { status: 404 }))
        .mockResolvedValueOnce(new Response(null, { status: 404 }))
        .mockResolvedValueOnce(
            Response.json({
                duration: 180,
                syncedLyrics: null,
                plainLyrics: 'LRCLIB text',
            }),
        )
        .mockResolvedValueOnce(new Response(null, { status: 404 }));
    const youtube = {
        getCaptions: jest.fn().mockResolvedValue([]),
        getPlainLyrics: jest.fn().mockResolvedValue('YouTube text'),
    };
    await expect(
        new WebRoomLyrics(youtube).lookup({ ...track, videoId: 'abcdefghijk' }),
    ).resolves.toMatchObject({
        source: 'YouTube',
        timing: 'unsynced',
        lines: [{ text: 'YouTube text' }],
    });
});

it('prefers Unison syllables over a word-timed Better Lyrics response', async () => {
    const submitter = {
        keyId: 'a'.repeat(64),
        displayName: 'Lyric contributor',
    };
    const ttml = (spans: string) =>
        `<tt xmlns="http://www.w3.org/ns/ttml"><body><p begin="1s" end="3s">${spans}</p></body></tt>`;
    const fetcher = jest
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(
            Response.json({
                ttml: ttml('<span begin="1s" end="3s">Hello</span>'),
            }),
        )
        .mockResolvedValueOnce(
            Response.json({
                success: true,
                data: {
                    videoId: 'abcdefghijk',
                    format: 'ttml',
                    submitter: { ...submitter, reputation: 10 },
                    lyrics: ttml(
                        '<span begin="1s" end="2s">Hel</span><span begin="2s" end="3s">lo</span>',
                    ).replace(
                        '<body>',
                        '<head><metadata><meta xmlns="https://composer.betterlyrics.org/ttml" key="songwriter" value="A Writer"/></metadata></head><body>',
                    ),
                },
            }),
        );
    await expect(
        new WebRoomLyrics().lookup({ ...track, videoId: 'abcdefghijk' }),
    ).resolves.toMatchObject({
        source: 'Unison',
        timing: 'syllable',
        submitter,
        songwriters: ['A Writer'],
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
});

it('does not let line-only Unison displace Portato word timing', async () => {
    jest.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(new Response(null, { status: 404 }))
        .mockResolvedValueOnce(
            Response.json({
                success: true,
                data: {
                    videoId: 'abcdefghijk',
                    format: 'lrc',
                    lyrics: '[00:02.00]One line',
                },
            }),
        )
        .mockResolvedValueOnce(
            Response.json({
                lyrics: '[2000,2000]One(2000,1000) two(3000,1000)',
            }),
        );
    await expect(
        new WebRoomLyrics().lookup({ ...track, videoId: 'abcdefghijk' }),
    ).resolves.toMatchObject({
        source: 'Better Lyrics Portato',
        timing: 'word',
    });
});
