# MovieSync

A private movie-night app for two Macs. Each person installs **MovieSync only**, adds the same movie to `~/Movies/moviesync`, selects it, and clicks **Watch together**. VLC is included inside the app. No server settings, secrets, invitations, or Terminal commands appear in the client.

The client is preconfigured when you build it. The separate, lightweight Railway service passes timing messages; movies and audio stay on each Mac.

## Deploy your server

1. Deploy this repository as a Railway service. `railway.json` selects the Dockerfile, `/health`, and the start command.
2. Set `ROOM_SECRET` to a long random value, for example one generated with `openssl rand -hex 32`.
3. Generate a public domain. Keep the service at **one replica**, since rooms are in memory.
4. Visit `https://YOUR-SERVICE.up.railway.app/health` to check that it returns `{"ok":true}`.

The server uses Node and one runtime dependency, `ws`. Its Docker image installs production dependencies only and copies only `src` and package metadata. Electron, VLC, local secrets, and desktop assets do not go into the server image. No database, video storage, or TCP proxy is needed. It binds to Railway's `PORT` on `0.0.0.0`.

## Build your private client

On your development Mac, use Node.js 22.9+, then:

```sh
npm ci
cp client.config.example.json client.config.json
```

Edit **your private `client.config.json`**:

```json
{
  "server": "wss://YOUR-SERVICE.up.railway.app",
  "room": "movie-night",
  "secret": "THE_SAME_ROOM_SECRET_SET_ON_RAILWAY"
}
```

Then build:

```sh
npm run dist:mac
```

Give your partner `dist/MovieSync-0.2.0-arm64.dmg`. Both of you can use the same installer. Open it and drag MovieSync into Applications. A ZIP is also produced. This build is for Apple Silicon Macs; for Intel, run `npm run dist:mac:intel`.

`client.config.json` is ignored by Git. The build embeds its validated contents in the app's resources and bundles the full VLC app. It downloads official VLC 3.0.24 from VideoLAN, verifies its SHA-256 checksum and code signature, and caches it in a temporary build cache. VLC's original signature is preserved. It refuses missing or placeholder connection settings. Neither the server address nor secret crosses into the UI, and the installed app cannot be redirected through environment variables or UI requests. No `.env` or saved connection settings are needed on either recipient's Mac.

Keep the installer private: credentials embedded in an app can be extracted by someone who possesses it. If you rotate the Railway secret or change its domain, rebuild and replace the app on both Macs.

You can set `MOVIESYNC_CLIENT_CONFIG` to use a different private build configuration and `MOVIESYNC_VLC_APP` to choose the VLC bundle to package. Only development/build tools read these overrides; installed clients use their embedded configuration and bundled VLC.

## Use the app

1. Click **Add movies** to open `~/Movies/moviesync`, then put your movie there. Your partner needs the same release in their own folder.
2. Select the movie and click **Watch together**.
3. Wait for **You’re both here**, then use the movie player's play/pause/seek controls normally.
4. Click **Leave movie night** to close your player. Closing MovieSync also leaves and closes its player.

The app remembers your last movie. It refreshes the movie list when you return from Finder. Nested movie folders work; paths and symlinks pointing outside the dedicated folder are rejected. File-size or duration mismatches show a simple warning.

## Preview before Railway is ready

```sh
npm run desktop      # source development; uses private config or local .env
npm run preview:mac  # builds a clearly named UI preview with VLC included
```

The preview contains no connection credentials. It opens the simplified UI with Watch disabled and cannot connect. It is for reviewing the app, not sharing as a working release. Once your Railway service is ready, fill in the private configuration and use `npm run dist:mac`.

The `.app` is built and signed in a temporary directory, then exported as DMG/ZIP archives. This avoids File Provider-managed Documents folders adding metadata that breaks signing on loose app bundles. Install from the DMG into Applications.

Builds use local ad hoc signing by default. For smoother installation of downloaded copies, a release still needs Developer ID signing and Apple notarization. Override the signing identity and provide notarization credentials through your build environment; see [Apple's distribution guide](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution/).

VLC's application, credits, notices, license text, and upstream source links are preserved/included. When redistributing a packaged build, provide the matching VLC and dependency sources as required by its license; see `desktop/third-party/VLC-NOTICES.txt`. MovieSync controls VLC as a separate process over loopback HTTP.

## Development checks

```sh
npm test
npm run check
npm run test:desktop
npm run test:desktop:vlc
```

The last command opens two players using a generated test movie, verifies joining with no setup, checks play/pause/seek sync, and leaves. It requires `ffmpeg`, uses a temporary profile and test configuration, and deletes its generated movie afterward. Existing movies are never opened by tests. Screenshots are written to ignored `artifacts/`.

For a packaged integration test, build with an explicit localhost test configuration and pass the extracted app's executable in `MOVIESYNC_APP_BINARY`. Packaged tests only accept a localhost test build; they never connect to your actual deployed room.

## Existing CLI and rollback

The CLI and server still work for development:

```sh
cp .env.example .env  # fresh checkout only; set ROOM_SECRET
npm start
npm run watch -- --file "movie.mkv"
```

The pre-Electron CLI checkpoint is Git commit **`2d5564c`**. To use it without disturbing current changes:

```sh
git worktree add ../moviesync-cli 2d5564c
cd ../moviesync-cli
npm ci
```

Copy your local `.env` privately into that checkout if needed; secrets are absent from the commit.
