# Installing and looking after Asset Management

Windows 10 or later, 64-bit. About 1.5 GB of disk for the programs, plus your data.

## 1. Choose the host

One computer keeps everyone's records. Choose one that:

- stays switched on while people work (set Windows not to sleep when plugged in);
- is on the same network as the people who will use it, preferably by cable;
- has an administrator you can reach.

## 2. Install

Run `Asset-Management-Setup-<version>.exe` and approve the administrator prompt. This copies the programs to `C:\Program Files\Asset Management`. It does not start anything and does not make the computer a host.

## 3. Set up the host

1. Open **Asset Management** from the Start menu.
2. Choose **Set up this computer as the host**, confirm, and approve the Windows prompt.
3. Wait a few minutes. When it finishes, the launcher shows the host's addresses.

What set-up does, once:

| It creates | Where |
|---|---|
| The data folder, with permissions for administrators, the system and the service accounts only | `C:\ProgramData\AssetManagement` |
| Three generated database passwords, protected with Windows DPAPI | `secrets\admin.bin`, `config\app.bin` |
| A PostgreSQL database of its own, listening on this computer only | `pgdata` |
| A private certificate authority | `caddy` |
| Three Windows services (see below) | Services |
| Two firewall rules: HTTPS in, and mDNS in for discovery, on every network profile | Windows Firewall |

The services:

| Service | Runs as | What it is |
|---|---|---|
| Asset Management Database | NetworkService | PostgreSQL, `127.0.0.1` only |
| Asset Management | LocalService | the application, `127.0.0.1` only |
| Asset Management Gateway | LocalService | HTTPS on the network, follows address changes, advertises the host |

All three start with Windows, restart themselves if they stop, and keep rolling logs in `C:\ProgramData\AssetManagement\logs`. Closing the launcher stops nothing.

4. Press **Open Asset Management** and create the first administrator account. Choose a long password; there is no way to recover it without another administrator.

### Network profile

The firewall rules apply whatever Windows calls the network (private, domain or public), so nothing has to be changed in Windows for other devices to connect. This also means the host answers on any network its computer joins: only over HTTPS and only to signed-in accounts, but if the host is a laptop that travels, stop its services (or do not make a travelling laptop the host) when it is on a network you do not trust.

## 4. Connect the other devices

Each device needs two things from you:

1. **An address.** The launcher lists them: by name (`https://<name>.local:8443`), by number (`https://192.168.x.x:8443`), and by the computer's Windows name.
2. **The certificate file.** In the launcher press **Save the certificate for other devices**. The file holds no password and is safe to email or put on a USB stick.

Then follow [Connect another computer](guides/connect-a-computer.html) or [Connect a phone or tablet](guides/connect-a-phone.html).

The address by number can change when the router hands out a new one. Either reserve the host's address in the router (DHCP reservation), or use the name.

## 5. Back up

In the launcher: **Looking after this host**, **Back up now**. Or, in an administrator PowerShell window:

```powershell
& "C:\Program Files\Asset Management\resources\app\runtime\node\node.exe" "C:\Program Files\Asset Management\resources\app\host\cli.mjs" backup
```

Each backup is a new folder in `C:\ProgramData\AssetManagement\backups` holding the database, every uploaded file, and a manifest with a checksum for each. A backup is never written over.

**A backup on the same disk is not a backup.** Copy the folder to another disk or another place. To back up to a folder directly, add the path: `... cli.mjs backup D:\Backups\2026-10-09`. The folder must not exist yet.

The data folder's `secrets` and `config` are not in the backup and are not needed to restore: a new host makes its own.

To schedule backups, create a task in Task Scheduler that runs the command above as an administrator.

## 6. Restore, or move to another computer

A backup is restored only into a **new host with no records**. Nothing existing is ever replaced.

On the new computer, in an administrator PowerShell window:

```powershell
$node = "C:\Program Files\Asset Management\resources\app\runtime\node\node.exe"
$cli  = "C:\Program Files\Asset Management\resources\app\host\cli.mjs"
& $node $cli install --for-restore        # sets the host up without a database
& $node $cli restore "D:\Backups\2026-10-09"
& $node $cli install                       # brings the database up to date and starts everything
```

The restore checks the backup first, restores the database and files under temporary names, checks that every file the database refers to is present and intact, and only then puts them in place. If anything fails, the new host is left empty and you can try again.

The new host has a new certificate authority. Every device must be given the new certificate, and should stop trusting the old one.

Then stop using the old computer: open its launcher and choose **Stop being a host**, so that two hosts are never both in use.

## 7. Update

Run the newer installer on the host. It stops the services, replaces the programs, brings the database up to date and starts the services again. Your data folder is not touched. Take a backup first.

## 8. Remove

- **Stop being a host**: launcher, **Looking after this host**, **Stop being a host**. Removes the services and firewall rules. All records stay in `C:\ProgramData\AssetManagement`.
- **Uninstall the programs**: Settings, Apps. Records still stay.
- **Delete the records**: delete `C:\ProgramData\AssetManagement` yourself, as an administrator. Nothing in the product does this for you.

## Command line

`cli.mjs` commands (administrator window): `install`, `uninstall`, `status`, `backup [folder]`, `restore <folder>`, `export-cert <file>`. Options for `install`: `--name <name>` (the `.local` name, default `assets`), `--no-discovery`, `--for-restore`.

## Troubleshooting

| What you see | What to check |
|---|---|
| Launcher says the host is not running yet | Wait a minute after set-up. Then Services: are the three Asset Management services running? Logs are in `C:\ProgramData\AssetManagement\logs`. |
| Works on the host, not from other devices | The devices are on a guest network, or the network keeps devices apart ("client isolation"); or security software blocks port 8443. |
| The `.local` name does not work | The network blocks multicast DNS. Use the address in numbers. |
| "Your connection is not private" | That device does not trust the certificate yet, or was given an old certificate. |
| The name became `assets-(2).local` | Another device on the network already uses the name. The launcher shows the name actually in use. |
| Forgot the only administrator password | There is no back door. Restore a backup taken when you knew it. Keep two administrator accounts so this cannot happen. |
