/* Partial Telegraf contexts and private callback seams are deliberate test doubles. */
/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument */
import { buildController } from './testing/controller-harness';
import { VideoSearchResult } from 'src/platform/video-search';

const result: VideoSearchResult = {
    videoId: 'dQw4w9WgXcQ',
    title: 'Title <live>',
    artistName: 'A & B',
    channelName: null,
    durationSeconds: null,
    thumbnailUrl: null,
};

function setup() {
    const {
        cache,
        gateway,
        playback,
        analytics,
        ytmusic,
        voteService,
        playNextQuota,
        controller,
    } = buildController({
        ytmusic: { searchSongs: jest.fn().mockResolvedValue([result]) },
    });
    const provider = ytmusic;
    const getChatMember = jest.fn().mockResolvedValue({ status: 'member' });
    const ctx: any = {
        from: { id: 42 },
        update: { inline_query: { id: 'query', query: 'a title' } },
        answerInlineQuery: jest.fn(),
        answerCbQuery: jest.fn(),
        getChatMember,
        telegram: {
            getChatMember,
            editMessageText: jest.fn(),
            editMessageReplyMarkup: jest.fn(),
        },
    };
    return {
        cache,
        gateway,
        playback,
        analytics,
        provider,
        controller,
        ctx,
        voteService,
        playNextQuota,
    };
}

describe('room search', () => {
    it('uses the current topic catalog and queues the selected track for the requester', async () => {
        const { controller, playback, provider, ctx, gateway } = setup();
        ctx.chat = { id: -100 };
        ctx.from.id = 2 ** 52 - 1;
        ctx.msg = { message_thread_id: 24 };
        ctx.payload = ' #video a title ';
        ctx.reply = jest.fn();
        playback.getRoomByChatId.mockResolvedValue({
            id: 'topic-room',
            Feature: {
                maxQueueSize: 10,
                searchLocation: 'JP',
                allowVideoSearch: true,
            },
        });

        await controller.searchRoom(ctx);
        expect(playback.getRoomByChatId).toHaveBeenCalledWith('-100', 24);
        expect(provider.searchSongs).toHaveBeenCalledWith(
            'a title',
            'video',
            'JP',
        );
        const [text, extra] = ctx.reply.mock.calls[0];
        expect(text).toContain('Title &lt;live&gt;');
        const data = extra.reply_markup.inline_keyboard[0][0].callback_data;
        expect(Buffer.byteLength(data)).toBeLessThanOrEqual(64);
        ctx.match = /^rsearch:(\d+):([\da-f-]{36}):([0-4])$/.exec(data);
        ctx.callbackQuery = {
            message: { chat: { id: -100 }, message_thread_id: 24 },
        };

        await controller.queueRoomSearch({ ...ctx, from: { id: 99 } });
        expect(gateway.addToQueueCommand).not.toHaveBeenCalled();

        playback.getRoomByChatId.mockResolvedValueOnce({ id: 'other-room' });
        await controller.queueRoomSearch(ctx);
        expect(ctx.answerCbQuery).toHaveBeenLastCalledWith(
            'Search expired. Run /search again.',
        );

        await controller.queueRoomSearch(ctx);
        expect(gateway.addToQueueCommand).toHaveBeenCalledWith(
            'topic-room',
            result.videoId,
            'end',
            expect.any(String),
            'request',
        );
        expect(ctx.answerCbQuery).toHaveBeenLastCalledWith('Added to queue');
    });

    it('uses the provider default for existing rooms and enforces the video gate', async () => {
        const { controller, provider, ctx } = setup();
        ctx.chat = { id: -100 };
        ctx.payload = '#video a title';
        ctx.reply = jest.fn();
        await controller.searchRoom(ctx);
        expect(provider.searchSongs).not.toHaveBeenCalled();
        expect(ctx.reply).toHaveBeenCalledWith(
            'Video search is disabled in this room.',
        );

        ctx.payload = 'a title';
        await controller.searchRoom(ctx);
        expect(provider.searchSongs).toHaveBeenCalledWith(
            'a title',
            'song',
            undefined,
        );
    });
});

describe('inline song search and queue contract', () => {
    it('answers with article, safe optional metadata, keyboard and awaited callback cache', async () => {
        const { controller, cache, provider, ctx } = setup();
        await controller.search(ctx);
        expect(provider.searchSongs).toHaveBeenCalledWith('a title', 'song');
        const [articles, options] = ctx.answerInlineQuery.mock.calls[0];
        expect(articles).toHaveLength(1);
        expect(articles[0]).toMatchObject({
            id: 'query:dQw4w9WgXcQ',
            type: 'article',
            title: result.title,
            description: 'A & B • Duration unavailable',
            input_message_content: {
                message_text: 'Title <live> • A & B',
            },
        });
        expect(articles[0].thumbnail_url).toBeUndefined();
        expect(articles[0].reply_markup.inline_keyboard.flat()).toContainEqual(
            expect.objectContaining({
                text: 'Add to Queue',
                callback_data: 'queue:42:dQw4w9WgXcQ',
            }),
        );
        expect(options).toEqual({ cache_time: 30, is_personal: true });
        expect(await cache.get('songs:v3:query')).toEqual([result]);
        ctx.update = {
            chosen_inline_result: {
                inline_message_id: 'inline',
                query: 'a title',
                result_id: 'query:dQw4w9WgXcQ',
            },
        };
        await controller.chosenInlineResult(ctx);
        expect(await cache.get('song:v3:inline:dQw4w9WgXcQ')).toEqual(result);
    });
    it('includes Play Next for an eligible known room and thumbnail/duration when present', async () => {
        const { controller, cache, provider, ctx } = setup();
        await cache.set('user-loc:42', { chatId: '-100', threadId: null });
        jest.spyOn(controller as any, 'resolvePlayNextLabel').mockResolvedValue(
            'Play Next',
        );
        provider.searchSongs.mockResolvedValue([
            {
                ...result,
                durationSeconds: 213,
                thumbnailUrl: 'https://img.test/a',
            },
        ]);
        await controller.search(ctx);
        const article = ctx.answerInlineQuery.mock.calls[0][0][0];
        expect(article.thumbnail_url).toBe('https://img.test/a');
        expect(article.description).not.toContain('unavailable');
        expect(article.reply_markup.inline_keyboard.flat()).toContainEqual(
            expect.objectContaining({
                text: 'Play Next',
                callback_data: 'playnext:42:dQw4w9WgXcQ',
            }),
        );
    });
    it('allows #video only when the last room enables Video Search', async () => {
        const { controller, cache, playback, provider, ctx } = setup();
        await cache.set('user-loc:42', { chatId: '-100', threadId: null });
        playback.getRoomByChatId.mockResolvedValue({
            id: 'room',
            Feature: {
                maxQueueSize: 10,
                playNextCommand: true,
                dailyPlayNextLimit: 0,
                allowVideoSearch: true,
            },
        });
        provider.searchSongs.mockResolvedValue([
            { ...result, artistName: null, channelName: 'Channel' },
        ]);
        ctx.update.inline_query.query = '#video  a title';
        await controller.search(ctx);
        expect(provider.searchSongs).toHaveBeenCalledWith('a title', 'video');
        const article = ctx.answerInlineQuery.mock.calls[0][0][0];
        expect(article.description).toContain('Channel: Channel');
    });
    it.each(['disabled'])(
        'rejects #video when Video Search is %s',
        async (mode) => {
            const { controller, cache, provider, ctx } = setup();
            if (mode === 'disabled') {
                await cache.set('user-loc:42', {
                    chatId: '-100',
                    threadId: null,
                });
            }
            ctx.update.inline_query.query = '#video a title';
            await controller.search(ctx);
            expect(provider.searchSongs).not.toHaveBeenCalled();
            const [articles, options] = ctx.answerInlineQuery.mock.calls[0];
            expect(articles[0]).toMatchObject({
                type: 'article',
                title: 'Video search is disabled',
            });
            expect(options).toEqual({ cache_time: 5, is_personal: true });
        },
    );
    it('allows #video when no room can be resolved', async () => {
        const { controller, provider, ctx } = setup();
        ctx.update.inline_query.query = '#video a title';
        await controller.search(ctx);
        expect(provider.searchSongs).toHaveBeenCalledWith('a title', 'video');
    });
    it('allows #video when any recently used room enables it', async () => {
        const { controller, cache, playback, provider, ctx } = setup();
        await cache.set('user-loc:42', { chatId: '42', threadId: null });
        await cache.set('user-recent-locs:42', [
            { chatId: '-100', threadId: null },
        ]);
        playback.getRoomByChatId.mockImplementation((chatId: string) =>
            chatId === '-100'
                ? {
                      id: 'room',
                      Feature: { allowVideoSearch: true },
                  }
                : null,
        );
        ctx.update.inline_query.query = '#video a title';
        await controller.search(ctx);
        expect(provider.searchSongs).toHaveBeenCalledWith('a title', 'video');
    });
    it.each(['short', 'empty/outage'])(
        'answers %s queries with a short personal cache',
        async (mode) => {
            const { controller, provider, ctx } = setup();
            if (mode === 'short') ctx.update.inline_query.query = 'a';
            else provider.searchSongs.mockResolvedValue([]);
            await controller.search(ctx);
            expect(ctx.answerInlineQuery).toHaveBeenCalledWith([], {
                cache_time: 5,
                is_personal: true,
            });
        },
    );
    it('does not silently swallow unexpected provider programming errors', async () => {
        const { controller, provider, ctx } = setup();
        provider.searchSongs.mockRejectedValue(new Error('bug'));
        await expect(controller.search(ctx)).rejects.toThrow('bug');
    });
    it.each(['completeAddToQueue', 'completePlayNext'])(
        'preserves %s action, records song artists and leaves channels unknown',
        async (action) => {
            const {
                controller,
                cache,
                ctx,
                gateway,
                analytics,
                playback,
                playNextQuota,
            } = setup();
            await cache.set('song:v3:inline:dQw4w9WgXcQ', result);
            playNextQuota.used.mockResolvedValue(0);
            await (controller as any)[action](ctx, {
                videoId: result.videoId,
                inlineMessageId: 'inline',
                chatId: '-100',
                threadId: null,
            });
            const next = action === 'completePlayNext';
            expect(
                next ? playback.addPlayNext : playback.addToQueue,
            ).toHaveBeenCalled();
            expect(gateway.addToQueueCommand).toHaveBeenCalledWith(
                'room',
                result.videoId,
                next ? 'next' : 'end',
                expect.stringContaining('A & B'),
                'request',
            );
            expect(analytics.recordRequest).toHaveBeenCalledWith(
                expect.objectContaining({
                    title: result.title,
                    artist: 'A & B',
                    source: next ? 'play_next' : 'queue',
                }),
            );
            expect(ctx.telegram.editMessageText.mock.calls[0][3]).toContain(
                '&lt;live&gt;',
            );
            expect(
                await cache.get('song:v3:inline:dQw4w9WgXcQ'),
            ).toBeUndefined();
        },
    );
    it('labels video channels without claiming an artist', async () => {
        const { controller, cache, playback, analytics, ctx } = setup();
        const video: VideoSearchResult = {
            ...result,
            artistName: null,
            channelName: 'A & B',
        };
        await cache.set('song:v3:inline:dQw4w9WgXcQ', video);
        playback.getRoomByChatId.mockResolvedValue({
            id: 'room',
            Feature: {
                maxQueueSize: 10,
                playNextCommand: true,
                dailyPlayNextLimit: 0,
                allowVideoSearch: true,
            },
        });
        await (controller as any).completeAddToQueue(ctx, {
            videoId: video.videoId,
            inlineMessageId: 'inline',
            chatId: '-100',
            threadId: null,
        });
        expect(analytics.recordRequest).toHaveBeenCalledWith(
            expect.objectContaining({ artist: '' }),
        );
        expect(ctx.telegram.editMessageText.mock.calls[0][3]).toContain(
            'Channel: A &amp; B',
        );
    });
    it.each(['completeAddToQueue', 'completePlayNext'])(
        'refuses a video in a room without Video Search via %s',
        async (action) => {
            const { controller, cache, playback, gateway, analytics, ctx } =
                setup();
            await cache.set('song:v3:inline:dQw4w9WgXcQ', {
                ...result,
                artistName: null,
                channelName: 'Channel',
            });
            await (controller as any)[action](ctx, {
                videoId: result.videoId,
                inlineMessageId: 'inline',
                chatId: '-100',
                threadId: null,
            });
            expect(playback.addToQueue).not.toHaveBeenCalled();
            expect(playback.addPlayNext).not.toHaveBeenCalled();
            expect(gateway.addToQueueCommand).not.toHaveBeenCalled();
            expect(analytics.recordRequest).not.toHaveBeenCalled();
            expect(ctx.telegram.editMessageText.mock.calls[0][3]).toContain(
                'Video Search is disabled in this room',
            );
        },
    );
});
