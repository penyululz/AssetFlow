# Security

## What the program exposes

The local workspace exposes nothing on the network. Unless you explicitly link a Google account under Settings → Backups, the program sends nothing to, and fetches nothing from, another computer:

- The application and its database listen on `127.0.0.1` only (the computer talking to itself), on two ports chosen when the program starts.
- The window cancels every request that is not to `127.0.0.1` or one of the program's own files, and the browser engine's background network features (update checks, reporting, look-ups, spell-check downloads) are switched off. On Linux and Docker you open AssetFlow in your own browser, so this second lock is not there; the application itself still answers only this computer.
- The screens load no fonts, scripts or images from outside; there is no telemetry and no update check.
- No Windows service is installed and no firewall rule is made. When the window is closed, nothing is running.

The local workspace works the same with the network cable unplugged.

**Google Drive backups (optional, Windows only).** Linking a Google account lets the program's own engine and application, never the window, make HTTPS requests to `oauth2.googleapis.com` and `www.googleapis.com`:

- Signing in happens in the computer's own web browser. The window only hands that one Google sign-in address to the browser; AssetFlow never sees the Google password. The answer comes back to a one-off address on `127.0.0.1` that exists only during sign-in, protected by PKCE and a random state value.
- AssetFlow asks only for `drive.file`: it can see the files it put in the Drive and nothing else there.
- What is uploaded is a backup locked with the backup password (scrypt and AES-256-GCM, in 1 MiB frames, each checked on unlocking). Google, or anyone who gets the file, cannot read it without the password.
- Google's long-lived key and the backup password are kept sealed with Windows DPAPI, so only the same Windows account on the same computer can use them. Unlinking forgets them and asks Google to cancel the key.
- The team workspace that existed until 14 December 2026 (linking, pairing, sync, email) was removed; nothing else contacts another computer.

## Who can get at the records

- **The Windows account that uses the program.** The records are in that account's own profile (`%LOCALAPPDATA%\AssetManagement`), which Windows keeps from other ordinary accounts. Administrators of the computer can read it, as they can read anything on the computer.
- **On Linux and Docker**, the records are in your own data folder, which AssetFlow creates so that only your user can open it. The system's administrator (root) can read it.
- **Other programs on the same computer** can reach the application's port while it is open, including programs run by another account signed in at the same time. AssetFlow has no application password or sign-in, so close it before you leave a computer that others use. The workspace can read and change all its records.
- **Disk encryption is not provided by the program.** If the computer could be lost or stolen, turn on BitLocker or device encryption in Windows, or full-disk encryption on Linux.

## Passwords and keys

- The database's passwords are generated on the computer at first start and are never displayed or logged.
  - **On Windows** they are sealed with DPAPI for that computer, so a copied file is useless on another one. Other accounts on the same computer are kept out by folder permissions: only this Windows account, SYSTEM and Administrators can open the `secrets` and `config` folders.
  - **On Linux** they are not encrypted. They are files that only your own user can read, and AssetFlow refuses to use them if anyone else can.
- The application connects as a database role that cannot change the schema. Migrations run as a separate owner role.
- No credentials are requested from the user, and the program stores no application passwords, sessions or sign-in attempts. Migration `0034` (3.3.0) removed the sign-in names, password hashes and roles of former staff accounts; only their names remain, so the records they made still show who made them. Backups made before that upgrade still hold the old hashes.

## Inside the application

- Every write runs as the local workspace, with full access to its sites. Validation, version checks and the audit trail remain in place.
- A write that arrives from another site's page is refused. So is any read another site asks for in the background.
- With no sign-in, the host check is the application's only lock. It runs first on every page and request, before any database read, and accepts only the loopback hostnames `localhost`, `127.0.0.1` and `[::1]` (with an optional port), including for reads, so a foreign hostname, for example through DNS rebinding, gets 403 and never reaches the records.
- JSON requests are bounded to 2 MB while being read; larger uploads use separate multipart limits.
- Uploaded files are limited in size and type, stored by checksum outside the program folder, and served by id to this computer only (the app answers on localhost alone).
- Excel workbooks for import are read in a separate worker with limits on size, rows and compression, so a hostile file cannot exhaust the computer.

## Backups

A backup holds everything the records hold. Treat a backup folder like the records themselves: keep it somewhere only the right people can reach.

## The installer

The installer and the bundled programs are not code-signed. Download it only from this project's Releases page and compare the SHA-256 checksum published with the release.

## Reporting a problem

Open an issue describing the problem without details that would let someone exploit it, and ask for a private contact. Please do not post working exploits publicly.
