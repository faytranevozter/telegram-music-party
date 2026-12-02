import {
    BadRequestException,
    Injectable,
    NotFoundException,
} from '@nestjs/common';
import { PrismaService } from 'src/platform/prisma.service';
import { parseSearchLocation } from 'src/config/yt-music';
import { PlaybackGateway } from '../playback.gateway';
import { isRequesterDisplay } from '../core/requester-display';

const booleanFields = {
    playNextCommand: true,
    allowVideoSearch: true,
    syncedLyrics: true,
    nextCommand: true,
    nextOnlyAdmin: true,
    previousCommand: true,
    previousOnlyAdmin: true,
    radioCommand: true,
    radioOnlyAdmin: true,
    refreshCommand: true,
    refreshOnlyAdmin: true,
    muteCommand: true,
    unmuteCommand: true,
    volumeCommand: true,
} as const;

const select = {
    ...booleanFields,
    maxQueueSize: true,
    minimumVotes: true,
    dailyPlayNextLimit: true,
    searchLocation: true,
    guestRequestLimit: true,
    guestRequestPeriodMinutes: true,
    requesterDisplay: true,
} as const;
export type RoomSettings = Pick<
    import('@prisma/client').Feature,
    keyof typeof select
>;

@Injectable()
export class WebRoomSettingsService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly gateway: PlaybackGateway,
    ) {}

    async get(roomId: string): Promise<RoomSettings> {
        const settings = await this.prisma.feature.findUnique({
            where: { roomId },
            select,
        });
        if (!settings) throw new NotFoundException();
        return settings;
    }

    async update(roomId: string, value: unknown): Promise<RoomSettings> {
        if (
            !value ||
            typeof value !== 'object' ||
            Array.isArray(value) ||
            Object.keys(value).length === 0
        )
            throw new BadRequestException();
        const data = { ...value } as Record<string, unknown>;
        for (const [key, field] of Object.entries(data)) {
            if (!Object.hasOwn(select, key)) throw new BadRequestException();
            if (key === 'searchLocation') {
                const location = parseSearchLocation(field);
                if (field !== null && !location)
                    throw new BadRequestException('Invalid search location');
                data.searchLocation = location ?? null;
            } else if (key === 'requesterDisplay') {
                if (!isRequesterDisplay(field)) throw new BadRequestException();
            } else if (Object.hasOwn(booleanFields, key)) {
                if (typeof field !== 'boolean') throw new BadRequestException();
            } else {
                const min =
                    key === 'dailyPlayNextLimit' || key === 'guestRequestLimit'
                        ? 0
                        : 1;
                const max =
                    key === 'guestRequestLimit'
                        ? 100
                        : key === 'guestRequestPeriodMinutes'
                          ? 1440
                          : 2147483647;
                if (
                    typeof field !== 'number' ||
                    !Number.isInteger(field) ||
                    field < min ||
                    field > max
                )
                    throw new BadRequestException();
            }
        }
        await this.get(roomId);
        const settings = await this.prisma.feature.update({
            where: { roomId },
            data: data as Partial<RoomSettings>,
            select,
        });
        this.gateway.roomChanged(roomId);
        return settings;
    }
}
