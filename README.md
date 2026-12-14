# MovieSync

Watch the same local movie together in VLC on two Macs. Play, pause, and seek in either VLC window; a small WebSocket relay keeps both copies in sync. Video and audio stay on your Macs.

Requires **macOS, Node.js 22.9+ and VLC 3** installed at `/Applications/VLC.app`. VLC 4 is not yet verified. Both viewers need the same movie release. No browser player or mpv adapter is included.

## Quick start

On both Macs, copy this project and install its dependency:

```sh
npm install
cp .env.example .env
```

This workspace already has a local `.env` with a random secret, so you can run the local trial immediately. For a fresh copy, generate a secret once and put the **same value** in `ROOM_SECRET` in both `.env` files and on the relay:

```sh
openssl rand -hex 32
```

For a local trial, run the relay in one terminal:

```sh
npm start
```

On each Mac, place the movie in the dedicated folder **`~/Movies/moviesync`** (Finder → Home → Movies → moviesync). The launcher creates this folder if needed. You can also create it before copying your movies:

```sh
mkdir -p ~/Movies/moviesync
```

Then launch a viewer in another terminal using its filename:

Filenames and subfolder paths resolve inside `~/Movies/moviesync`. Absolute paths inside that folder also work; paths and symlinks pointing outside it are rejected. MovieSync does not move existing movie files.

```sh
npm run watch -- --file "movie.mkv" --room movie-night
```

For two viewers on different networks, deploy the relay to Railway below, then run this on **each Mac**, with the same movie release in that Mac's `~/Movies/moviesync` folder:

```sh
npm run watch -- --file "movie.mkv" --room movie-night --server wss://YOUR-SERVICE.up.railway.app
```

VLC opens paused in a dedicated instance. Once the terminal says both viewers are connected, press play in either VLC. Use VLC normally for pause and seek. `Ctrl+C` leaves the room and closes the VLC instance MovieSync launched. Closing that VLC window also ends its agent. The movie continues locally if the relay temporarily disconnects; rejoining restores the relay's current position.

No inbound firewall rules or port forwarding are needed on either Mac. Remote relay connections require `wss://`. Local development uses `ws://localhost:3000`.

## Railway

1. Push this project to your GitHub repository, then create a Railway service from that repository.
2. Set `ROOM_SECRET` to your generated secret in the service's variables.
3. Generate a public domain in the service's Networking settings.
4. Use that domain with `wss://` in the viewer command on both Macs.

`railway.json` sets `npm start` and `/health`. The server listens on Railway's `PORT` on `0.0.0.0`. Use **one replica**: room state is in memory. Deployments/restarts clear rooms; the first viewer to rejoin establishes a new state. No TCP proxy or database is required for this WebSocket relay.

Reference: [Railway WebSocket deployment guide](https://railway.com/guides/socketio) and [health checks](https://docs.railway.com/deployments/healthchecks).

## Configuration

| Setting | Purpose |
| --- | --- |
| `ROOM_SECRET` | Required relay/agent secret, at least 16 characters |
| `PORT` | Relay port, defaults to `3000` |
| `MOVIESYNC_SERVER` | Agent default server, defaults to `ws://localhost:3000` |
| `MOVIESYNC_ROOM` | Default room code |
| `--file` | Required filename relative to `~/Movies/moviesync`; subfolders allowed |
| `--room` | Overrides default room, up to 64 letters, numbers, `_` or `-` |
| `--server` | Overrides default server URL |
| `--vlc` | Custom path to the VLC executable |

Both commands load `.env` from the current directory. Existing environment variables take precedence. Keep the secret out of your repository; `.env` is ignored. Share it with your viewing partner privately. Anyone with the secret and room code can control that room. Room codes separate sessions; each room allows two viewers.

## How sync works

- The first viewer seeds the room; later viewers apply its current state.
- The agent polls VLC every 300ms and detects play/pause changes and position jumps over 1.5 seconds.
- Controls carry the last observed room revision. If controls overlap, the first accepted update wins and the other viewer resyncs.
- Timestamped ping/pong estimates the server clock offset. Room snapshots arrive every two seconds.
- Drift over one second triggers a seek. Drift between 0.2 and 1 second nudges the playback rate to 0.97 or 1.03; it returns to 1 when aligned.
- A one-second suppression window and serialized VLC commands prevent feedback loops. Controls during this settling window can be overridden; wait a moment after a remote seek before seeking again.
- File size and duration mismatches warn both viewers. This is a heuristic, not a content hash: matching values do not guarantee identical cuts.
- Disconnected clients retry with exponential backoff. Empty rooms expire after 30 minutes. A newly created room starts from the first joining viewer's state.

The VLC adapter uses loopback HTTP, a random password and a dynamically chosen port. Its commands follow [VLC's HTTP interface documentation](https://github.com/videolan/vlc/blob/master/share/lua/http/requests/README.txt). Use a single movie per session; restart the agent to switch files. Playback speed is managed by MovieSync and returns to 1 on disconnect. Volume, subtitles and fullscreen stay local.

## Development

```sh
npm test
npm run check
npm run watch -- --help
```

Tests cover authentication, room isolation, two-viewer limits, control ordering, rejoin state, mismatch warnings, clock offset, drift correction and echo suppression. Automated tests use simulated players and a real local WebSocket relay.

Optional real VLC integration test (opens two VLC windows; requires `ffmpeg`):

```sh
npm run test:vlc
```

This generates a temporary synthetic clip, checks play/pause/seek synchronization between two VLC instances through the relay, then closes both and removes the clip. It does not open your movies.
