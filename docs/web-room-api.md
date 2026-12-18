# Web room API

## Browser client and local setup

The public client is at [room.ytparty.my.id](https://room.ytparty.my.id/) and uses
`https://music.ytparty.my.id` as its API. For host and guest instructions, see the
[web room quickstart](../README.md#quickstart-web-room).

Use a disposable backend for local testing. Set `WEB_PUBLIC_ORIGIN=http://127.0.0.1:8787` on that backend (for example running at `http://127.0.0.1:3033`) and configure its web feature flag and secret. From the repository root:

```sh
VITE_PARTY_API_ORIGIN=http://127.0.0.1:3033 pnpm --filter=web build
pnpm --filter=web exec vite preview --host 127.0.0.1 --port 8787 --strictPort
```

Open `http://127.0.0.1:8787/` to create a room or use a local invite (`/#<code>`). The client does not default to the production API. For a public deployment, build with `VITE_PARTY_API_ORIGIN` set to your backend and serve `apps/web/dist` at `/` on a dedicated HTTPS origin. Set the backend’s `WEB_PUBLIC_ORIGIN` to that exact client origin for invites, CORS, and live updates.

Web rooms are disabled by default. Enable with `WEB_ROOMS_ENABLED=true`, set
`WEB_PUBLIC_ORIGIN` to the exact client origin, and supply a random base64url
`WEB_SESSION_SECRET` of at least 32 bytes. Use one backend instance for player
admission, live observations, queue serialization, and vote decisions. Redis
is required.

Telegram room admins can enable, resend, rotate or disable an invite in
`/config`. The bot delivers the link privately. Keep the invite in the URL
fragment and submit its code in the request body; don't log invite codes,
bearer tokens or owner setup details. Guest tokens expire after 24 hours and
are revoked on invite rotation or disablement. Web-only owner tokens last 30
days, survive invite rotation and cannot be recovered if lost. Guest access in
Telegram rooms is off until an admin enables it.

To control an existing Telegram room from the browser, open `/config` in the
registered chat or topic and choose **Open web room as host**. The bot sends
the admin a private, single-use link that expires after five minutes, even if
guest invites are off. The browser session lasts eight hours and requires
continued Telegram admin access. Open **Room info & settings** in the browser
to edit the room or manage guest invites. Changes apply to the same room as
Telegram’s `/config`, and the extension keeps playing for that room.

All paths below are under `/api/web/v1`. The room is derived from the bearer
token for all `/room` endpoints. Browser HTTP and observer connections accept
only the configured origin. HTTP tools without an Origin header can use the API.

| Method/path | Body or purpose |
|---|---|
| `POST /rooms/join` | `{shareCode, nickname}` → token, expiry (epoch ms), room name |
| `POST /rooms` | `{name, nickname}` → owner session plus invite code and extension room ID |
| `POST /rooms/telegram-host` | `{code}` → Telegram host session; expired, used, or unauthorized links return `401` |
| `GET /room` | Room name, role, queue, current track, player availability and capabilities |
| `GET /room/autoplay` | Read-only preview of up to five upcoming non-requested player tracks; `{status: 'ok', tracks: [{videoId, title, artist}]}` or `{status: 'offline' \| 'unavailable' \| 'timeout'}`. Hosts and guests can read it; 20 reads per actor per minute. |
| `GET /room/related` | Up to five songs from the host player’s current Related tab; `{status: 'ok', videoId, trackId, tracks: [{videoId, title, artist, musicVideoType, selectionId}]}` or `{status: 'offline' \| 'unavailable' \| 'timeout'}`. Hosts and guests can read it; 20 reads per actor per minute. Submit a returned selection to `POST /room/requests` with `position: 'end'`. Selections expire after five minutes and stop working when the source track changes. `MUSIC_VIDEO_TYPE_OMV` selections require the room to allow video search at request time; `MUSIC_VIDEO_TYPE_ATV` selections follow normal song rules. |
| `GET /room/setup` | Host-only extension room ID and current guest invite code |
| `GET /room/recently-played` | `{asOf, windowSeconds, items: [{playbackId, videoId, title, artist, startedAt}]}`; up to ten qualified plays from the last 24 hours. |
| `POST /room/recently-played/requests` | `{playbackId}` → `{status: 'added'}`; append the exact track using normal room request limits. |
| `GET /room/settings` | Host-only: current room settings |
| `POST /room/settings` | Host-only: nonempty partial settings object; returns all settings |
| `POST /room/search` | `{query, type?, location?}`; returns display metadata and a five-minute room/actor-scoped `selectionId` |
| `POST /room/requests` | `{selectionId, position}` (`end` or `next`) |
| `POST /room/votes/next` | `{}` |
| `POST /room/control` | `{action}`: play, pause, next, previous, radio, refresh, mute, unmute, volume-up, volume-down |
| `POST /room/invite` | Host-only: `{mode}` (`enable`, `rotate`, `disable`) → `{url}` |
| `POST /room/close` | Web-only owner: `{}` → `{status: 'ok'}`; deletes the room and its queue and history, revokes all access, and detaches the player |

For song and video searches, `location` can be a supported YouTube Music
catalog code such as `ID`, `JP`, or `US`. For example:
`{"query":"Daft Punk","type":"song","location":"JP"}`. Codes use ISO 3166-1
alpha-2 format, are trimmed and case-insensitive, and must be in the [supported
catalog list](../apps/backend/src/config/yt-music.ts). Invalid or unsupported
codes return `400`. Omit `location` to use the room's search region, or the
provider default when the room has none. An explicit `location` overrides the
room region for that request only.
Location affects search results only; the host player still determines which
tracks can play. The room must still allow video search to use `type: "video"`.

Expect `400` for invalid bodies, `401` for invalid or revoked sessions, `403`
for disallowed actions, `404` for missing invites or selections, `409` for
state conflicts, and `429` for rate limits. Limits per minute: 10 room entries
per direct peer IP (forwarded headers are ignored), 20 searches per actor, and
30 mutations per actor. When requests share a reverse-proxy peer, they share
its entry limit until a trusted proxy policy is configured.

Settings are `maxQueueSize` and `minimumVotes` (integers from 1 through
2,147,483,647), `dailyPlayNextLimit` (integer from 0 through 2,147,483,647;
0 means unlimited), and the boolean fields `playNextCommand` and
`allowVideoSearch`. Unknown fields and invalid values are rejected without
applying any changes. Guests cannot read or edit this settings object. A
successful update publishes fresh room snapshots so connected guests receive
updated capabilities. Playback permission flags are `nextCommand`,
`previousCommand`, `radioCommand`, `refreshCommand`, `muteCommand`,
`unmuteCommand`, and `volumeCommand`. `nextOnlyAdmin`, `previousOnlyAdmin`,
`radioOnlyAdmin`, and `refreshOnlyAdmin` restrict the corresponding enabled
controls to admins. These flags are booleans.

Web-room hosts can choose **Search region** in **Room settings**. In the API,
`GET /room/settings` includes the current `searchLocation` and the supported
codes in `searchLocations`. Send `{"searchLocation":"JP"}` to set the room
region, or `{"searchLocation":null}` to reset it to the provider default.

Web-room hosts can also set `guestRequestLimit` (0–100 tracks, default 0 for
unlimited) and `guestRequestPeriodMinutes` (1–1440, default 10). Telegram admins
can set the same values in `/config`, and the limit also applies to web guests in
Telegram-linked rooms (Telegram users are never limited). The rolling
allowance is per authenticated invite session and applies to accepted Queue and
Play Next requests combined. Hosts are exempt, fresh invite sessions start with
a fresh allowance, and Play Next's separate daily limit still applies. An
exhausted guest allowance returns HTTP `429` with
`{status: 'guest-request-limit', retryAt}` (`retryAt` in epoch milliseconds).

`requesterDisplay` controls attribution for the room's requested tracks:
`hidden` (default), `anonymous`, or `name`. Web hosts set it in Room info &
settings; Telegram-linked room admins use `/config`. The same mode applies to
Telegram's `/queue`. HTTP and live queue tracks include only an optional
`requesterLabel`: the saved display name in name mode, `Anonymous` in anonymous
mode, or omitted in hidden mode. Identity references are never included. Autoplay
and now-playing responses do not carry requester labels.

Recently Played is available to admitted guests and hosts, including plays from
before they joined. It excludes the active playback instance, keeps earlier
repeats, and omits historical requester information. The lookback is independent
of analytics retention. `recentlyPlayedRevision` in room state signals when to
refetch the list. Queue again accepts only a playback still in that bounded list,
works while the player is offline, and is blocked for the current video and
during Mix playback. In songs-only rooms it requires an exact match in the song
catalog. Playback may still be refused by the host’s YouTube Music player.

Connect to Socket.IO namespace `/web-room` with `auth.token` and the configured
Origin. It emits full `room:state` snapshots, including an initial state after
connection. It does not accept player commands or occupy the existing player
slot. Reconnect for a fresh state. A disconnected player clears the current
track rather than restoring historical playback. Revoked observer sessions
are disconnected.

The HTTP and live room snapshots include `playerState` from the connected
extension: `{ state: 'playing' | 'paused' | 'standby', volume, muted, mix?, adPlaying? }`.
`volume` is a percentage (0–100) and `muted` is a boolean; either can be `null`
before the media element is available. `playerState` is `null` when the player
is offline or has not reported state yet (including older extensions).
Older backends still receive the legacy Telegram command feedback from the
extension. The web client accepts their snapshots, but cannot show confirmed
playback state without this field.

`timelineClock` carries the latest playback position and duration for the web
room’s read-only playback meter. The admitted player sends samples over
`playback-clock`; observers receive corrections on `room:playback-clock`
without a full room refresh. A missing sample hides the meter, including for
older extensions. The meter does not send seek commands. `syncedLyrics` is
independent of the timeline; the legacy `playbackClock` snapshot field is
still included in lyrics-enabled rooms for older web clients.

`mix` indicates a YouTube Music Mix or Radio, not single-track autoplay. When
it is `true`, web Queue and Play Next requests are disabled and the requests
endpoint responds with HTTP `409` and `{status: 'player-in-mix'}`. **Refresh
queue** switches a loaded song back to single-track autoplay without reloading
the host’s tab. `adPlaying` is a display flag: it shows the **Ad playing** notice
without skipping ads or changing queue controls. Both flags may be omitted by
older extensions.

For automated verification, generate the matching Prisma client, apply
migrations to a disposable PostgreSQL or SQLite database, and run
`pnpm --filter=backend test:e2e --runInBand` with `WEB_ROOM_E2E=true`, web
rooms enabled, and disposable `DATABASE_URL` and `REDIS_URL`. The test uses a
stub song provider and a simulated player; it does not contact Telegram or
YouTube Music.
