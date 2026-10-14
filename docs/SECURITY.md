# Security

## What the program exposes

The local workspace exposes nothing on the network. Unless you explicitly link a team workspace under Settings, the program sends nothing to, and fetches nothing from, another computer:

- The application and its database listen on `127.0.0.1` only (the computer talking to itself), on two ports chosen when the program starts.
- The window cancels every request that is not to `127.0.0.1` or one of the program's own files, and the browser engine's background network features (update checks, reporting, look-ups, spell-check downloads) are switched off.
- The screens load no fonts, scripts or images from outside; there is no telemetry and no update check.
- No Windows service is installed and no firewall rule is made. When the window is closed, nothing is running.

The local workspace works the same with the network cable unplugged. Linking a team workspace enables HTTPS requests from the local engine to that workspace (plain HTTP is accepted only on loopback for development). The window itself continues to load only local content. The device key is protected with Windows DPAPI; the team's cached tickets and pending changes are stored separately from the local records. A change of role or site access rebuilds that cache on the next successful sync.

## Who can get at the records

- **The Windows account that uses the program.** The records are in that account's own profile (`%LOCALAPPDATA%\AssetManagement`), which Windows keeps from other ordinary accounts. Administrators of the computer can read it, as they can read anything on the computer.
- **Other programs running as the same Windows account** can reach the application's port while it is open. The desktop has no application password; the Windows profile is the access boundary. The workspace can read and change all its records.
- **Disk encryption is not provided by the program.** If the computer could be lost or stolen, turn on BitLocker or device encryption in Windows.

## Passwords and keys

- The database's passwords are generated on the computer at first start, are never displayed or logged, and are stored encrypted with Windows DPAPI.
- The application connects as a database role that cannot change the schema. Migrations run as a separate owner role.
- The internal workspace identity has a random, discarded secret hashed with Argon2id. No credentials are requested from the user. Previous accounts and their hashes are retained for history. An explicitly configured source server with `AM_REQUIRE_LOGIN=1` retains the legacy password/session protections.

## Inside the application

- Every desktop write runs as the local workspace, with full access to its labs. Validation, version checks and the audit trail remain in place.
- A write that arrives from another site's page is refused.
- The automatic local workspace accepts only loopback hostnames, including for reads, to prevent DNS rebinding from acquiring its administrator identity.
- JSON requests are bounded to 2 MB while being read; larger uploads use separate multipart limits.
- Uploaded files are limited in size and type, stored by checksum outside the program folder, and served only to people allowed to see the record they belong to.
- Excel workbooks for import are read in a separate worker with limits on size, rows and compression, so a hostile file cannot exhaust the computer.

## Backups

A backup holds everything, including password hashes. Treat a backup folder like the records themselves: keep it somewhere only the right people can reach.

## The installer

The installer and the bundled programs are not code-signed. Download it only from this project's Releases page and compare the SHA-256 checksum published with the release.

## Reporting a problem

Open an issue describing the problem without details that would let someone exploit it, and ask for a private contact. Please do not post working exploits publicly.
