# Railway operations

Run these commands from the MovieSync project folder with the Railway CLI
linked to the intended project, environment, and service. Check the target first:

```sh
railway status
```

## View the persistent volume

List the configured volumes and their mount paths:

```sh
railway volume list --json
```

List files in the mounted room-storage directory:

```sh
railway ssh -- ls -lah /data
```

View the saved room settings:

```sh
railway ssh -- cat /data/rooms.json
```

`/data/rooms.json` contains room names, salts, and password hashes. It does not
contain readable passwords. The readable passwords saved on your local machine
are in `room-passwords.local.json`, which is gitignored. Keep that file private;
Git ignore rules do not encrypt its contents.

To list just room names without displaying hashes:

```sh
railway ssh -- node src/rooms-cli.js list
```

## Configure and manage permanent rooms

For independent rooms with separate passwords, attach a Railway Volume at `/data`
and set `ROOMS_FILE=/data/rooms.json`. This enables a persistent room registry;
playback stays in memory. Run one service instance. Do not commit the live file.

For the first deployment only, set `INITIAL_ROOM` to your existing room name.
The server seeds that room using the existing `ROOM_SECRET`, storing a salted
scrypt hash. An existing registry is never replaced or re-seeded, including after
room deletion. Keep `ROOM_SECRET` for connection checks from older apps for that
original room. New rooms require the updated app for connection setup.
Railway volumes mount as root. Give the existing Node user ownership of the
volume once with `railway ssh -- chown 1000:1000 /data`; the relay continues
running as the non-root `node` user. The CLI drops to that user under Railway
SSH so registry files keep the correct ownership.

With the Railway CLI linked to your service:

```sh
railway ssh -- node src/rooms-cli.js list
railway ssh -- node src/rooms-cli.js add friends-night
railway ssh -- node src/rooms-cli.js password friends-night
railway ssh -- node src/rooms-cli.js delete friends-night
```

Adding a room or changing its password generates a strong password and prints
it once with an invite code (when `RAILWAY_PUBLIC_DOMAIN` is available). Share the
invite privately. Room names are unique and accept 1–64 letters, numbers,
underscores, or hyphens. Each room still holds two viewers. The app’s **Room name** dropdown loads the current names from the server.
Room names are discoverable before connecting; password hashes stay private.
Changes apply to new
connections immediately, without restarting; existing viewers stay connected
until they leave or the relay restarts.

Back up `/data/rooms.json` privately. It contains password hashes. A failed or
concurrent edit leaves the original file intact. If an interrupted CLI command
leaves `/data/rooms.json.lock`, confirm no other room-management command is
running before removing that lock directory. Do not remove the registry to fix
an error: the server deliberately fails on invalid JSON rather than losing rooms.

For local use, set `ROOMS_FILE=./data/rooms.json`; the same CLI commands work with
`node src/rooms-cli.js`. `rooms.example.json` documents the empty file format.

## Deploy server changes

```sh
railway up --detach
```

This uploads the local project and starts deployment. It does not wait for the
service to become healthy. Check deployment status afterward:

```sh
railway deployment list --limit 1 --json
```

Files on the attached `/data` volume survive deployments and restarts. Active
playback state stays in memory and resets when the server restarts. Desktop UI
changes require restarting the development app or rebuilding its installer;
deploying the Railway server does not update installed desktop apps.
