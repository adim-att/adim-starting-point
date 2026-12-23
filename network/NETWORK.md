# Every network request the program makes

The program has no telemetry, analytics, crash reporting, advertising or third-party libraries that contact the internet. The code that makes requests is `core/service.js` (via `fetchFn`), `core/update-check.js`, and, only for an AI on the same computer, `core/ai-rpc.js`. The window itself loads only local files (Content-Security-Policy `connect-src 'self'`).

| When | To | Method | Sent |
|---|---|---|---|
| Activate, release or move a license; check about every 6 hours while open | `https://license.adim.cc/v1/...` | POST, JSON | License key or signed token, random installation ID, the fixed label `Linux computer`, app version. Never lists, names or the computer's real name. |
| Ask for a free 30-day trial (Account screen, only when there is no license) | `https://license.adim.cc/v1/trial` | POST, JSON | The email address typed by the user, the random installation ID, the confirmation that the user lives in an EU country, the fixed label `Linux computer`. The key is emailed, never returned to the program. |
| Open the Account screen with a paid license (at most once a minute, to see whether a cloud account is available) | `https://license.adim.cc/v1/cloud/status` | POST, JSON | The signed license token only. The answer says whether the cloud is available, whether the license is eligible, a masked form of the license email (`b*****@example.com`) and the user name if an account exists. |
| Press **Create my cloud account** (paid license only) | `https://license.adim.cc/v1/cloud/create` | POST, JSON | The signed license token and the user name the user typed. The license server asks a Nextcloud for the account; the program never sends or receives a password (Nextcloud emails the user a link to choose it). |
| Withdraw from the app | `https://license.adim.cc/v1/withdraw` | POST, JSON | The email address, the license key and the statement. The server accepts a withdrawal only when the email and the key belong together |
| Check for updates (once a day at start, can be switched off) | `https://asp.adim.cc/updates/latest.json` and `latest.json.sig` | GET | Nothing |

When the license server is in maintenance mode it answers these requests with HTTP 503 and `{"error":"maintenance","message":...,"until":...}`, and the program shows the message. Apps that already have a license keep working (the token is valid for weeks).

Phone and sync (errand mode) makes **no network request from the desktop app**, apart from the cloud-account calls above, which are only about the license. It reads and writes encrypted files in a folder on the user's own computer (`core/syncfile.js`, described in `SYNC-FORMAT.md`). Any program that copies that folder (Nextcloud, Dropbox, Syncthing) is separate from this program.

**The phone page** (`https://asp.adim.cc/phone/`, code in `phone/`) is a web page, not the desktop app. It holds the user's data and sync passphrase in the browser's memory only, and sends nothing to asp.adim.cc except the ordinary requests for its own files. If the user presses Connect:

| To | Method | Sent |
|---|---|---|
| The Nextcloud address the user typed, `.../remote.php/dav/files/<user>/<folder>/` | PROPFIND, GET, PUT, DELETE (WebDAV), Basic authentication | The user name and an app password (held in memory only), and the encrypted sync file. DELETE is used only in calendar-only mode, for older `adim-starting-point-calendar-sync.r<rev>.json` files the page has just read and merged. |
| Dropbox (`api.dropboxapi.com`, `content.dropboxapi.com`), only if a Dropbox app key is configured in `phone/config.json` | POST (OAuth 2 with PKCE, then file list, download, upload) | A short-lived access token and the encrypted sync file, limited to the app's own folder. |

The `phone/.htaccess` widens the page's Content-Security-Policy to `connect-src 'self' https:` for that folder only, because the cloud address is the user's choice; scripts are still limited to `script-src 'self'`. `phone/sw.js` is a service worker whose only job is to receive a file shared to the page and hand it over once; it does not cache the site or run in the background. Desktop reminders use the local desktop notification service and contain a fixed generic text.

**The calendar** (desktop) adds no network request. Reminders are local desktop notifications. Importing, exporting and sharing read and write files the user chooses. The optional two-way calendar sync with the phone page reads and writes `adim-starting-point-calendar-sync.r<rev>.json` in the same local folder as Phone and sync (`core/service.js`, `calendar.sync.*`); the sync passphrase is held in memory only. The optional live `.ics` file is written to a local folder the user picks, unencrypted, off by default.

**The AI helper** (off by default) adds **no request to the internet**:

| What | Where | Sent |
|---|---|---|
| The connector for an AI program the user connects (Claude Desktop, Claude Code or another MCP program) | A **Unix socket file** `<data folder>/ai/asp-ai.sock` (folder mode 0700, file mode 0600), open only while the connector is switched on. Not a network port. The program the user connects starts `bridge/mcp-bridge.cjs`, which talks to the socket. | Only what the user allowed with the category switches (to-dos, calendar, notes, structure), never anything marked “keep away from any AI”. What the AI program then sends to its company is outside this program. |
| Chat with an AI on the same computer (Ollama, or an OpenAI-compatible server such as llama.cpp or LM Studio), only after the user set it up and tested it | `http://127.0.0.1:<port>` or `http://localhost:<port>` only. `localBase` in `core/ai.js` refuses every other address, and requests are made with `redirect: 'error'`. | The user's question and a text summary of the data the user allowed. |

Each of the local-AI requests is written to the program's own request list marked “(on this computer)”.

**Spell checking** (off by default, in Settings): on Linux the browser engine inside Electron downloads a dictionary for the user's language from Google the first time it is switched on. That is done by the engine, not by this program's code, and carries no text of the user's.

The program keeps a list of its last 60 requests (`network-log.json`) and shows it to the user on the Account screen.
