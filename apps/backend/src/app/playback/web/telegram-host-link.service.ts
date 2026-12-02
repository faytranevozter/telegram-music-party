import { Inject, Injectable } from '@nestjs/common';
import KeyvRedis from '@keyv/redis';
import Keyv from 'keyv';
import { createHash, randomBytes } from 'node:crypto';

type HostLink = {
    roomId: string;
    telegramChatId: string;
    userId: number;
    nickname: string;
};

const lifetimeMs = 5 * 60_000;
const consume = `local value = redis.call('GET', KEYS[1]); if value then redis.call('DEL', KEYS[1]) end; return value`;

@Injectable()
export class TelegramHostLinkService {
    constructor(@Inject('KEYV_CACHE') private readonly cache: Keyv) {}

    private get client() {
        const store: unknown = this.cache.store;
        if (!(store instanceof KeyvRedis))
            throw new Error('Telegram host links require Redis');
        return store.client;
    }

    private key(code: string) {
        const digest = createHash('sha256').update(code).digest('hex');
        return `ytparty:web-telegram-host:${digest}`;
    }

    async issue(link: HostLink): Promise<string> {
        const code = randomBytes(24).toString('base64url');
        const stored = await this.client.set(
            this.key(code),
            JSON.stringify(link),
            {
                PX: lifetimeMs,
                NX: true,
            },
        );
        if (stored !== 'OK')
            throw new Error('Could not store Telegram host link');
        return code;
    }

    async consume(code: string): Promise<HostLink | null> {
        if (!/^[A-Za-z0-9_-]{32}$/.test(code)) return null;
        const stored = await this.client.eval(consume, {
            keys: [this.key(code)],
            arguments: [],
        });
        return typeof stored === 'string'
            ? (JSON.parse(stored) as HostLink)
            : null;
    }

    async discard(code: string): Promise<void> {
        await this.client.del(this.key(code));
    }
}
