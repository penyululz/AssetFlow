<div align="center">

# AssetFlow

<img src="public/branding/assetflow-v1/app-icon-256.png" alt="AssetFlow" width="112" height="112">

**Keep assets moving. Keep work organised.**

[![Download](https://img.shields.io/badge/Download-Windows_installer-08872B?logo=windows&logoColor=white)](https://github.com/penyululz/AssetFlow/releases/download/v3.2.0/AssetFlow-Setup-3.2.0.exe) [![Version](https://img.shields.io/github/v/release/penyululz/AssetFlow?color=08872B&label=Version&cacheSeconds=3600)](https://github.com/penyululz/AssetFlow/releases/latest) [![Downloads](https://img.shields.io/github/downloads/penyululz/AssetFlow/total?color=08872B&label=Downloads&cacheSeconds=3600)](https://github.com/penyululz/AssetFlow/releases) [![Works offline](https://img.shields.io/badge/Works-offline-555)](docs/SECURITY.md) [![License](https://img.shields.io/badge/License-MIT-555)](LICENSE)

</div>

> [!NOTE]
> AssetFlow is only distributed through this repository's [GitHub Releases](https://github.com/penyululz/AssetFlow/releases). The installer is not code-signed yet, so Windows may say "Windows protected your PC": choose **More info → Run anyway**.

AssetFlow is a free Windows desktop program for keeping track of lab equipment, tools and supplies: what each site has, where it is kept, what condition it is in, what was checked this week, what is wrong and who is fixing it. It runs entirely on one computer, with **no server to set up, no account to create and no internet needed**.

<div align="center">
<img src="docs/screenshots/2026-12-14-simplify/sidebar-steps-desktop-1280-light.png" alt="The Inventory screen, with the menu laid out as numbered steps of the work" width="820">
</div>

## Features

- **Inventory** per site: asset tags that follow the product type (`L1-PC-001`, `L1-LP-001`), serial numbers, custom fields, where each thing is kept, and parts fitted inside other equipment. Fast even with 100,000 items
- **Weekly inspection** with a checklist, preview, submission and review; untouched items carry their last result, clearly marked
- **Issues and work orders** with priority, owner, due date and status, plus a **Needs maintenance** page
- **Reports** on screen, in **Excel** and as **PDF**, weekly or for any period
- **Excel in and out**: fill in a workbook away from the computer, then import it
- **Automatic daily backups**, and an optional **password-locked copy in your own Google Drive**
- **Stock, transfers, check-outs, licences, purchase requests, tickets**, saved views and bulk actions
- **Light and dark** themes, a settable **time zone**, and a menu laid out as the steps of the work
- **Free and open source** (MIT)

## Install

1. Download and run the [**AssetFlow 3.2.0 installer**](https://github.com/penyululz/AssetFlow/releases/download/v3.2.0/AssetFlow-Setup-3.2.0.exe). Windows asks once for an administrator, to put it in Program Files.
2. Open **AssetFlow** from the Start menu. The first start takes a minute or two.
3. Add your first site, then **Add item**.

Nothing else to install. AssetFlow needs Windows 10 or 11, 64-bit. See [what's new in 3.2.0](CHANGELOG.md#320--14-december-2026) and [older versions](https://github.com/penyululz/AssetFlow/releases).

## FAQ

<details>
<summary><b>Does it need the internet or a server?</b></summary>

<br>

No. Opening AssetFlow starts its own small database and the application on your computer only, and closing the window stops both. Nothing listens on the network, and the window refuses to load anything from the internet. The one optional exception is the Google Drive backup below.

</details>

<details>
<summary><b>Where are my records, and how are they backed up?</b></summary>

<br>

Your records are in your own Windows profile, `%LOCALAPPDATA%\AssetManagement`. Every day, while AssetFlow is open, it makes a backup by itself in `Documents\Asset Management backups\Automatic` and keeps the newest 14. You can also make one any time with **File → Back up the records…**, to any folder or USB drive, and put one back with **File → Put a backup back…**.

</details>

<details>
<summary><b>How do Google Drive backups work?</b></summary>

<br>

Under **Settings → Google Drive backups**, each computer signs in with its own Google account, personal Gmail or work, and chooses a backup password. Each day's backup is then locked with that password and put in the folder **AssetFlow backups** in that Drive (the newest 14 are kept). Nobody can open the copies without the password, Google included, and AssetFlow can only see the files it put there. To get one back: download it, choose **File → Unlock a Drive backup…**, then **File → Put a backup back…**. The one-time Google setup is in [docs/GOOGLE-DRIVE.md](docs/GOOGLE-DRIVE.md).

</details>

<details>
<summary><b>Can other people work on it?</b></summary>

<br>

AssetFlow is one program on one computer. Other people are given what it produces: the week's report and period reports as Excel or PDF, or a workbook to fill in and send back for importing. To move everything to another computer, make a backup and put it back there.

</details>

<details>
<summary><b>Why does Windows warn me about the installer?</b></summary>

<br>

The installer is not code-signed yet, so Windows SmartScreen does not recognise it and asks you to confirm. Choose **More info → Run anyway**. Only download it from this repository's Releases.

</details>

<details>
<summary><b>Does AssetFlow collect data?</b></summary>

<br>

No. There is no telemetry, no analytics and no update check. Nothing leaves your computer unless you link a Google account for backups, and then only the locked backup copies go to your own Drive.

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

Bug reports and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) covers how to contribute, and [Development](docs/DEVELOPMENT.md) how to build and test it. Under the hood: Electron, Next.js and React, PostgreSQL 17, TypeScript, tested with Vitest and Playwright with accessibility checks.

## Credits

[Electron](https://www.electronjs.org/) · [Next.js](https://nextjs.org/) · [PostgreSQL](https://www.postgresql.org/) · [Drizzle ORM](https://orm.drizzle.team/) · [ExcelJS](https://github.com/exceljs/exceljs) · [PDFKit](https://pdfkit.org/) · [Mona Sans](https://github.com/github/mona-sans) (SIL Open Font Licence)

## Legal

AssetFlow is released under the [MIT licence](LICENSE). Bundled programs keep their own licences: Node.js (MIT), PostgreSQL (PostgreSQL Licence), Electron (MIT). It is provided as it is, without warranty: keep backups of your records.

<div align="center">
<br>

**AssetFlow** · *Keep assets moving. Keep work organised.*

</div>
