/* Partial Telegram callback contexts. */
/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument */
import { ENV } from 'src/config/env';
import { buildController, groupContext } from './testing/controller-harness';
import { WebRoomAccessService } from './web/web-room-access.service';

afterEach(() => jest.restoreAllMocks());

it.each([
    ['name', 'Requested by Alex &lt;3 &amp; friends'],
    ['anonymous', 'Requested by Anonymous'],
    ['hidden', undefined],
] as const)(
    'renders Telegram /queue requester labels in %s mode',
    async (requesterDisplay, label) => {
        const { controller, playback } = buildController({
            gateway: {
                getPlayerQueue: jest.fn().mockResolvedValue({
                    status: 'ok',
                    items: [
                        {
                            url: 'current',
                            title: 'Current',
                            artist: '',
                            current: true,
                        },
                        {
                            url: 'request',
                            title: 'Requested song',
                            artist: '',
                            current: false,
                        },
                        {
                            url: 'auto',
                            title: 'Autoplay',
                            artist: '',
                            current: false,
                        },
                    ],
                }),
            },
        });
        playback.getRoomByChatId.mockResolvedValue({
            id: 'room',
            Feature: { requesterDisplay },
        });
        playback.getQueues.mockResolvedValue([
            {
                url: 'request',
                title: 'Requested song',
                requesterDisplayName: 'Alex <3 & friends',
            },
            { url: 'legacy', title: 'Legacy', requesterDisplayName: null },
        ]);
        const { ctx } = groupContext();
        await controller.getQueues(ctx);
        const [message] = ctx.reply.mock.calls[0] as [string];
        const lines = message.split('\n');
        expect(lines.find((line) => line.includes('Requested song'))).toBe(
            label ? `1. Requested song — ${label}` : '1. Requested song',
        );
        expect(lines).toContain(
            requesterDisplay === 'anonymous'
                ? '2. Legacy — Requested by Anonymous'
                : '2. Legacy',
        );
        expect(lines).toContain('▶ Current');
        expect(lines).toContain('1. Autoplay');
        expect(message).not.toContain('Alex <3 & friends');
    },
);

it.each([
    ['administrator', 'name', true],
    ['administrator', 'anonymous', true],
    ['administrator', 'hidden', true],
    ['administrator', '__proto__', false],
    ['member', 'name', false],
] as const)(
    'applies requester display for %s / %s only when authorized and valid',
    async (status, mode, allowed) => {
        const roomChanged = jest.fn();
        const { controller, playback } = buildController({
            gateway: { roomChanged },
        });
        playback.setFeature = jest.fn().mockResolvedValue(undefined);
        const { ctx } = groupContext({ status });
        ctx.match = ['', `requester-display:${mode}`];
        ctx.callbackQuery = {
            message: { chat: { id: -100 }, message_thread_id: 42 },
        };
        ctx.editMessageText = jest.fn();
        await controller.updateConfig(ctx);
        if (allowed) {
            expect(playback.setFeature).toHaveBeenCalledWith(
                'room',
                'requesterDisplay',
                mode,
            );
            expect(roomChanged).toHaveBeenCalledWith('room');
        } else {
            expect(playback.setFeature).not.toHaveBeenCalled();
            expect(roomChanged).not.toHaveBeenCalled();
        }
    },
);

it('leaves invites unavailable when web rooms are disabled', async () => {
    jest.replaceProperty(ENV, 'WEB_ROOMS', { enabled: false });
    const setInvite = jest.fn();
    const { controller } = buildController({
        webAccess: { setInvite } as unknown as WebRoomAccessService,
    });
    const { ctx } = groupContext({ chatType: 'private' });
    ctx.match = ['', 'web:enable'];
    ctx.callbackQuery = { message: { chat: { id: 7 } } };
    await controller.updateConfig(ctx);
    expect(setInvite).not.toHaveBeenCalled();
    expect(ctx.answerCbQuery).toHaveBeenCalledWith('Web invites unavailable');
});

it('never falls back to posting an invite in the group if the DM fails', async () => {
    jest.replaceProperty(ENV, 'WEB_ROOMS', {
        enabled: true,
        origin: 'https://party.example',
        secret: Buffer.alloc(32),
    });
    const setInvite = jest.fn().mockResolvedValue('test-code');
    const { controller } = buildController({
        webAccess: { setInvite } as unknown as WebRoomAccessService,
    });
    const { ctx } = groupContext({ status: 'administrator' });
    ctx.match = ['', 'web:enable'];
    ctx.callbackQuery = { message: { chat: { id: -100 } } };
    ctx.telegram.sendMessage = jest.fn().mockRejectedValue(new Error('No DM'));
    ctx.editMessageText = jest.fn();
    await controller.updateConfig(ctx);
    expect(ctx.answerCbQuery).toHaveBeenCalledWith(
        'Start the bot privately, then tap Send web invite.',
    );
    expect(ctx.reply).not.toHaveBeenCalled();
    expect(JSON.stringify(ctx.editMessageText.mock.calls)).not.toContain(
        'test-code',
    );
});

it.each(['enable', 'rotate', 'disable'] as const)(
    'lets a topic admin %s the invite without posting the secret to the topic',
    async (mode) => {
        const setInvite = jest
            .fn()
            .mockResolvedValue(mode === 'disable' ? null : 'test-code');
        const { controller, playback } = buildController({
            webAccess: { setInvite } as unknown as WebRoomAccessService,
        });
        jest.replaceProperty(ENV, 'WEB_ROOMS', {
            enabled: true,
            origin: 'https://party.example',
            secret: Buffer.alloc(32),
        });
        const { ctx } = groupContext({ status: 'administrator' });
        ctx.match = ['', `web:${mode}`];
        ctx.editMessageText = jest.fn();
        ctx.callbackQuery = {
            message: { chat: { id: -100 }, message_thread_id: 42 },
        };
        const sendMessage = jest.fn().mockResolvedValue(undefined);
        ctx.telegram.sendMessage = sendMessage;
        await controller.updateConfig(ctx);
        expect(playback.getRoomByChatId).toHaveBeenCalledWith('-100', 42);
        expect(setInvite).toHaveBeenCalledWith('room', mode);
        if (mode === 'disable') expect(sendMessage).not.toHaveBeenCalled();
        else
            expect(sendMessage).toHaveBeenCalledWith(
                7,
                expect.stringContaining('https://party.example/#test-code'),
                expect.any(Object),
            );
        expect(ctx.reply).not.toHaveBeenCalled();
    },
);

it('denies invite management to a regular group member', async () => {
    const setInvite = jest.fn();
    const { controller } = buildController({
        webAccess: { setInvite } as unknown as WebRoomAccessService,
    });
    const { ctx } = groupContext();
    ctx.match = ['', 'web:enable'];
    ctx.callbackQuery = { message: { chat: { id: -100 } } };
    await controller.updateConfig(ctx);
    expect(setInvite).not.toHaveBeenCalled();
    expect(ctx.answerCbQuery).toHaveBeenCalledWith('Admin only');
});

it.each(['administrator', 'member'] as const)(
    'only DMs the topic host link to an authorized %s',
    async (status) => {
        jest.replaceProperty(ENV, 'WEB_ROOMS', {
            enabled: true,
            origin: 'https://party.example',
            secret: Buffer.alloc(32),
        });
        const issueTelegramHostLink = jest.fn().mockResolvedValue('host-code');
        const setInvite = jest.fn();
        const { controller, playback } = buildController({
            webAccess: {
                issueTelegramHostLink,
                setInvite,
            } as unknown as WebRoomAccessService,
        });
        playback.getRoomByChatId.mockResolvedValue({
            id: 'topic-room',
            chatId: '-100',
            shareCode: null,
            Feature: {},
        });
        const { ctx } = groupContext({ status });
        ctx.match = ['', 'web:host'];
        ctx.callbackQuery = {
            message: { chat: { id: -100 }, message_thread_id: 42 },
        };
        const sendMessage = jest.fn().mockResolvedValue(undefined);
        ctx.telegram.sendMessage = sendMessage;
        await controller.updateConfig(ctx);
        expect(ctx.reply).not.toHaveBeenCalled();
        expect(setInvite).not.toHaveBeenCalled();
        if (status === 'member') {
            expect(issueTelegramHostLink).not.toHaveBeenCalled();
            expect(sendMessage).not.toHaveBeenCalled();
            expect(ctx.answerCbQuery).toHaveBeenCalledWith('Admin only');
            return;
        }
        expect(playback.getRoomByChatId).toHaveBeenCalledWith('-100', 42);
        expect(issueTelegramHostLink).toHaveBeenCalledWith(
            'topic-room',
            '-100',
            7,
            expect.any(String),
        );
        expect(sendMessage).toHaveBeenCalledWith(
            7,
            expect.stringContaining('https://party.example/#host=host-code'),
            expect.objectContaining({ protect_content: true }),
        );
    },
);

it('publishes room changes when Telegram configuration changes', async () => {
    const roomChanged = jest.fn();
    const { controller, playback } = buildController({
        gateway: { roomChanged },
    });
    playback.setFeature = jest.fn().mockResolvedValue(undefined);
    const { ctx } = groupContext({ status: 'administrator' });
    ctx.match = ['', 'toggle:allowVideoSearch'];
    ctx.callbackQuery = { message: { chat: { id: -100 } } };
    ctx.editMessageText = jest.fn();
    await controller.updateConfig(ctx);
    expect(playback.setFeature).toHaveBeenCalledWith(
        'room',
        'allowVideoSearch',
        true,
    );
    expect(roomChanged).toHaveBeenCalledWith('room');
});

describe('guest request limit settings', () => {
    const feature = {
        maxQueueSize: 10,
        minimumVotes: 2,
        playNextCommand: true,
        dailyPlayNextLimit: 0,
        guestRequestLimit: 0,
        guestRequestPeriodMinutes: 10,
        allowVideoSearch: false,
    };
    const enableWeb = (enabled: boolean) =>
        jest.replaceProperty(
            ENV,
            'WEB_ROOMS',
            enabled
                ? {
                      enabled: true,
                      origin: 'https://party.example',
                      secret: Buffer.alloc(32),
                  }
                : { enabled: false },
        );

    async function openConfig() {
        const { controller, playback } = buildController();
        playback.getRoomByChatId.mockResolvedValue({
            id: 'room',
            shareCode: null,
            Feature: feature,
        });
        const { ctx } = groupContext({ status: 'administrator' });
        ctx.message = { text: '/config' };
        await controller.getFeature(ctx);
        const [text, extra] = ctx.reply.mock.calls[0];
        return { text: text as string, keyboard: JSON.stringify(extra) };
    }

    it('lets only room admins pick or reset the search region in the current topic', async () => {
        const { controller, playback } = buildController();
        playback.getRoomByChatId.mockResolvedValue({
            id: 'topic-room',
            Feature: { ...feature, searchLocation: null },
        });
        playback.setFeature = jest.fn();
        const { ctx, getChatMember } = groupContext();
        ctx.callbackQuery = {
            message: { chat: { id: -100 }, message_thread_id: 12 },
        };
        ctx.editMessageText = jest.fn();
        const choose = async (data: string) => {
            ctx.match = /^config:(.*)$/.exec(data);
            await controller.updateConfig(ctx);
        };

        await choose('config:search-region:set:JP');
        expect(ctx.answerCbQuery).toHaveBeenLastCalledWith('Admin only');
        expect(playback.setFeature).not.toHaveBeenCalled();

        getChatMember.mockResolvedValue({ status: 'administrator' });
        await choose('config:search-region:page:0');
        expect(JSON.stringify(ctx.editMessageText.mock.calls[0])).toContain(
            'config:search-region:page:1',
        );
        await choose('config:search-region:set:ZZ');
        expect(playback.setFeature).not.toHaveBeenCalled();
        await choose('config:search-region:set:JP');
        await choose('config:search-region:set:default');
        expect(playback.getRoomByChatId).toHaveBeenCalledWith('-100', 12);
        expect(playback.setFeature.mock.calls).toEqual([
            ['topic-room', 'searchLocation', 'JP'],
            ['topic-room', 'searchLocation', null],
        ]);
    });

    it('shows the settings and buttons when web rooms are enabled', async () => {
        enableWeb(true);
        const { text, keyboard } = await openConfig();
        expect(text).toContain('Guest Request Limit');
        expect(text).toContain('unlimited');
        expect(text).toContain('10 min');
        expect(keyboard).toContain('config:number:guestRequestLimit');
        expect(keyboard).toContain('config:number:guestRequestPeriodMinutes');
    });

    it('hides the settings when web rooms are disabled', async () => {
        enableWeb(false);
        const { text, keyboard } = await openConfig();
        expect(text).not.toContain('Guest Request Limit');
        expect(keyboard).not.toContain('guestRequest');
    });

    it.each([
        ['guestRequestLimit', '100', true],
        ['guestRequestLimit', '0', true],
        ['guestRequestLimit', '101', false],
        ['guestRequestPeriodMinutes', '1440', true],
        ['guestRequestPeriodMinutes', '1441', false],
        ['guestRequestPeriodMinutes', '0', false],
    ])('validates %s = %s', async (key, value, allowed) => {
        const roomChanged = jest.fn();
        const { controller, playback } = buildController({
            gateway: { roomChanged },
        });
        playback.setFeature = jest.fn().mockResolvedValue(undefined);
        const { ctx } = groupContext({ status: 'administrator' });
        ctx.match = ['', `set:${key}:${value}`];
        ctx.callbackQuery = { message: { chat: { id: -100 } } };
        ctx.editMessageText = jest.fn();
        await controller.updateConfig(ctx);
        if (allowed) {
            expect(playback.setFeature).toHaveBeenCalledWith(
                'room',
                key,
                Number(value),
            );
            expect(roomChanged).toHaveBeenCalledWith('room');
        } else {
            expect(playback.setFeature).not.toHaveBeenCalled();
            expect(ctx.answerCbQuery).toHaveBeenCalledWith(
                expect.stringContaining('Value must be'),
            );
        }
    });

    it('offers period presets within range', async () => {
        const { controller } = buildController();
        const { ctx } = groupContext({ status: 'administrator' });
        ctx.match = ['', 'number:guestRequestPeriodMinutes'];
        ctx.callbackQuery = { message: { chat: { id: -100 } } };
        ctx.editMessageText = jest.fn();
        await controller.updateConfig(ctx);
        const keyboard = JSON.stringify(ctx.editMessageText.mock.calls[0]);
        for (const value of [5, 10, 30, 60, 1440])
            expect(keyboard).toContain(
                `config:set:guestRequestPeriodMinutes:${value}`,
            );
        expect(keyboard).not.toContain(':guestRequestPeriodMinutes:0');
    });
});
