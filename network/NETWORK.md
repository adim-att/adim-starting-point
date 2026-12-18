# Every network request the program makes

The program has no telemetry, analytics, crash reporting, advertising or third-party libraries that contact the internet. The only code that makes requests is `core/service.js` (via `fetchFn`) and `core/update-check.js`. The window itself loads only local files (Content-Security-Policy `connect-src 'self'`).

| When | To | Method | Sent |
|---|---|---|---|
| Activate, release or move a license; check about every 6 hours while open | `https://license.adim.cc/v1/...` | POST, JSON | License key or signed token, random installation ID, the fixed label `Linux computer`, app version. Never lists, names or the computer's real name. |
| Ask for a free 30-day trial (Account screen, only when there is no license) | `https://license.adim.cc/v1/trial` | POST, JSON | The email address typed by the user, the random installation ID, the confirmation that the user lives in an EU country, the fixed label `Linux computer`. The key is emailed, never returned to the program. |
| Withdraw from the app | `https://license.adim.cc/v1/withdraw` | POST, JSON | The email address, the license key and the statement. The server accepts a withdrawal only when the email and the key belong together |
| Check for updates (once a day at start, can be switched off) | `https://asp.adim.cc/updates/latest.json` and `latest.json.sig` | GET | Nothing |

Phone and sync (errand mode) makes **no network request**. It reads and writes one encrypted file in a folder on the user's own computer (`core/syncfile.js`, described in `SYNC-FORMAT.md`). Any program that copies that folder (Dropbox, Nextcloud, Syncthing) is separate from this program. Desktop reminders use the local desktop notification service and contain a fixed generic text.

The program keeps a list of its last 60 requests (`network-log.json`) and shows it to the user on the Account screen.
