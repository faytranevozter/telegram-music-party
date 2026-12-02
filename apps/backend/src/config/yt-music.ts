export interface YTMusicLocale {
    /** ISO 3166-1 alpha-2 region used for the search catalog. */
    location: string;
    /** YouTube content language (`hl`). */
    lang: string;
}

const DEFAULT_LOCATION = 'ID';
const DEFAULT_LANG = 'en';

// Match the pinned ytmusicapi provider's SUPPORTED_LOCATIONS so an explicit
// request works with either remote implementation or the local provider.
export const SEARCH_LOCATIONS: ReadonlySet<string> = new Set(
    [
        'AE AR AT AU AZ BA BD BE BG BH BO BR BY CA CH CL CO CR CY CZ DE DK DO DZ',
        'EC EE EG ES FI FR GB GE GH GR GT HK HN HR HU ID IE IL IN IQ IS IT JM JO',
        'JP KE KH KR KW KZ LA LB LI LK LT LU LV LY MA ME MK MT MX MY NG NI NL NO',
        'NP NZ OM PA PE PG PH PK PL PR PT PY QA RO RS RU SA SE SG SI SK SN SV TH',
        'TN TR TW TZ UA UG US UY VE VN YE ZA ZW',
    ]
        .join(' ')
        .split(' '),
);

export function parseSearchLocation(value: unknown): string | undefined {
    if (typeof value !== 'string') return;
    const code = value.trim();
    if (!/^[A-Za-z]{2}$/.test(code)) return;
    const location = code.toUpperCase();
    return SEARCH_LOCATIONS.has(location) ? location : undefined;
}

/**
 * Region and language only shape what the search provider returns. Playback
 * availability is still decided by the connected player's own account region,
 * so a result can be listed here and refused by the player.
 *
 * Errors intentionally contain no configuration values.
 */
export function ytMusicLocale(
    env: NodeJS.ProcessEnv = process.env,
): YTMusicLocale {
    const location = (env.YT_MUSIC_LOCATION ?? DEFAULT_LOCATION)
        .trim()
        .toUpperCase();
    const lang = (env.YT_MUSIC_LANG ?? DEFAULT_LANG).trim();
    if (!/^[A-Z]{2}$/.test(location))
        throw new Error('Invalid YT_MUSIC_LOCATION configuration');
    if (!/^[a-z]{2,3}(?:-[A-Za-z]{2,4})?$/.test(lang))
        throw new Error('Invalid YT_MUSIC_LANG configuration');
    return { location, lang };
}
