export function coverSources(videoId?: string, thumbnailUrl?: string | null, highResolution = false): string[] {
    const sources: string[] = [];
    if (thumbnailUrl) {
        try {
            const url = new URL(thumbnailUrl);
            if (url.protocol === 'https:' && !url.username && !url.password) sources.push(thumbnailUrl);
        } catch { /* Unusable provider artwork. */ }
    }
    if (videoId && /^[A-Za-z0-9_-]{11}$/.test(videoId)) {
        const sizes = highResolution ? ['maxresdefault', 'sddefault', 'hqdefault', 'mqdefault'] : ['mqdefault'];
        for (const size of sizes) {
            const fallback = `https://i.ytimg.com/vi/${videoId}/${size}.jpg`;
            if (!sources.includes(fallback)) sources.push(fallback);
        }
    }
    return sources;
}

export function formatTrackDuration(seconds?: number | null): string | null {
    if (seconds == null || !Number.isFinite(seconds) || seconds <= 0) return null;
    const whole = Math.floor(seconds);
    const minutes = Math.floor(whole / 60);
    const remainder = String(whole % 60).padStart(2, '0');
    return minutes >= 60 ? `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}:${remainder}` : `${minutes}:${remainder}`;
}
/** Queue entries currently carry the server's display label, not separate metadata. */
export function queueTrackDisplay(label: string): { title: string; detail?: string } {
    const match = /^(.+) \[(\d+(?::\d{2})?:(?:\d{2}|\d{1,2}\.\d+)|Duration unavailable)\]$/.exec(label);
    const separator = match?.[1].lastIndexOf(' - ') ?? -1;
    if (!match || separator <= 0 || separator + 3 === match[1].length) return { title: label };
    const artist = match[1].slice(separator + 3);
    const [whole, fraction] = match[2].split('.');
    // Older queue rows can contain fractional seconds, sometimes without a leading zero.
    const duration = fraction ? whole.replace(/:(\d)$/, ':0$1') : whole;
    return {
        title: match[1].slice(0, separator),
        detail: duration === 'Duration unavailable' ? artist : `${artist} · ${duration}`,
    };
}
