# Asset Management

Lab equipment, stock, transfers, weekly inspections and reports for a school or small organisation, run on one Windows computer and used from any device on the same network. No domain name, no fixed IP address, no cloud account.

One computer is the **host**. It keeps the one database everyone works in. Other computers, tablets and phones open it in a browser over HTTPS on the local network.

```
Browser or desktop launcher
          │ HTTPS (private certificate authority)
   Caddy reverse proxy          ← the only program that listens on the network
          │ loopback HTTP
   Application (Next.js)        ← 127.0.0.1 only
          │ loopback
   PostgreSQL 17                ← 127.0.0.1 only
```

## What it does

- **Inventory**: equipment, tools and supplies per lab, with tags, serials, product classification, custom fields, places (rooms, store rooms, cabinets) and parts fitted in other equipment.
- **Stock**: supplies counted by movements (receive, use, adjust, dispose), with purchase requests and deliveries.
- **Transfers** between labs, with dispatch, receipt, and discrepancies recorded rather than hidden.
- **Check-outs**: equipment handed to a person or place, partial returns, confirmation of receipt, loss accounted for.
- **Weekly inspection**: every item checked for presence and condition, a checklist, a preview, submission and review. Submitted reports are stored and never rewritten.
- **Assessments**: dated, versioned condition assessments with photos or PDFs as evidence.
- **Issues and work orders**, with history as it was on any past date.
- **Reports**: weekly and any-period reports, on screen, as Excel and as PDF.
- **Licences and seats**, **notifications**, **saved views**, **bulk actions**.
- **Import** of earlier weekly-report workbooks (.xlsx), previewed before anything is saved.
- **Background work** for long imports and exports, with progress, cancel and resume.

Unknown is never shown as healthy: an item that has not been checked or assessed is reported as not checked, not as working.

## Install (Windows 10 or later, 64-bit)

1. Download `Asset-Management-Setup-<version>.exe` from the Releases page and run it. Windows asks for an administrator.
2. Open **Asset Management** from the Start menu.
3. On the computer that will keep the records, choose **Set up this computer as the host** and approve the Windows prompt. This takes a few minutes. It creates the database, its passwords, the certificate authority and three Windows services.
4. Press **Open Asset Management** and create the first administrator account.
5. For each other device: give it the address shown in the launcher and the certificate file (**Save the certificate for other devices**). See [connecting a computer](docs/guides/connect-a-computer.html) and [connecting a phone](docs/guides/connect-a-phone.html).

Installing on a computer does not make it a host. The same installer is used on the other Windows computers, where you choose **Connect to a host**.

Full instructions, updating, backup, restore and moving to another computer: [docs/INSTALL.md](docs/INSTALL.md).

## Limits you should know about

- The host must stay switched on and awake while people are working.
- Devices must be able to reach each other on the network. Guest Wi-Fi with client isolation will not work.
- Finding a host automatically (the `.local` name) needs multicast DNS, which some networks block. The address in numbers always works.
- Every device must be told to trust the host's certificate once. This cannot be done silently, on purpose.
- There is no access from the Internet and no offline synchronisation.
- English only. Time zone is fixed to Asia/Kuala_Lumpur and reporting weeks end on Friday.

## Status

This is working software with a large automated test suite, but it has **not yet been through an install on a clean machine by its authors**. Specifically:

| Area | State |
|---|---|
| Application (inventory, weekly reports, transfers, etc.) | 300+ server and unit tests and 100+ browser tests pass against PostgreSQL 17 |
| Host runtime (set-up, credentials, HTTPS, discovery, backup, restore) | Tested for real in a temporary folder without Windows services |
| The built application behind the real proxy | Smoke-tested (`scripts/host-smoke.ts`), also from the staged installation |
| Windows services, firewall rules, service accounts, folder ownership | Generated and unit-checked; **not yet run** on a real installation |
| The installer | Builds; **not yet run** on a clean Windows machine |

If you try it, please report what happens in an issue.

## Documentation

- [Installing, updating, backing up, restoring](docs/INSTALL.md)
- [How the work flows: a user guide](docs/USER-GUIDE.md)
- [Architecture and technology](docs/ARCHITECTURE.md)
- [Security model](docs/SECURITY.md)
- [Developing and testing](docs/DEVELOPMENT.md)
- [Contributing](CONTRIBUTING.md)

## Technology

TypeScript, Next.js 16 (App Router), React 19, PostgreSQL 17, Drizzle ORM, Zod, ExcelJS, PDFKit, Caddy 2, WinSW, Electron, `@homebridge/ciao` (mDNS), Vitest, Playwright with axe.

## Licence

[MIT](LICENSE). Bundled programs keep their own licences: Node.js (MIT), PostgreSQL (PostgreSQL Licence), Caddy (Apache-2.0), WinSW (MIT), Electron (MIT).

The screens were designed with other open-source asset tools as examples of workflow. No code was copied from them.
