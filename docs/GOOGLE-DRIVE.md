# Google Drive backups

AssetFlow makes a backup by itself once a day. When a computer is linked to a Google account, a locked copy of each day's backup also goes to that account's Google Drive. Each computer links its own account, personal Gmail or work, so each person's backups land in their own Drive.

## What happens

| When | What |
|---|---|
| AssetFlow is open, once a day | A backup goes to `Documents\Asset Management backups\Automatic`. The newest 14 are kept. Backups made with File → Back up the records… are never removed. |
| A Google account is linked | That backup is locked with the backup password and uploaded to the folder **AssetFlow backups** in the account's Drive. The newest 14 are kept; older ones go to the Drive bin (recoverable there for 30 days). |
| There is no internet | The backup on this computer is made anyway. The upload is tried again an hour later. Settings says what happened. |
| **Back up now** in Settings | A backup is made within a minute. |

AssetFlow asks Google only for permission to see **the files it puts in the Drive itself** (`drive.file`). It cannot see, read or change anything else there. Nothing is sent to Google until an account is linked.

## Linking a computer

1. Open **Settings**, section **Google Drive backups**.
2. If it asks for a **Client ID** and **Client secret**, enter the Google sign-in key (see "One-time setup" below). This is needed once per computer.
3. Choose a **backup password** (at least 10 characters) and type it twice. **Write it down and keep it somewhere safe.** Without it the copies in Drive cannot be opened, by you or anyone else.
4. Choose **Sign in with Google**. Your web browser opens at Google's sign-in page. Sign in with the account whose Drive should hold the backups and allow access.
5. The browser says "AssetFlow is linked". Back in AssetFlow, Settings shows the linked account.

To stop, choose **Unlink**. The copies already in Drive stay there.

## Getting a backup back from Drive

1. In Google Drive, open **AssetFlow backups** and download the copy you want (a `.afbackup` file).
2. In AssetFlow, choose **File → Unlock a Drive backup…**, pick the file, and type the backup password.
3. Choose **File → Put a backup back…** and pick the unlocked folder (it is in `Documents\Asset Management backups`).

This works on any computer with AssetFlow, including a new one: only the file and the password are needed.

## One-time setup: the Google sign-in key

Google requires every program that signs people in to have its own key. You make it once, in your own Google account, and use the same key on every computer.

1. Go to <https://console.cloud.google.com/> and sign in. Create a project, for example "AssetFlow".
2. **APIs & Services → Library**: search for **Google Drive API** and choose **Enable**.
3. **APIs & Services → OAuth consent screen** (also called "Google Auth Platform"):
   - User type **External** (or **Internal** if everyone uses the same Google Workspace organisation).
   - App name "AssetFlow", your email as support and developer contact.
   - Scopes: add `.../auth/drive.file`, `openid` and `email`.
   - Publishing status: choose **Publish app** ("In production"). Left in "Testing", Google cancels the link after 7 days and only listed test users can sign in. `drive.file` does not need Google's review.
4. **APIs & Services → Credentials → Create credentials → OAuth client ID**, application type **Desktop app**, name "AssetFlow desktop". Google shows a **Client ID** (ending in `.apps.googleusercontent.com`) and a **Client secret**.
5. Enter both under Settings → Google Drive backups on each computer.

Google states that a desktop program's client secret cannot be kept secret, so it is not treated as one: it only identifies the program to Google. The key that gives access to a Drive is the one each person gets when they sign in, and that one is kept sealed with Windows data protection on their computer.

For a build that has the key built in, set `AM_GOOGLE_CLIENT_ID` and `AM_GOOGLE_CLIENT_SECRET` in the environment the program runs in; Settings then skips step 2.

## Not built

A shared weekly Google Sheet is planned but not built. Only backups use Google Drive.
