# Installing, updating, backing up

AssetFlow is one program on one computer. Windows 10 or later, 64-bit. It needs no Internet connection, at installation or afterwards.

## Install

1. Run `AssetFlow-Setup-<version>.exe` and click through. Windows asks once for an administrator, to put the program in Program Files. If SmartScreen appears (the installer is not code-signed), choose **More info**, then **Run anyway**. It appears only for an installer that was downloaded; one built or copied on the same computer usually opens without it.
2. Open **AssetFlow** from the Start menu or the desktop. A small "Starting" window shows for a minute or two the first time, while the program makes its database. Later starts are quicker.
3. The program opens directly into **Your workspace**, without creating an account or signing in. Add your labs and begin: see the [user guide](USER-GUIDE.md).

Closing the window stops the program completely. Nothing keeps running.

## What is on the computer

| What | Where |
|---|---|
| The program | `C:\Program Files\AssetFlow` |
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
2. On the new computer: install and open the program once.
3. **File > Put a backup back…** and choose the folder you copied. The restored workspace opens directly.

## Update

Close AssetFlow first, then run the newer installer over the old one. Your records are not in the program's folder and are not touched. The first start after an update brings the database up to date; take a backup first if the records matter to you.

Version 3.1.1 adds, on the first start after updating:
- **Tag prefixes.** Each product type gets a starting prefix, such as PC for desktop computers and LP for laptops, for the tags of items added from then on. Tags already on items do not change.
- **Weekly carry-over.** A week can be submitted with items nobody checked; they keep their last result, marked "carried over, not re-checked".
- **Work status in the weekly report.** Work orders can be moved on from step 2 of the weekly report.

Version 3.0.2 opens existing records without the old email or password. Existing authors and report history are kept; new changes are recorded as **Local workspace**.

## Remove

Uninstall from **Settings > Apps**. Your records in `%LOCALAPPDATA%\AssetManagement` are kept. Delete that folder yourself if you want them gone.

## If something goes wrong

| What you see | What to do |
|---|---|
| "AssetFlow could not be started" | The message says why. The full log is `%LOCALAPPDATA%\AssetManagement\logs\standalone.log`. |
| It was closed by a power cut or from Task Manager | Just open it again. It tidies up after the interrupted run by itself. |
| The first start seems stuck | Give it up to three minutes; a slow disk or antivirus scanning the new files is the usual cause. After that it says it could not start and why. |
| You want to see what it stores | **File > Open the records folder**. |

When you report a problem, include the last lines of `standalone.log` after removing anything private.
