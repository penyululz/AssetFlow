<div align="center">

# AssetFlow Community

<img src="public/branding/assetflow-v1/app-icon-256.png" alt="AssetFlow" width="112" height="112">

**Keep assets moving. Keep work organised.**

[![Download](https://img.shields.io/badge/Download-Releases-08872B?logo=github&logoColor=white)](https://github.com/penyululz/AssetFlow/releases) [![Version](https://img.shields.io/badge/Version-3.5.0-08872B)](CHANGELOG.md) [![Runs on](https://img.shields.io/badge/Runs_on-Windows_|_Linux_|_Docker-555)](docs/INSTALL.md) [![Works offline](https://img.shields.io/badge/Works-offline-555)](docs/SECURITY.md) [![License](https://img.shields.io/badge/License-MIT-555)](LICENSE)

Website and video tutorial: https://penyululz.github.io

</div>

> [!NOTE]
> The current version is **3.5.0**. Download it from [GitHub Releases](https://github.com/penyululz/AssetFlow/releases/latest), the only place AssetFlow is distributed. The Windows installer is not code-signed yet, so Windows may say "Windows protected your PC": choose **More info → Run anyway**.

AssetFlow Community is a free program for keeping track of equipment, tools and supplies: what each site has, where it is kept, what condition it is in, who has it, what is wrong and who is fixing it. It runs entirely on one computer, with **no server to set up, no account to create and no internet needed**.

<div align="center">
<img src="docs/images/home.png" alt="The Home screen: this week's inspections, what needs attention and the figures for each site" width="820">
</div>

## Features

- **Assets and stock** for each site: tags that follow the product type, serial numbers, photos and documents, custom fields, QR labels, and parts fitted inside other equipment. Fast even with 100,000 items
- **Weekly inspections** with a checklist, preview, submission and review, plus room-by-room **audits** with a scanner
- **Issues and work orders** with priority, due date and each step from report to repair
- **Loans, requests and transfers** between people and sites
- **Purchases, suppliers, warranties and licences**, valuation and replacement budgets
- **Reports** on screen, in **Excel** and as **PDF**, weekly or for any period
- **Start from the spreadsheet you have**: import an Excel or CSV list in its own layout, check it before anything is saved, and undo it if it was wrong
- **Excel in and out**: download the asset list, or fill in a workbook away from the computer and import it
- **Automatic backups**, and an optional **password-locked copy in your own Google Drive** (Windows)
- **Light and dark** themes, keyboard search, and layouts for phone-sized windows
- **Free and open source** (MIT)

## Install

| System | What to do |
|---|---|
| **Windows 10 or 11**, 64-bit | Run the Community setup program, then open **AssetFlow** from the Start menu |
| **Ubuntu 24.04 or Debian 13**, or newer, 64-bit | Download the `.deb` file, `sudo apt install ./assetflow-community_*.deb`, then run `assetflow` |
| **Docker on Linux** | Download the image and `assetflow-docker.sh`, `docker load -i assetflow-community-docker_*.tar.gz`, then run `bash assetflow-docker.sh` |

All the files are in [Releases](https://github.com/penyululz/AssetFlow/releases/latest). On Linux and Docker, AssetFlow opens in your own browser. You can also [build it from source](docs/DEVELOPMENT.md).

Then add your first site and choose **Add asset**. Nothing else to install. See [Install](docs/INSTALL.md) for updating, backing up and moving computers, and [what's new](CHANGELOG.md).

## Editions

| | Community | Professional |
|---|---|---|
| Price and source | Free, open source (MIT) | Paid, private source |
| Assets, stock, inspections, maintenance, loans, purchases, reports, backups | Yes | Yes |
| People | One person on one computer | A team, each with their own sign-in and permissions |
| Hosting | None needed | Self-hosted on Windows, Linux or Docker |

This repository is Community. It is complete on its own and has no locked features.

## FAQ

<details>
<summary><b>Does it need the internet or a server?</b></summary>

<br>

No. Opening AssetFlow starts its own small database and the application on your computer only, and closing it stops both. Nothing listens on the network. The one optional exception is the Google Drive backup below.

</details>

<details>
<summary><b>Where are my records, and how are they backed up?</b></summary>

<br>

On Windows they are in your own profile, `%LOCALAPPDATA%\AssetManagement`. Every day, while AssetFlow is open, it makes a backup by itself in `Documents\Asset Management backups\Automatic` and keeps the newest 14; both can be changed under **Settings → Backups**. You can also make one any time with **File → Back up the records…**, and check one or put it back with **File → Test or restore a backup…**. [Install](docs/INSTALL.md#what-differs-on-linux-and-docker) says what differs on Linux and Docker.

</details>

<details>
<summary><b>How do Google Drive backups work?</b></summary>

<br>

On Windows, under **Settings → Backups → Set up Google Drive**, each computer signs in with its own Google account and chooses a backup password. Each backup is locked with that password before it leaves the computer, so nobody can open the copies without it, Google included. AssetFlow can only see the files it put there. The one-time setup is in [Google Drive](docs/GOOGLE-DRIVE.md).

</details>

<details>
<summary><b>Will it run on an older computer?</b></summary>

<br>

It is made to. There is one small window, one small database and nothing left running when you close it. On computers with 8 GB of memory or less, the database uses less by itself.

</details>

<details>
<summary><b>Does AssetFlow collect data?</b></summary>

<br>

No. There is no telemetry, no analytics and no update check. Nothing leaves your computer unless you link a Google account for backups.

</details>

## Documentation

| For | Read |
|---|---|
| What changed in each version | [Changelog](CHANGELOG.md) |
| Using it day to day | [User guide](docs/USER-GUIDE.md) |
| Installing, updating, backing up, moving computers | [Install](docs/INSTALL.md) |
| Google Drive backups and the one-time setup | [Google Drive](docs/GOOGLE-DRIVE.md) |
| How it is built and kept safe | [Architecture](docs/ARCHITECTURE.md) · [Security](docs/SECURITY.md) |
| Building from source and testing | [Development](docs/DEVELOPMENT.md) |

## Contributing

Bug reports and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) covers how to contribute, and [Development](docs/DEVELOPMENT.md) how to build and test it. Under the hood: Electron, Next.js and React, PostgreSQL 17, TypeScript, tested with Vitest and Playwright.

## Credits

[Electron](https://www.electronjs.org/) · [Next.js](https://nextjs.org/) · [PostgreSQL](https://www.postgresql.org/) · [Drizzle ORM](https://orm.drizzle.team/) · [ExcelJS](https://github.com/exceljs/exceljs) · [PDFKit](https://pdfkit.org/) · [Mona Sans](https://github.com/github/mona-sans) (SIL Open Font Licence)

## Legal

AssetFlow Community is released under the [MIT licence](LICENSE). Bundled programs keep their own licences: Node.js (MIT), PostgreSQL (PostgreSQL Licence), Electron (MIT). It is provided as it is, without warranty: keep backups of your records.

<div align="center">
<br>

**AssetFlow** · *Keep assets moving. Keep work organised.*

</div>
