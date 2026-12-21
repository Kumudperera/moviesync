# MovieSync

MovieSync lets two people watch the same movie on their Macs, with play, pause, and seeking kept in sync. Each person has their own copy of the movie. MovieSync does not stream or upload the video.

To host it yourself, you run a small server and build a Mac app that connects to it. The server passes playback updates between the two viewers. VLC is included in the app, so anyone you share your installer with only needs MovieSync and their movie file.

This guide takes you from a fresh checkout to your first movie night.

## What you need

- **A Mac to build the app**, with Node.js 22.9 or newer, npm, and Git installed. The desktop app supports macOS 13 Ventura or newer. There are separate builds for Apple Silicon and Intel Macs.
- **Somewhere to run the server.** A Linux server with Docker or Node.js 22+ works, as does a hosting service such as Railway. The server does not need macOS.
- **A domain with HTTPS** if people will connect from different computers. Your hosting provider can supply this, or you can use your own domain and a reverse proxy, as described below.
- **The same movie file on both Macs.** Different releases can have different timings, even when they are the same film.

You do not need a database, shared movie storage, or a separate VLC installation for the packaged app. The first build needs internet access to download dependencies and VLC.

## 1. Get the source code

Clone this repository, or download and extract it. Open Terminal in the project folder. Run the commands in this guide from that folder unless a step says otherwise.

On the Mac where you will build the app, install the dependencies:

```sh
npm ci
```

If your server is a separate machine, put a copy of the repository there too.

## 2. Create a private secret

The server and both apps use the same secret to connect. Generate one on your Mac:

```sh
openssl rand -hex 32
```

Save the result somewhere private. You will use it for `ROOM_SECRET` on the server and `secret` in the app configuration. Use the same value in both places.

## 3. Run your server

Choose one of the following options. You only need one server for both viewers.

### Option A: Docker on your own server

On the server, copy the example environment file:

```sh
cp .env.example .env
```

If you already have a `.env` file, edit it instead of replacing it. Set `ROOM_SECRET` to the value you generated and keep `PORT=3000`:

```dotenv
ROOM_SECRET=paste-your-generated-secret-here
PORT=3000
```

The other values in the example file are for local development and can stay as they are.

Build and start the server:

```sh
docker build -t moviesync-relay .
docker run -d --name moviesync-relay --restart unless-stopped \
  --env-file .env \
  -p 127.0.0.1:3000:3000 \
  moviesync-relay
```

This makes the server available on port 3000 to the host machine. The reverse proxy in the next step will provide public access over HTTPS.

Check that it is running:

```sh
curl http://localhost:3000/health
```

You should see `{"ok":true}`. To read the server logs, run `docker logs moviesync-relay`.

### Option B: Node.js on your own server

On a server with Node.js 22 or newer, install only the server dependencies:

```sh
npm ci --omit=dev --ignore-scripts
cp .env.example .env
```

If `.env` already exists, keep it and edit it. Replace `ROOM_SECRET` with your generated secret, keep `PORT=3000`, then start the server:

```sh
npm start
```

Leave it running and check `http://localhost:3000/health` from another terminal on that server. You should see `{"ok":true}`.

For ongoing use, run `npm start` under a service manager such as systemd so it stays running after you disconnect and starts again after a reboot. The service's working directory should be the project folder so it can load `.env`.

### Make your server reachable over HTTPS

For either of the options above, point a domain such as `moviesync.example.com` at your server. Put an HTTPS reverse proxy in front of port 3000. It must forward WebSocket connections at `/ws` as well as normal requests to `/health`.

For example, if you use Caddy installed directly on the same host, a Caddyfile can contain:

```caddyfile
moviesync.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

Replace the example domain with your own. For this setup, the domain must resolve to your server and ports 80 and 443 must be reachable. Keep port 3000 private; public traffic should go through the proxy. If your proxy runs in a container, use its Docker network to reach the relay rather than the host's loopback address.

Once HTTPS is working, check the public address:

```sh
curl https://moviesync.example.com/health
```

It should return `{"ok":true}`. Your app's server address will be `wss://moviesync.example.com`. The `wss://` prefix means the playback connection is encrypted. The app requires it for all connections except localhost.

### Option C: Railway

If you prefer a managed host, deploy this repository as a Railway service. The included `railway.json` and `Dockerfile` provide the build, start command, and health check.

Set `ROOM_SECRET` in the service's environment variables to your generated secret, then generate a public domain. Check `https://YOUR-SERVICE.up.railway.app/health` for `{"ok":true}`. Your app's server address will be `wss://YOUR-SERVICE.up.railway.app`.

For every hosting option, run **one server instance**. Rooms live in memory, so multiple replicas will not share playback state. Restarting the server clears that state; no database or volume is needed.

## 4. Tell the Mac app where to connect

Back on your build Mac, create your private app configuration:

```sh
cp client.config.example.json client.config.json
```

Edit `client.config.json` with your server address and secret:

```json
{
  "server": "wss://moviesync.example.com",
  "room": "movie-night",
  "secret": "paste-your-generated-secret-here"
}
```

Replace the example address with your own domain or Railway address. The secret must match the server's `ROOM_SECRET` exactly. It must be between 16 and 512 characters; the generated value from step 2 works.

You can keep `movie-night` as the room name. Both viewers must use the same room, and each room holds two people. Room names can contain 1–64 letters, numbers, underscores, or hyphens.

The configuration is built into the installer. People using your app do not need to enter a server address or secret. Both `client.config.json` and `.env` are ignored by Git; keep them private.

## 5. Build and install the Mac app

For Apple Silicon Macs (M1 or newer), run:

```sh
npm run dist:mac
```

For Intel Macs, run:

```sh
npm run dist:mac:intel
```

The build downloads VLC from VideoLAN, checks its checksum and code signature, and includes it in the app. Allow a few minutes for the first build.

Your installer and a ZIP archive appear in `dist/`. For version 0.2.0, the Apple Silicon installer is `MovieSync-0.2.0-arm64.dmg`; the Intel installer ends in `-x64.dmg`.

Open the DMG, drag **MovieSync** into **Applications**, then launch it from there. Share the matching installer with your viewing partner. If you both have the same type of Mac, you can use the same installer.

These builds use local ad hoc signing and are not Apple-notarized by default. If macOS blocks the app, follow the steps in [INSTALLATION.md](INSTALLATION.md), which you can also share with your partner.

Keep the installers private too: they contain your connection secret, and someone with a copy can extract it. If you change the server address or secret later, rebuild the app and install the updated copy on both Macs.

## 6. Start a movie night

1. Open MovieSync and click **Add movies**. This opens `~/Movies/moviesync` in Finder.
2. Put your movie in that folder. Your partner should put the same file in that folder on their Mac.
3. Select the movie and click **Watch together** on both Macs.
4. Wait for **You’re both here**, then use VLC's play, pause, and seek controls normally.
5. Click **Leave movie night** when you are done. Quitting MovieSync also closes its player.

Movies can be in subfolders inside `~/Movies/moviesync`. The app remembers your last selection and refreshes the list when you return from Finder. If it warns that the file size or duration differs, check that both of you have the same release.

## If something does not work

| What you see | What to check |
| --- | --- |
| The server exits immediately | Make sure `ROOM_SECRET` is set and has at least 16 characters. For a Node.js server, run it from the folder containing `.env`. |
| The public health check fails | Check the server logs, domain, HTTPS certificate, and proxy settings. Confirm that the local health check works first. |
| The app cannot connect, but the health check works | Make sure the proxy forwards WebSocket upgrades at `/ws`. Check that the app was built with the right address and secret. |
| Watch is unavailable | Make sure you built a regular release with a valid `client.config.json`. A preview build cannot connect. When running from source, VLC must also be installed. |
| Only one viewer joins | Check that both apps use the same server, room, and secret, and that nobody else is already in the room. |
| macOS will not open the app | Follow [INSTALLATION.md](INSTALLATION.md). |

## Run from source or work on the app

For a local setup, run the server on your Mac using the Node.js instructions above. In `client.config.json`, use `ws://localhost:3000` as the server address and the same secret as your local `.env`.

Install VLC at `/Applications/VLC.app`, then open another terminal in the project folder and run:

```sh
npm run desktop
```

Running from source uses the separate VLC installation. Packaged builds include their own copy. A localhost address only works on the machine running the server; use your public `wss://` address for watching across two Macs.

### Running from source on Windows

The desktop app and the `npm run watch` command also run from source on Windows 10 and 11. There is no Windows installer yet, so each person needs Node.js 22.9 or newer, a copy of this repository, and the same `client.config.json`.

1. Install [VLC](https://www.videolan.org/vlc/) with its standard installer. MovieSync looks for it in `C:\Program Files\VideoLAN\VLC`. If it is somewhere else, set `MOVIESYNC_VLC_APP` to its `vlc.exe` or to the folder that contains it.
2. In PowerShell, from the project folder, run `npm ci`, then `Copy-Item client.config.example.json client.config.json` and edit it as described in step 4.
3. Run `npm run desktop`. **Add movies** opens your `Videos\moviesync` folder in File Explorer, which is where Windows keeps the movie library. Macs use `~/Movies/moviesync`.

A Mac and a Windows PC can watch together as long as both use the same server, room, and secret. The symlink checks in `npm test` are skipped on Windows unless Developer Mode is on, because Windows normally doesn't let regular users create symlinks.

To build a UI preview before your server is ready, run `npm run preview:mac`. It includes VLC but has no connection credentials, so **Watch together** is disabled.

Useful checks when changing the code:

```sh
npm test
npm run check
npm run test:desktop
npm run test:desktop:vlc
```

The desktop playback check requires VLC and `ffmpeg`. It creates a temporary test movie, opens two players, checks synchronization, and removes the movie afterward. It does not open your existing movies. Screenshots go into the ignored `artifacts/` folder.

For custom builds, `MOVIESYNC_CLIENT_CONFIG` selects a different configuration file and `MOVIESYNC_VLC_APP` selects a VLC bundle. Installed apps always use their embedded configuration and bundled VLC.

VLC's notices, license text, and source links are included with the app. If you redistribute a build, review [the VLC notices](desktop/third-party/VLC-NOTICES.txt) for the matching source and license requirements.
