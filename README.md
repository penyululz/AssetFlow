# AssetFlow Community

AssetFlow is an offline asset register for one person on one computer. Track equipment and stock, record handouts and returns, schedule maintenance, complete inspections and export reports. Back up before upgrading.

**3.4.0-beta.1** is a development build. The latest published installer and release notes are on [GitHub Releases](https://github.com/penyululz/AssetFlow/releases). Use test data until you have verified restore on a separate machine.

Community has no online workspace, shared login, self-hosting service or remote client. The optional Google Drive backup integration transfers backup files only when linked. Keep it disconnected for offline use. A Linux container runs the same single-user workspace on the local computer.

## Get started

| Platform | How to start |
| --- | --- |
| Windows x64 | Run the Community setup executable from a verified release, then open AssetFlow from Start. Closing the application stops the workspace. |
| Linux amd64 | Install the local Community Debian package with `sudo apt install ./assetflow-community_*.deb`. Run `assetflow` as your regular user. Open the printed loopback address and keep the terminal open. |
| Docker on native Linux | Load or build the Community image and run `bash packaging/local/docker-desktop.sh` as your regular user. Use only the printed local address. |

See [installation, storage and build instructions](docs/COMMUNITY.md) for build prerequisites, backup locations and checks. The platform table describes the beta targets. Availability depends on the release assets.

## Development

Use the Node version in `.node-version` and the npm version in `package.json`. Run `npm ci` and `npm --prefix desktop ci` before testing.

| Command | Purpose |
| --- | --- |
| `npm run test:unit` | Fast local feedback without a database |
| `npm run test:changed` | Tests related to changes in this Git checkout |
| `npm run test:api` | Database and API tests using a temporary PostgreSQL cluster |
| `npm test` | All unit and API tests |
| `npm run typecheck` | TypeScript checks |
| `npm run test:e2e` | Browser tests with Playwright |

For database tests, set `LR3_PG_BIN` to the PostgreSQL 17 bin directory and `AM_TOOLS_DIR` to the folder containing `node` and `pgsql`. The test runner creates a private temporary database cluster and stops it at the end of the run. Keep test credentials and data separate from your installed workspace.

[MIT licence](LICENSE)
