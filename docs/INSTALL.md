# Installing, updating, backing up

Asset Management is one program on one computer. Windows 10 or later, 64-bit. It needs no Internet connection, at installation or afterwards.

## Install

1. Run `Asset-Management-Setup-<version>.exe` and click through. Windows asks once for an administrator, to put the program in Program Files. If SmartScreen appears (the installer is not code-signed), choose **More info**, then **Run anyway**.
2. Open **Asset Management** from the Start menu or the desktop. A small "Starting" window shows for a minute or two the first time, while the program makes its database. Later starts are quicker.
3. The program opens and asks you to create the first administrator. Add your labs and begin: see the [user guide](USER-GUIDE.md).

Closing the window stops the program completely. Nothing keeps running.

## What is on the computer

| What | Where |
|---|---|
| The program | `C:\Program Files\Asset Management` |
| Your records: the database, uploaded files, settings, logs | `%LOCALAPPDATA%\AssetManagement` (paste that into File Explorer's address bar) |
| Backups | Where you choose; `Documents\Asset Management backups` by default |

The records belong to the Windows account that uses the program. Another Windows account on the same computer has its own, separate records.

Nothing is installed as a Windows service, no firewall rule is made, and the program does not listen on the network.

## Back up

**File > Back up the records…**, choose a folder, and a new folder named `Asset Management backup <date and time>` is made there. It holds everything: the database and every uploaded file, with a list of checksums. Copy the whole folder to a USB drive or another computer.

A backup is never written over; each one is a new folder.

## Put a backup back

**File > Put a backup back…**, choose a backup folder, and confirm. The program closes, replaces the records with the backup, and opens again.

- The backup is checked first. A damaged or incomplete backup is refused and nothing is changed.
- What was there before is not deleted. It is kept beside the restored records (a database named `asset_management_before_<time>` and a folder `files.before-<time>` in the records folder).

## Move to another computer

1. On the old computer: **File > Back up the records…**, and copy the backup folder across.
2. On the new computer: install, open the program once and create any administrator (it will be replaced).
3. **File > Put a backup back…** and choose the folder you copied. Sign in with your accounts from the old computer.

## Update

Run the newer installer over the old one. Your records are not in the program's folder and are not touched. The first start after an update brings the database up to date; take a backup first if the records matter to you.

## Remove

Uninstall from **Settings > Apps**. Your records in `%LOCALAPPDATA%\AssetManagement` are kept. Delete that folder yourself if you want them gone.

## If something goes wrong

| What you see | What to do |
|---|---|
| "Asset Management could not be started" | The message says why. The full log is `%LOCALAPPDATA%\AssetManagement\logs\standalone.log`. |
| It was closed by a power cut or from Task Manager | Just open it again. It tidies up after the interrupted run by itself. |
| The first start seems stuck | Give it up to three minutes; a slow disk or antivirus scanning the new files is the usual cause. After that it says it could not start and why. |
| You want to see what it stores | **File > Open the records folder**. |

When you report a problem, include the last lines of `standalone.log` after removing anything private.
