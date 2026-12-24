# Installing, updating, backing up

AssetFlow is one program on one computer, for one trusted person at a time. It needs no Internet connection, at installation or afterwards. Do not put a reverse proxy, port forward or tunnel in front of it: this edition has no sign-in.

| You have | Use |
|---|---|
| Windows 10 or 11, 64-bit | The setup program, below |
| Ubuntu 24.04 or Debian 13, or newer, 64-bit Intel or AMD | The [Debian package](#linux) |
| Docker on a Linux computer | The [local container](#docker-on-linux) |

Windows is where AssetFlow is used most. Linux and Docker are newer and have had less everyday use. An automatic check builds both, installs them on clean systems, saves a record, makes a backup, and starts them again.

## Windows

1. Run `AssetFlow-Community-Setup-<version>.exe` and click through. Windows asks once for an administrator, to put the program in Program Files. If SmartScreen appears (the installer is not code-signed), choose **More info**, then **Run anyway**. It appears only for an installer that was downloaded; one built or copied on the same computer usually opens without it.
2. Open **AssetFlow** from the Start menu or the desktop. A small "Starting" window shows the first time, usually for well under a minute, while the program makes its database. Later starts take a few seconds.
3. The program opens directly into your workspace, without creating an account or signing in. Add your sites and begin: see the [user guide](USER-GUIDE.md).

Closing the window stops the program completely. Nothing keeps running.

## Linux

Download `assetflow-community_<version>_amd64.deb` from [Releases](https://github.com/penyululz/AssetFlow/releases/latest). In the folder with the file:

```sh
sudo apt install ./assetflow-community_*.deb
assetflow
```

Run `assetflow` as your ordinary user, not as root. It prints an address on this computer: open it in your browser and leave the terminal open. Type `stop` and press Enter to finish.

## Docker on Linux

Download `assetflow-community-docker_<version>_amd64.tar.gz` and `assetflow-docker.sh` from [Releases](https://github.com/penyululz/AssetFlow/releases/latest). In the folder with both files, as your ordinary user, who must be allowed to use Docker:

```sh
docker load -i assetflow-community-docker_*.tar.gz
bash assetflow-docker.sh
```

If you [build the image yourself](DEVELOPMENT.md#linux-and-docker), start it with `bash packaging/local/docker-desktop.sh`. It is the same script.

Open the address it prints. The container opens no port to the network and runs under your own user, with its records in a private folder. Docker Desktop and remote Docker contexts are not supported. Type `stop` and press Enter to finish.

The Debian package and the container are separate installations with separate records.

## What differs on Linux and Docker

AssetFlow opens in your own browser there, so the **File** menu described below is not available. In 3.4:

| | Windows | Linux and Docker |
|---|---|---|
| Automatic daily backup | Yes | Yes, while it is running |
| Backup on demand | **File > Back up the records…** | **Settings > Backups > View backup status > Back up now** |
| Test a backup or put it back | **File > Test or restore a backup…** | No screen for it yet |
| Google Drive backups | Yes | No: linking an account needs Windows |

## What is on the computer

| What | Where |
|---|---|
| The program | `C:\Program Files\AssetFlow` |
| Your records: the database, uploaded files, settings, logs | `%LOCALAPPDATA%\AssetManagement` (paste that into File Explorer's address bar) |
| Backups you make, and automatic ones | Where you choose; `Documents\Asset Management backups` by default, with automatic ones in its `Automatic` folder |
| Safety copies made before an update or a restore | `%LOCALAPPDATA%\AssetManagement\backups` |

On Linux the records are in `$XDG_DATA_HOME/assetflow`, or `~/.local/share/assetflow` (`assetflow-container/assetflow` for the container), with backups inside. Keep a second copy on another device.

The records belong to the Windows account that uses the program. Another Windows account on the same computer has its own, separate records.

Nothing is installed as a Windows service, no firewall rule is made, and the program does not listen on the network.

## Back up

**File > Back up the records…**, choose a folder, and a new folder named `Asset Management backup <date and time>` is made there. It holds everything: the database and every uploaded file, with a list of checksums. Copy the whole folder to a USB drive or another computer.

A backup is never written over; each one is a new folder.

AssetFlow also makes one by itself every day while it is open, and keeps the newest 14. **File > Backup history and schedule…** shows every copy and lets you change the days, the time and how many are kept.

## Test a backup, or put it back

**File > Test or restore a backup…** always tests first. Nothing is replaced until you say so.

1. Choose a recent copy, or **Choose a backup folder** for one kept elsewhere. For a copy downloaded from Google Drive, choose **Open a file instead**.
2. AssetFlow opens the copy in a separate, temporary workspace and shows its date, sites, items and files. A damaged or incomplete backup is refused.
3. Choose **Finish test** to stop here. Your records have not changed.
4. To put it back, choose **Review replacement**, type the workspace's name and choose **Replace current records**, within ten minutes of the test. The program closes, makes a safety copy, replaces the records and opens again.

- What was there before is not deleted. Besides the safety copy, it is kept beside the restored records (a database whose name ends in `_before_<time>` and a folder `files.before-<time>` in the records folder).
- Google Drive uploads pause after a restore until you check the connection and resume them.

## Move to another computer

1. On the old computer: **File > Back up the records…**, and copy the backup folder across.
2. On the new computer: install and open the program once.
3. **File > Test or restore a backup…**, choose the folder you copied, and follow the steps above to replace the empty workspace. The restored one opens directly.

## Update

Close AssetFlow first, then run the newer installer over the old one. Your records are not in the program's folder and are not touched. The first start after an update brings the database up to date; take a backup first if the records matter to you.

Version 3.4.0 and later check the workspace before changing the database and make a backup first, in a folder named `pre-upgrade <old version> to <new version> <time>` in `%LOCALAPPDATA%\AssetManagement\backups`. If that backup cannot be made, nothing is changed. Going back to an older version needs that backup.

Version 3.3.0 removes accounts and tickets. On the first start after updating:
- Former staff accounts stay only as names, so records they made still show who made them; their sign-in details are removed.
- Every ticket, with its comments, history and attachments, is deleted. Issues and work orders that were raised from a ticket stay. Backups made before updating still hold the tickets.
- Handovers that were waiting for a staff member to confirm them can still be confirmed on the Loans page.

Version 3.1.1 adds, on the first start after updating:
- **Tag prefixes.** Each product type gets a starting prefix, such as PC for desktop computers and LP for laptops, for the tags of items added from then on. Tags already on items do not change.
- **Weekly carry-over.** A week can be submitted with items nobody checked; they keep their last result, marked "carried over, not re-checked".
- **Work status in the weekly report.** Work orders can be moved on from step 2 of the weekly report.

Version 3.0.2 opens existing records without the old email or password. Existing authors and report history are kept; new changes are recorded as **Local workspace**.

## Remove

Uninstall from **Settings > Apps**. Your records are not deleted. They are put away in `%LOCALAPPDATA%\AssetManagement-previous`, in a folder named with the date and time.

If you install AssetFlow again, the first start asks **Use your earlier records?** Choose **Use these records** to carry on, or **Start empty** for a new workspace. Starting empty deletes nothing. If there are no earlier records but a backup is in `Documents\Asset Management backups`, it offers the newest one instead. An update never asks and never moves your records.

Delete the `AssetManagement-previous` folder yourself if you want old records gone. Each uninstall adds one copy, and copies are never removed for you.

## If something goes wrong

| What you see | What to do |
|---|---|
| "AssetFlow could not be started" | The message says why. The full log is `%LOCALAPPDATA%\AssetManagement\logs\standalone.log`. |
| It was closed by a power cut or from Task Manager | Just open it again. It tidies up after the interrupted run by itself. |
| The first start seems stuck | Give it up to three minutes; a slow disk or antivirus scanning the new files is the usual cause. After that it says it could not start and why. |
| You want to see what it stores | **File > Open the records folder**. |
| Something goes wrong on Linux or Docker | The messages appear in the terminal you started it from. |

When you report a problem, include the last lines of `standalone.log` after removing anything private.
