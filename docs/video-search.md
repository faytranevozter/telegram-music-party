# Backend search

The historical `YTMusicService` name remains for dependency injection. Search now
uses **youtubei.js 18.3.0** with **song-only YouTube Music search by default**
(`client.music.search(query, { type: 'song' })`), not homepage-initialized
`ytmusic-api`. The unused `getSong` method and `ytmusic-api` dependency were
removed. There is no homepage initialization during Nest startup.

## Contract and behavior

- Results have `videoId`, `title`, nullable `artistName`, nullable `channelName`,
  nullable `durationSeconds`, and nullable `thumbnailUrl`. IDs/titles are
  required, duplicate IDs are removed, and only the first 20 valid results are
  returned; no continuations are fetched.
- Song mode accepts only YouTube Music audio tracks (`item_type: "song"`,
  `MUSIC_VIDEO_TYPE_ATV`), so UGC covers and music videos stay out. Multiple
  artists are joined for display. `artistName` is real YouTube Music artist
  metadata and is recorded in artist analytics.
- `#video <query>` opts into ordinary YouTube video search (classic Video nodes
  and video LockupView nodes) for that one query. Video mode is display-only for
  channels: a channel is **not** an artist identity, so artist analytics stay
  empty and labels read `Channel: …`. Song mode labels read `Artist: …`.
- Video search is gated per room by the `allowVideoSearch` feature (default off).
  Inline queries carry no chat ID, so the handler guesses rooms from the user's
  recent chat/topic pairs (up to five, 15-minute TTL). `#video` is blocked only
  when every guessed room is known and none enables video search; when no room
  can be resolved, the search proceeds. The authoritative check runs when a
  result is added: Add to Queue and Play Next refuse a video result in a room
  whose `allowVideoSearch` is off, while song results are unaffected. Plain
  queries always stay song-only.
- Missing artist/channel labels display `Unknown artist`; missing duration
  displays `Duration unavailable`; missing thumbnails are omitted. Non-HTTPS
  thumbnail URLs are discarded.
- Lazy session creation uses `generate_session_locally: true` and
  `retrieve_player: false`. Each initialization/search operation has an 8-second
  deadline; HTTP requests also have abort deadlines. The first uncached query
  can therefore take up to roughly 16 seconds including initialization.
  Late promise settlement is observed by the race, not left unhandled.
- Initialization failure does not prevent Nest startup. Provider failures are
  logged by category only (initialization, timeout, rate-limit, network,
  malformed), returning an empty result. Unexpected normalization/programming
  errors and cache errors are not mislabeled as provider outages.
- Input is trimmed, whitespace-collapsed, and capped at 200 characters. Successful
  normalized-query results use Keyv storage for ten minutes. Identical
  in-flight queries share work; each backend process allows four concurrent
  distinct queries. A provider outage pauses new searches for five seconds,
  or 30 seconds for HTTP 429. There are no automatic retries. These are local
  admission limits, not a distributed quota or a guarantee against upstream
  blocking.
- Valid inline queries always get an answer, including short/empty queries and
  outages. Telegram's personal cache is five seconds for empty results and
  30 seconds otherwise. The callback payload cache retains its ten-minute TTL,
  is awaited before answering, and uses `songs:v3:` / `song:v3:` keys to avoid
  interpreting pre-upgrade records as the new contract. Old inline links expire
  safely and must be regenerated after an upgrade.

## Configuration

Search mode is not an environment variable.

- **Catalog region:** `YT_MUSIC_LOCATION` (ISO 3166-1 alpha-2, default `ID`) is
  the local provider's default, and `YT_MUSIC_LANG` (YouTube `hl`, default `en`)
  still applies when a search chooses another region. Both region and language are
  part of the cache key. Invalid values stop startup. Region only selects the
  **search catalog**: whether a result can actually play is decided by the
  connected player's own account region, so a listed song may still be refused.
  Remote search uses its provider default unless a catalog region is supplied.
- **Room catalog:** a Telegram admin can open `/config` → **Search region**
  in the room or topic and choose a supported country, or select **Use server
  default** to reset it. `/search <query>` uses that room's selection, and the
  requester can tap a numbered result to add it to the queue. Inline
  `@botname` searches continue to use the provider default because Telegram
  doesn't include the current chat or topic with the inline query.
- **Web rooms:** the host can open **Room settings → Search region**, choose a
  country, and click **Save changes**. Subsequent searches by the host and guests
  use that room's selection unless the API request supplies its own `location`.
  See the [web room API](web-room-api.md) for the precedence and reset contract.
- **Default:** song-only YouTube Music results for every inline query.
- **Per-query override:** use `/search #video <query>` or type `#video <query>`
  in inline mode. The token is stripped before searching and applies only to
  that query.
- **Room permission:** `/config` → **Search → Video Search** toggles the
  `Feature.allowVideoSearch` column (default `false`). Inline `#video` is hidden
  only when every recent room is known to disable it; adding a video result is
  refused in any room that disables it.
- **Cache:** normalized cache keys include the provider, catalog region,
  language, and result type. A remote provider's default has a separate entry
  from an explicit region.
- **Migration:** `20261107120000_add_allow_video_search` adds the boolean column
  with a `false` default. `20261202090000_room_search_location` adds a nullable
  `Feature.searchLocation`; existing rooms use the provider default. Both
  migrations are available for PostgreSQL and SQLite.

There is no persistent per-user search preference and no env-based switch.

## Verify room search regions

Run the focused tests from the repository root. The tests use mocked search
providers and do not contact Telegram or YouTube Music.

```sh
pnpm --filter backend test --runInBand playback.search.controller playback.web-config web-room-settings remote-search yt-music.service
pnpm --filter web test Room.host-settings.test.tsx
```

For a local smoke test, apply the migration to your development database
(`pnpm --filter backend db:deploy`). If using the Python provider, follow its
[local HTTP setup](../apps/ytmusic-search-python/README.md#run-locally-over-http)
and enable `SEARCH_LOG_REQUEST_BODY=true` to see which region was sent.

1. **Telegram:** In a registered test room or topic, set **Search region** to
   Japan (`JP`) in `/config`. Run `/search Daft Punk`, check the `JP` in the
   result heading, and tap a number to confirm the track is queued. Check that
   `/search #video Daft Punk` respects the room's **Video Search** toggle.
2. **Web room:** As host, save **Japan (JP)** in **Room settings**, then search
   as both host and guest. The guest can search but cannot change the setting.
   To verify an API override, repeat the search with `"location":"US"` in the
   request body; it should send `US` without changing the room setting.
3. **Reset:** Select **Use server default** and search again. With the Python
   provider, the log should show `"location": null` when the caller omits it.
   Use a fresh query for each check: a cache hit won't reach the provider.

## CommonJS and packaging

The backend still compiles to CommonJS. A fixed native dynamic import boundary
loads the ESM-only dependency without TypeScript rewriting it to `require()`.
The version is pinned and included in production dependencies. Verify the actual
pruned Node 24 Alpine image, not just TypeScript compilation:

```sh
docker build -f apps/backend/Dockerfile --build-arg DATABASE_PROVIDER=sqlite \
  -t telegram-music-party:cloud-search-local .
docker run --rm --network none --entrypoint node \
  telegram-music-party:cloud-search-local -e '
  const {YTMusicService}=require("./dist/platform/yt-music.service.js");
   new YTMusicService({}).createClient("ID").then(client=>{
    if(typeof client.search!=="function" || typeof client.music?.search!=="function") throw Error("missing search");
    console.log("Packaged CommonJS/ESM initialization OK");
  }).catch(error=>{console.error(error);process.exitCode=1});'
```

This overrides the migration/startup entrypoint and disables networking; it does
not start a bot, touch a database, or contact YouTube. The regular Docker build
exercises `pnpm deploy --legacy --prod` and runtime dependency pruning.

## Approval-gated follow-up

### Local live verification (2026-11-06, video-mode build)

Following explicit approval to verify locally, real searches passed both from the
built CommonJS backend on the host and from the pruned Node 24 Alpine Docker
image, without starting the bot or accessing production. These measurements were
taken with the earlier ordinary-video mode:

- `Justin Bieber Baby`: 20 unique results; first ID `kffacxfA7G4`, channel
  `Justin Bieber`, duration 220 seconds, HTTPS thumbnail. Host: 1,404 ms;
  Docker: 1,795 ms (including first-use initialization).
- `Rick Astley Never Gonna Give You Up`: 20 unique results; first ID
  `dQw4w9WgXcQ`, channel `Rick Astley`, duration 214 seconds, HTTPS thumbnail.
  Host: 669 ms; Docker: 511 ms.
- Repeated host queries returned identical cached results. The backend suite
  passed all 135 tests, including inline article/keyboard/cache contracts,
  Add to Queue / Play Next callback behavior, provider failures and timeouts.
  ESLint and TypeScript checks also passed.

These are local provider and mocked Telegram integration checks, not a live
Telegram bot playback test or evidence of production/cloud behavior. No service
was deployed, no production database was accessed, and no Telegram messages were
sent. Deployment is owned by the user; do not deploy on their behalf.

The song-only follow-up is covered by unit tests (song normalization, artist
labelling, analytics, and both queue actions) but has not been live-searched yet.
A local live check should confirm that `type: 'song'` returns audio tracks with
artist names on the target network before production rollout.

No live YouTube smoke test, SSH, production deployment/restart, secrets, or
Telegram gallery actions are authorized by the implementation alone.

Proposed deployment candidate: tag the verified image as
`ghcr.io/faytranevozter/telegram-music-party:1.10.0-sqlite-cloud-search` (confirm
the host architecture before publishing an architecture-matched image). After
explicit approval, publish that tag, inspect `ubuntu@tencent-dev`'s current
`music-party-backend-1` image, health and compose configuration, record its exact
rollback digest, and change **only** the backend image to the approved immutable
candidate digest. Preserve all existing volumes, environment, ports and proxy
configuration. Recreate only that backend once using its actual compose service
name. No schema change is included; if existing startup migration checks would
apply unrelated pending migrations, stop rather than apply them. Verify the
running digest, health and bounded logs before testing through the approved
`https://music.ytparty.my.id` / Telegram surface.

Production checks: `Justin Bieber Baby` and `Rick Astley Never Gonna Give You Up`
must return distinct valid song IDs with artist labels, optional durations and
thumbnails; also check no-results, bounded provider-error behavior, Add to Queue,
and Play Next without repeated restarts. Cloud compatibility is based on the
plan's isolated Tencent probe, not a new live measurement from this worktree.

Only after authorized deployment and successful verification, resume genuine
captures in `https://web.telegram.org/k/#@xmsc_bot` and
`https://web.telegram.org/k/#-4333051984`. Do not inspect any other chats or
fabricate captures. Preserve the existing gallery and popup work. If registration
is required, use the current code recorded in the agreed implementation plan.
