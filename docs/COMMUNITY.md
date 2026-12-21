# Community installation and recovery

Community runs on one computer. The browser address is local to that machine. Never put a reverse proxy, port forward or tunnel in front of it. This edition assumes one trusted operating-system user. Avoid running it on a shared server.

## Protect your records

Use the File menu to make a backup before changing versions. Copy the backup to a different device and verify that you can restore it in a separate test workspace. Keep any backup password separately. Never replace the live database by copying files while the program is running. A workspace that has been migrated to a shared service needs its original edition for recovery.

| Environment | Default data location |
| --- | --- |
| Windows | `%LOCALAPPDATA%\AssetManagement` with automatic backups under Documents |
| Linux | `$XDG_DATA_HOME/assetflow` or `~/.local/share/assetflow` |
| Native Linux container | `$XDG_DATA_HOME/assetflow-container/assetflow` or `~/.local/share/assetflow-container/assetflow` on the host |

Linux keeps backups under the data directory by default. Store a second copy off the machine. Stop the program before moving the data directory. Do not use a real workspace in development.

## Build from source

Use a clean checkout with no environment files, keys or records. Use Node 26.15.0 and npm 12.2.3. Run the tests in the README first. Verify every downloaded tool against its official checksum.

### Windows x64

Provision the portable Node distribution with npm and its licence under `.tools/node` and PostgreSQL 17 with the pg_trgm extension and licence files under `.tools/pgsql`. Use the pinned Node on PATH. From PowerShell in the repository root, run

```powershell
npm ci
npm --prefix desktop ci
node --import tsx scripts/package.ts
node scripts/check-windows-stage.mjs
npm --prefix desktop run dist
```

Look under `dist/installer` for the NSIS setup file. A stage or unpacked folder is an intermediate build. Verify signing and test the installer on a disposable Windows machine before distribution.

### Linux amd64 and Docker

On an Ubuntu 24.04 x86-64 build machine install build-essential, bison, flex, perl, pkg-config, python3, openssl, ca-certificates, bzip2, xz-utils, dpkg-dev and zlib1g-dev. Put the official Node Linux x64 archive and PostgreSQL source archive under `packaging/inputs`. The build checks the versions and SHA-256 hashes in `packaging/linux/versions.env`.

```sh
bash packaging/local/build.sh --verify-inputs
bash packaging/local/build.sh --package
docker build -f packaging/local/Dockerfile -t assetflow-community:3.4.0-beta.1 dist/stage/app
bash packaging/local/docker-desktop.sh
```

The Debian package is under `dist/`. Docker uses the native Linux network namespace so the browser can reach the application's loopback listener. The launcher publishes no ports, runs under your user ID, drops capabilities and mounts a private data directory. Use the foreground launcher on a single-user Linux computer only. Docker Desktop and remote Docker contexts are unsupported. Use a local Unix socket. The launcher provides a temporary account entry so PostgreSQL can identify your user without exposing host accounts. Type `stop` and press Enter to close the workspace. The Debian package and Docker image are separate installations with separate data folders.
