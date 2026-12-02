import { WebRoomGateway } from './web-room.gateway';

it('disconnects an idle Telegram host after losing admin access', async () => {
    jest.useFakeTimers();
    const authenticate = jest.fn().mockResolvedValue({
        room: { id: 'room' },
        expiresAt: Date.now() + 60_000,
        telegramHost: true,
    });
    const gateway = new WebRoomGateway(
        { authenticate } as never,
        { snapshot: () => Promise.resolve({}) } as never,
        {} as never,
    );
    const socket = {
        handshake: { auth: { token: 'host' } },
        connected: true,
        emit: jest.fn(),
        disconnect: jest.fn(),
    };
    try {
        await gateway.handleConnection(socket as never);
        await jest.advanceTimersByTimeAsync(0);
        expect(socket.emit).toHaveBeenCalledWith('room:state', {});
        authenticate.mockRejectedValue(new Error('Admin access revoked'));
        await jest.advanceTimersByTimeAsync(30_000);
        expect(authenticate).toHaveBeenLastCalledWith('host');
        expect(socket.disconnect).toHaveBeenCalledTimes(1);
    } finally {
        gateway.onModuleDestroy();
        jest.useRealTimers();
    }
});

describe('WebRoomGateway request refusals', () => {
    it('sends the notice only to the authenticated requester in that room', async () => {
        let refuse: (
            roomId: string,
            userRef: string,
            title: string,
        ) => void = () => undefined;
        const authenticate = jest.fn((token: string) =>
            Promise.resolve({
                room: { id: token === 'other-room' ? 'other' : 'room' },
                actor: {
                    userRef: token === 'other-guest' ? 'guest-2' : 'guest-1',
                },
                expiresAt: Date.now() + 60_000,
            }),
        );
        const gateway = new WebRoomGateway(
            { authenticate, watchInvites: () => () => undefined } as never,
            { snapshot: () => Promise.resolve({}) } as never,
            {
                watchRoomChanges: () => () => undefined,
                watchPlaybackClocks: () => () => undefined,
                watchQueueRefusals: (listener: typeof refuse) => {
                    refuse = listener;
                    return () => undefined;
                },
            } as never,
        );
        gateway.afterInit({ use: jest.fn() } as never);
        const socket = (token: string) => ({
            handshake: { auth: { token } },
            connected: true,
            emit: jest.fn<void, [string, unknown]>(),
            disconnect: jest.fn(),
        });
        const requester = socket('requester');
        const otherGuest = socket('other-guest');
        const otherRoom = socket('other-room');
        try {
            await Promise.all(
                [requester, otherGuest, otherRoom].map((client) =>
                    gateway.handleConnection(client as never),
                ),
            );
            refuse('room', 'guest-1', 'Good Life');
            await new Promise<void>((resolve) => setImmediate(resolve));
            expect(requester.emit).toHaveBeenCalledWith(
                'room:request-unavailable',
                { title: 'Good Life' },
            );
            for (const other of [otherGuest, otherRoom]) {
                expect(
                    other.emit.mock.calls.map(([event]) => event),
                ).not.toContain('room:request-unavailable');
            }
        } finally {
            gateway.onModuleDestroy();
        }
    });
});
