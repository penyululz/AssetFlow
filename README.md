<p align="center">
  <img src="public/branding/assetflow-v1/assetflow-brand-banner.png" alt="AssetFlow: keep assets moving, keep work organised" width="860">
</p>

<p align="center">
  <a href="https://github.com/penyululz/AssetFlow/releases/download/v3.2.0/AssetFlow-Setup-3.2.0.exe"><img src="https://img.shields.io/badge/Download_for_Windows-AssetFlow_3.2.0-08872B?style=for-the-badge&logo=windows&logoColor=white" alt="Download AssetFlow 3.2.0 for Windows"></a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/version-3.2.0-08872B" alt="Version 3.2.0">
  <img src="https://img.shields.io/badge/platform-Windows_10%2F11_64--bit-0078D4" alt="Windows 10 or 11, 64-bit">
  <img src="https://img.shields.io/badge/works-offline-555" alt="Works offline">
  <img src="https://img.shields.io/badge/licence-MIT-555" alt="MIT licence">
</p>

**AssetFlow** is a Windows desktop program for keeping track of lab equipment, tools and supplies: what each site has, where it is kept, what condition it is in, what was checked this week, what is wrong and who is dealing with it.

It runs entirely on one computer. There is no server to set up, no account to create and no internet needed. Install it, open it, add your first site.

## ⬇️ Download

| | |
|---|---|
| **Latest version** | **3.2.0**, 14 December 2026 · [what's new](CHANGELOG.md#320--14-december-2026) |
| **Installer** | [**AssetFlow-Setup-3.2.0.exe**](https://github.com/penyululz/AssetFlow/releases/download/v3.2.0/AssetFlow-Setup-3.2.0.exe) (click to download) |
| **Older versions** | [All releases](https://github.com/penyululz/AssetFlow/releases) |
| **Needs** | Windows 10 or 11, 64-bit |

1. Download the installer and run it. Windows asks once for an administrator, to put the program in Program Files.
2. Windows SmartScreen may say "Windows protected your PC", because the installer is not code-signed. Choose **More info → Run anyway**.
3. Open **AssetFlow** from the Start menu or the desktop. The first start takes a minute or two.

## ✨ What it does

<table>
<tr>
<td width="50%" valign="top">

**📦 Inventory**
Equipment, tools and supplies per site, with asset tags that follow the product type (`L1-PC-001` for a desktop, `L1-LP-001` for a laptop), serial numbers, custom fields, the place each thing is kept, and parts fitted inside other equipment. Fast even with 100,000 items.

**✅ Weekly inspection**
Every item checked for presence and condition against a checklist, a preview, then submission and review. An item nobody checked keeps its last result, clearly marked "carried over". A submitted report is never rewritten.

**🔧 Issues and work orders**
Problems found and the work to fix them, with priority, owner, due date and status, plus a **Needs maintenance** page that lists everything waiting.

</td>
<td width="50%" valign="top">

**📊 Reports**
The weekly report and any-period report, on screen, as **Excel** and as **PDF**. The Excel file uses the same layout as the workbook you fill in, so it can be imported again.

**📥 Excel in and out**
Print a workbook for a site and week, fill it in away from the computer, and import it: results are recorded and issues and work orders raised.

**🛟 Backups that happen by themselves**
A backup every day on the computer, and, if you link a Google account, a **password-locked copy in your own Google Drive**. Each computer links its own account.

</td>
</tr>
</table>

Also: **stock** of supplies, **transfers** between sites, **check-outs**, **licences and seats**, **purchase requests**, **tickets**, **saved views**, **bulk actions**, a settable **time zone**, and **light and dark** themes.

<p align="center">
  <img src="docs/screenshots/2026-12-14-simplify/sidebar-steps-desktop-1280-light.png" alt="The Inventory screen, with the menu laid out as numbered steps of the work" width="860">
</p>

## 🔒 Private by design

- Your records stay on your computer, in your own Windows profile (`%LOCALAPPDATA%\AssetManagement`).
- The program listens only to the computer itself. Its window refuses to load anything from the internet.
- No telemetry, no analytics, no update checks.
- The **only** thing that ever leaves the computer is the optional Google Drive backup, and only after you link an account. That copy is locked with your password, and AssetFlow can only see the files it puts there.

## 🗂️ Where things are

| What | Where |
|---|---|
| Your records (database, uploaded files, logs) | `%LOCALAPPDATA%\AssetManagement` |
| Daily automatic backups | `Documents\Asset Management backups\Automatic` |
| Backups you make yourself | Wherever you choose, from **File → Back up the records…** |
| Google Drive copies (optional) | The folder **AssetFlow backups** in the linked Drive |
| The program | `C:\Program Files\AssetFlow` |

## 📖 Documentation

| For | Read |
|---|---|
| What changed in each version | [Changelog](CHANGELOG.md) |
| Using it day to day | [User guide](docs/USER-GUIDE.md) |
| Installing, updating, backing up, moving to another computer | [Install](docs/INSTALL.md) |
| Google Drive backups and the one-time Google setup | [Google Drive](docs/GOOGLE-DRIVE.md) |
| How it is built | [Architecture](docs/ARCHITECTURE.md) · [Security](docs/SECURITY.md) |
| Building it from source and testing | [Development](docs/DEVELOPMENT.md) · [Contributing](CONTRIBUTING.md) |

## 🛠️ How it is built

```
AssetFlow window (Electron)
        │ starts and stops
Engine (Node.js)  ──  the application (Next.js 16, React 19)    127.0.0.1 only
        │
     PostgreSQL 17                                              127.0.0.1 only
```

TypeScript, Electron, Next.js, React, PostgreSQL 17, Drizzle ORM, ExcelJS, PDFKit. Tested with Vitest (unit and database tests) and Playwright with axe accessibility checks, at desktop, tablet and phone sizes.

## ⚠️ Limits worth knowing

- One computer, one set of records. Records move between computers by backup or by Excel workbook.
- Anyone using the same Windows profile can open the records; there is no application password in the desktop program.
- English only. Reporting weeks end on Friday.
- The installer is not code-signed yet, so SmartScreen asks you to confirm it.

## Licence

[MIT](LICENSE). Bundled programs keep their own licences: Node.js (MIT), PostgreSQL (PostgreSQL Licence), Electron (MIT). The Mona Sans typeface is under the SIL Open Font Licence.
