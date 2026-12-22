# Google Drive backups

> Linking a Google account needs the Windows version. On Linux and Docker, AssetFlow makes its daily backups on the computer only.

By default AssetFlow schedules a local backup each day. The desktop must be running for a scheduled copy. When a computer is linked to a Google account, a locked copy of each day's backup also goes to that account's Google Drive. Each computer links its own account, personal Gmail or work, so each person's backups land in their own Drive.

## What happens

| When | What |
|---|---|
| The selected day and time arrive | A backup goes to `Documents\Asset Management backups\Automatic`. The default target is 14 automatic copies. Backups made with File → Back up the records… are never removed. |
| A Google account is linked | That backup is locked with the backup password and uploaded to the folder **AssetFlow backups** in the account's Drive. The default target is 14 verified copies. Older eligible copies move to the Drive bin under the account’s retention rules. |
| There is no internet | The backup on this computer is made anyway. AssetFlow retries temporary failures after a delay. It stops for a missing folder, full Drive or rejected access. Settings says what happened. |
| **Back up now** in Settings | A backup is made within a minute. |

AssetFlow asks Google only for permission to see **the files it puts in the Drive itself** (`drive.file`). It cannot see, read or change anything else there. Sign-in starts only when you choose it. No backup goes to the account before you confirm.

The host keeps the encrypted file until verification succeeds. A restart checks how many bytes arrived and looks up the reserved file ID if the final reply was lost. The upload stays unverified until the account, folder, file ID, size and SHA-256 match. An upload check does not prove a restore.

## History and missed dates

Open **File → Backup history and schedule…**, then **Schedule and retention**. Choose the days, time and time zone. The initial schedule uses 08:00 in Asia/Kuala_Lumpur. Local and Drive targets each allow 1 to 365 automatic copies. Review the proposed removals before saving. Refresh and review again if the history changed.

A missed schedule produces one current copy and a list of gaps. An old date without a copy cannot be restored. Pending copies keep their original account and folder. Changing the link never sends them to the new account. Retention protects the last verified local copy for each destination and leaves manual and unresolved copies alone. Free space can fall below expectations when uploads are held.

**Settings → Backups** leads to the same pages. Use **File → Test or restore a backup…** to check a copy separately before considering replacement. Keep the safety copy and original pair until the restored records and files have been checked.

## Linking a computer

1. Open **Settings → Backups**. Choose **Set up Google Drive** or stay local.
2. If it asks for a **Client ID** and **Client secret**, enter the Google sign-in key (see "One-time setup" below). This is needed once per computer.
3. Choose a **backup password** (at least 10 characters) and type it twice. **Write it down and keep it somewhere safe.** Without it the copies in Drive cannot be opened, by you or anyone else.
4. Confirm you saved the password. Review the time, time zone, weekdays and next run. Choose **Sign in with Google**. Your web browser opens at Google's sign-in page. Sign in with the account whose Drive should hold the backups and allow access.
5. Return to AssetFlow. Check the account, folder, contents, schedule and retention. Choose **Enable and back up now**. Cancelling leaves your previous schedule intact. Earlier copies still need their original password.

Open **Backup history** to see each local copy, upload and retry. A verified upload is separate from a successful test restore. Use **Schedule and retention** to preview a change before saving it. Lower limits only affect eligible automatic copies after successful backups. Keep the old password after a rotation.

**Pause uploads** keeps the local schedule running. Choose one hour, one day or until resumed. **Disconnect Google Drive** and **Change backup account** leave the remote copies in place and hold the old queue. If offline, remove the app's access in the previous Google account when you reconnect. Review each held copy before retrying against the original destination or keeping it locally.

## Getting a backup back from Drive

1. In Google Drive, open **AssetFlow backups** and download the copy you want (a `.afbackup` file).
2. In AssetFlow, choose **File → Unlock a Drive backup…**, pick the file, and type the backup password.
3. Choose **Test restore** or **File → Test or restore a backup…** and pick the unlocked folder. The picker also offers recent verified local folders.
4. Check the date, sites, items and files. **Finish test** closes the review. Your current records are unchanged.
5. Only to replace the current records, choose **Review replacement**, read the impact and type the current workspace name exactly. Confirm within ten minutes. AssetFlow closes, takes a separate safety copy and keeps the previous database and files together.
6. Check the reopened records. Review the schedule and reconnect Drive before resuming uploads.

This works on any computer with AssetFlow, including a new one: only the file and the password are needed.

## One-time setup: the Google sign-in key

Google requires every program that signs people in to have its own key. Use an approved desktop client for this installation.

1. Go to <https://console.cloud.google.com/> and sign in. Create a project, for example "AssetFlow".
2. **APIs & Services → Library**: search for **Google Drive API** and choose **Enable**.
3. **APIs & Services → OAuth consent screen** (also called "Google Auth Platform"):
   - User type **External** (or **Internal** if everyone uses the same Google Workspace organisation).
   - App name "AssetFlow", your email as support and developer contact.
   - Scopes: add `.../auth/drive.file`, `openid` and `email`.
   - Publishing status: choose **Publish app** ("In production"). Left in "Testing", Google cancels the link after 7 days and only listed test users can sign in. `drive.file` does not need Google's review.
4. **APIs & Services → Credentials → Create credentials → OAuth client ID**, application type **Desktop app**, name "AssetFlow desktop". Google shows a **Client ID** (ending in `.apps.googleusercontent.com`) and a **Client secret**.
5. Enter both under Settings → Backups → Set up Google Drive on each computer.

AssetFlow protects the saved client secret, refresh token and backup password with Windows data protection for the current user. Reconnect if you change user or computer.

An operator can supply `AM_GOOGLE_CLIENT_ID` and `AM_GOOGLE_CLIENT_SECRET` in the local runtime environment. Never bundle them.

## Not built

A shared weekly Google Sheet is planned but not built. Only backups use Google Drive.
