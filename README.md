<div align="center">
  <h1>YouTube Music Party</h1>
  <p>One player. Everyone picks the music.</p>
</div>

Create a shared queue in the **web room** or run the party from a **Telegram group**. The host connects the browser extension to a YouTube Music tab. Guests can request songs, see what’s playing, and vote to skip without installing the extension or signing into Telegram. Audio plays only in the host’s tab; the room does not stream it to guests.

**[Open web room](https://room.ytparty.my.id/)** · [Install the extension](https://chromewebstore.google.com/detail/youtube-music-party/pdibhcofofkfblpajpjcpopbbbbbncbk) · [Screenshot gallery](https://ytparty.my.id/gallery)

<p align="center">
  <img src="docs/images/screenshot/header.jpg" alt="Telegram Music Party" width="100%">
</p>

## Install

[Install YouTube Music Party from the Chrome Web Store](https://chromewebstore.google.com/detail/youtube-music-party/pdibhcofofkfblpajpjcpopbbbbbncbk).
Chrome handles extension updates automatically; no ZIP download or Developer mode is needed for the store version.

For local development, build the extension package:

```bash
pnpm --filter=extension build
```

Then load it in your browser:

```txt
Chrome  -> chrome://extensions -> Developer mode -> Load unpacked
Firefox -> about:debugging -> This Firefox -> Load Temporary Add-on
```

Use the extracted extension folder, or load `apps/extension/dist` after a local build.

## Quickstart: Web room

1. **Host:** Open [the web room](https://room.ytparty.my.id/), enter a room name and nickname, and choose **Create room**.
2. In **Room info & settings**, copy the **Room ID**. Open [YouTube Music](https://music.youtube.com/) on the host’s desktop, open the extension popup, paste the ID, and choose **Join Room**. Wait for **Connected**.
3. Copy the **Guest invite link** from **Room info & settings** and share it. Guests open the invite on a phone or computer and pick a nickname. Share the invite link, not the player’s Room ID.
4. Use **Find a song** to add a request, **Up next** to see the queue, and **Play** to start playback. Available controls depend on the room settings.

Keep the host’s web tab open: leaving the room clears that tab’s session, and lost owner access can’t be recovered. If YouTube Music is playing a Mix or Radio, web requests are paused. Use **More → Refresh queue** to return to single-track autoplay and reopen requests. The room shows **Ad playing** while the host’s player reports an ad.

## Quickstart: Telegram

Self-hosting: the backend supports PostgreSQL (default) and SQLite. See
[database setup and deployment](docs/database.md) for SQLite configuration,
provider-specific builds, migrations, and persistent Docker storage.

Add the bot to a Telegram group.

```txt
@xmsc_bot
```

Register the group.

```txt
/register
```

Open YouTube Music, then open the extension popup and join the room.

```txt
music.youtube.com -> extension popup -> paste Room ID -> Join Room
```

The popup uses `https://music.ytparty.my.id` by default. Expand **Advanced / custom
server** to edit the server URL. The YouTube Music sidebar's **Join Room** prompts
remain available as an alternative.

Joining refreshes the YouTube Music tab and may briefly interrupt playback. Wait
for **Connected** to confirm room admission; saving the configuration alone does
not mean the room has admitted the device. You can close the popup while joining
and reopen it to see the resulting session. If no music tab is open, use **Open
YouTube Music**, wait for it to load, then reopen the popup to join.

Queue a song from Telegram.

```txt
@xmsc_bot never gonna give you up
```

Start playback.

```txt
/play
```

Only one device can be active in a room. If another device owns it, the popup
shows **Room busy**. Leave the room on that device before choosing **Retry join**;
joining does not replace the existing player.

The default party server is `https://music.ytparty.my.id`. Self-hosted servers are
still supported: enter your own trusted HTTPS server URL when joining, or an
HTTP URL such as `http://localhost:3000` for local development. Saved server URLs
are preserved, including custom ports and paths. While connected, use **Leave
room** before joining another room or changing servers. For connection recovery,
see [setup and support](https://ytparty.my.id/support).

## Screenshots

[![Web room showing Now Playing, song search, and Up next](apps/web-landing/public/web-room.webp)](https://ytparty.my.id/gallery#web-room)

<p align="center">
  <img src="docs/images/app-icon.png" alt="Telegram Music Party icon" width="96" height="96">
</p>

<p align="center">
  <img src="docs/images/screenshot/ext-01.png" alt="Extension screenshot 1" width="360">
  <img src="docs/images/screenshot/ext-02.png" alt="Extension screenshot 2" width="360">
</p>

<p align="center">
  <img src="docs/images/screenshot/ss-01.jpg" alt="Screenshot 1" width="240">
  <img src="docs/images/screenshot/ss-02.jpg" alt="Screenshot 2" width="240">
  <img src="docs/images/screenshot/ss-03.jpg" alt="Screenshot 3" width="240">
  <img src="docs/images/screenshot/ss-04.jpg" alt="Screenshot 4" width="240">
  <img src="docs/images/screenshot/ss-05.jpg" alt="Screenshot 5" width="240">
</p>

## Features

- Browser-based rooms with guest invites, live playback status, song search, and a shared queue
- Host settings for queue size, Play Next, guest request limits, and requester display
- Telegram bot for group commands, inline requests, and room analytics
- Inline search and queue management
- Play, pause, next, previous, volume, mute, and lyrics commands
- Start a song radio with `/radio`
- Reset the queue to the current song plus autoplay with `/refresh`
- Vote-to-skip with `/vote_next`
- Admin room configuration with `/config`
- Room analytics: requests, plays, top songs/artists, listening time
- Extension popup for joining, status, now playing, queue, controls, and leave
- One active player device per room

## Telegram commands

| Command | Description |
|---------|-------------|
| `/start` | Show instructions |
| `/register` | Link the chat or topic to a room |
| `/unregister` | Unlink the room |
| `/play` | Play or resume |
| `/pause` | Pause |
| `/next` | Next track |
| `/prev` | Previous track |
| `/radio` | Start a radio from the current song |
| `/refresh` | Reset the queue to the current song plus autoplay |
| `/vote_next` | Vote to skip |
| `/queue` | Show queue |
| `/search <query>` | Search the current room or topic's catalog and tap a result number to queue it. Use `/search #video <query>` if the room allows video search. |
| `/stats` | Room overview for today (add `week`, `month`, or `all`) |
| `/top` | Top songs, requested songs, or artists (`/top requested week`) |
| `/history` | Recent playbacks in this room |
| `/mystats` | Your request and playback stats in this room |
| `/lyrics` | Show lyrics for the current track |
| `/volume_up` | Increase volume |
| `/volume_down` | Decrease volume |
| `/mute` | Mute |
| `/unmute` | Unmute |
| `/info` | Show room info |
| `/devices` | Show connected devices |
| `/config` | View and edit room settings, including **Search region** and, when web rooms are enabled, web guest request limits |

See [Search regions and local verification](docs/video-search.md#verify-room-search-regions)
for Telegram and web room setup and testing.

## Develop

Requirements:

- Node 22+
- pnpm 10.6+
- PostgreSQL
- Redis

Install dependencies.

```bash
pnpm install
```

Configure the backend.

```bash
cp apps/backend/.env.example apps/backend/.env
pnpm --filter=backend prisma generate
pnpm --filter=backend prisma migrate dev
```

Run everything.

```bash
pnpm dev
```

Build the extension.

```bash
pnpm --filter=extension build
```

Load `apps/extension/dist` as an unpacked extension.

To run the web room against a local backend, set `WEB_ROOMS_ENABLED=true`, configure `WEB_PUBLIC_ORIGIN` and `WEB_SESSION_SECRET`, and set `VITE_PARTY_API_ORIGIN` when starting `apps/web`. See the [web room API and local setup guide](docs/web-room-api.md) for exact origins and commands.

## Scripts

```bash
pnpm --filter=backend dev
pnpm --filter=backend test
pnpm --filter=backend lint
pnpm --filter=backend build

pnpm --filter=extension dev
pnpm --filter=extension test
pnpm --filter=extension lint
pnpm --filter=extension build
```

## Structure

```txt
apps/backend      NestJS, Telegraf, Socket.IO, Prisma, PostgreSQL, Redis
apps/extension    React, Vite, Tailwind, HeroUI, MV3 content scripts
apps/web          React, Vite, daisyUI browser room at room.ytparty.my.id
apps/web-landing  Cloudflare Worker serving ytparty.my.id (landing, gallery, legal, support)
packages          Shared packages placeholder
```

## Website

The public site at `https://ytparty.my.id` is a Cloudflare Worker serving static
assets. The privacy policy and terms are generated from the root `PRIVACY.md` and
`TERMS.md`.

```bash
pnpm --filter=web-landing build           # compile daisyUI CSS and regenerate /privacy + /terms
pnpm --filter=web-landing build:legal     # regenerate /privacy + /terms only
pnpm --filter=web-landing build:privacy   # regenerate /privacy from PRIVACY.md
pnpm --filter=web-landing build:terms     # regenerate /terms from TERMS.md
pnpm --filter=web-landing dev             # run locally
pnpm --filter=web-landing deploy          # deploy to Cloudflare
```

## Release

Version is stored in `VERSION` and mirrored into package manifests and the extension manifest.

```bash
pnpm version:patch
pnpm version:minor
pnpm version:major
```

Publish a release tag.

```bash
git checkout main && git pull
git tag "v$(tr -d '[:space:]' < VERSION)"
git push origin "v$(tr -d '[:space:]' < VERSION)"
```

Release assets:

```txt
ghcr.io/faytranevozter/telegram-music-party:vX.Y.Z
ghcr.io/faytranevozter/telegram-music-party:latest
yt-music-party-extension-vX.Y.Z.zip
```

## Analytics

Song requests and confirmed playback are tracked separately per room. See
[docs/analytics.md](docs/analytics.md) for event definitions, counting rules,
timezone boundaries, attribution limits, and retention.

## Privacy

[Privacy Policy](./PRIVACY.md) for the browser extension. Published at
<https://ytparty.my.id/privacy>.

## Credits

Synced lyrics in the web room come from these projects and services:

- [Better Lyrics](https://betterlyrics.org/) for the lyrics API (including its Portato and Legato sources)
- [Unison](https://unison.betterlyrics.org/), the community lyrics database by Better Lyrics. Its data is under the [Unison Community License](https://github.com/better-lyrics/unison/blob/master/LICENSE-DATA.md), and the web room credits each submitter.
- [LRCLIB](https://lrclib.net/) for line-synced lyrics
- YouTube Music captions and lyrics as a fallback

The lyrics view adapts the [Sustain](https://github.com/better-lyrics/theme-sustain) theme by Better Lyrics, used under the MIT License.

## License

[MIT](./LICENSE.md)
