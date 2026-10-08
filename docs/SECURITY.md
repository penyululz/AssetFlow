# Security model

Asset Management is meant for a trusted local network: a school or office LAN. It is not designed to be put on the Internet.

## What is protected, and how

**On the network.** Only HTTPS is offered, by Caddy, on one port. The application and the database listen on `127.0.0.1` and are never proxied directly. Each host has its own private certificate authority, created at set-up and kept in the data folder. A device trusts a host only after a person installs that authority's public certificate on it; nothing installs trust silently. The connection tool refuses an address that cannot prove, with a certificate from that authority, that it is the host.

**Discovery proves nothing.** An mDNS answer is a claim about where a host is. It is never treated as proof of identity; the certificate check is.

**On the host computer.** The three services run as built-in accounts without administrator rights (`NetworkService` for the database, `LocalService` for the application and gateway). The data folder is divided, and each part's permissions are replaced and verified before anything is written:

| Part | Who, besides administrators and the system |
|---|---|
| `secrets` (database superuser and owner passwords) | nobody |
| `backups` | nobody |
| `config` (settings, the application's own database password) | LocalService, read |
| `pgdata` | NetworkService |
| `files`, `caddy`, `state` | LocalService, write |
| `public` (addresses, the PUBLIC certificate) | everyone on the computer, read |
| `services` | service accounts may run, not change |

Passwords for the database are generated, never shown, never on a command line, and stored with Windows DPAPI (machine scope). DPAPI stops a copied file being used on another computer; the folder permissions are what stop another account on the same computer.

The proxy has no control port (`admin off`). Its configuration is changed only by the gateway service rewriting the file and restarting its own child.

**In the application.** Passwords are hashed with Argon2. Sessions are HttpOnly, SameSite cookies, Secure over HTTPS. State-changing requests from another origin are refused. The application's database role cannot change the schema. Every write is audited. Sign-in attempts are rate limited.

**Uploads.** Size is limited while the upload is being read. A file's type is decided from its bytes. Files are served only after an access check, as attachments, with `nosniff` and a restrictive content policy. Workbooks are inspected and unpacked against limits before being parsed.

## Known limits

- The application and the gateway share the `LocalService` account. A compromise of one could read what the other can (the certificate authority's key, or the application's database password). Separate virtual service accounts would be stronger and are not implemented.
- `LocalService` and `NetworkService` are shared with other Windows services on the computer.
- The workbook parser runs in a worker thread, not a separate process. Its limits bound size, cells and time; a fault in the parser is still a fault in the application process.
- Anyone with administrator rights on the host can read everything. So can anyone with physical access to an unencrypted disk. Use BitLocker.
- Backups are not encrypted. Protect the place you copy them to.
- There is no password recovery without another administrator account.
- Not independently audited.

## Reporting a problem

Open an issue describing the problem without details that would let someone exploit it, and ask for a private contact. Please do not post working exploits publicly.
