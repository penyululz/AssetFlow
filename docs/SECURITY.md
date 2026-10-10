# Security

## What the program exposes

Nothing on the network. The application and its database listen on `127.0.0.1` only, on ports chosen when the program starts. No Windows service is installed and no firewall rule is made. When the window is closed, nothing is running.

## Who can get at the records

- **The Windows account that uses the program.** The records are in that account's own profile (`%LOCALAPPDATA%\AssetManagement`), which Windows keeps from other ordinary accounts. Administrators of the computer can read it, as they can read anything on the computer.
- **Other programs running as the same Windows account** can reach the application's port while it is open. They still need to sign in: every request needs a signed-in Asset Management account, and passwords are stored as Argon2 hashes.
- **Disk encryption is not provided by the program.** If the computer could be lost or stolen, turn on BitLocker or device encryption in Windows.

## Passwords and keys

- The database's passwords are generated on the computer at first start, are never displayed or logged, and are stored encrypted with Windows DPAPI.
- The application connects as a database role that cannot change the schema. Migrations run as a separate owner role.
- People's passwords are hashed with Argon2id. A temporary password must be changed at first sign-in. Repeated failed sign-ins are slowed down.

## Inside the application

- Every write is checked on the server: who is signed in, their role, and which labs they may work in.
- A write that arrives from another site's page is refused.
- Uploaded files are limited in size and type, stored by checksum outside the program folder, and served only to people allowed to see the record they belong to.
- Excel workbooks for import are read in a separate worker with limits on size, rows and compression, so a hostile file cannot exhaust the computer.

## Backups

A backup holds everything, including password hashes. Treat a backup folder like the records themselves: keep it somewhere only the right people can reach.

## The installer

The installer and the bundled programs are not code-signed. Download it only from this project's Releases page and compare the SHA-256 checksum published with the release.

## Reporting a problem

Open an issue describing the problem without details that would let someone exploit it, and ask for a private contact. Please do not post working exploits publicly.
