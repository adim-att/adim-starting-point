# Adim Starting Point: the parts you can inspect

[Adim Starting Point](https://asp.adim.cc) is a desktop to-do board for GNU/Linux (with a phone page for Android), sold by subscription. It is designed only for the GNU/Linux and Android ecosystem; there are no plans for Windows, Mac or iPhone versions, and running under Windows' WSL is not supported. The full program is not open source. This repository publishes the parts that decide whether you can trust it, so that customers, auditors and authorities can read them and check them:

**The story behind it:** [How I built Adim Starting Point](https://adim.cc/how-i-built-adim-starting-point/), where the idea came from, what it did for me, and how I built it.

| Folder | What it is |
|---|---|
| `engine/` | The formula engine: how ratings turn into "what needs attention first". Pure functions, with tests (`cd engine && node --test`). |
| `core/` | The data layer: data layout, migrations, snapshots and backup, the signed-update check, the offline license-token check (`verify.js`), the people list and the worked-through Insight screen (`insight.js`, `vcard.js`: pure calculation, no network), the optional reading of feeds you chose (`feeds.js`, off by default), and the optional AI helper (`ai.js`, `ai-rpc.js`, `ai-socket.js`). |
| `bridge/` | `mcp-bridge.cjs`: the tiny helper that an AI program you connect starts. It only passes messages between that program and a local socket file of the app. Nothing but Node's built-in modules. |
| `phone/` | The phone page at `asp.adim.cc/phone/`: the loader (`phone.js`), the cloud connectors (`cloud.js`, Nextcloud WebDAV and Dropbox, and the reader of the Nextcloud QR code), the optional remembered cloud login (`savedlogin.js`), the small service worker that receives a shared file (`sw.js`), the manifest and the per-folder `.htaccess`. The screens file (`app.js`) is the app's own UI and is not copied here; it is served as a plain file from the page. |
| `SYNC-FORMAT.md` | The format of the encrypted sync file used by "Phone and sync" (errand mode). Published under CC BY-NC-SA 4.0. The reader/writer is `core/syncfile.js`. |
| `network/` | `NETWORK.md`: every network request the app makes, what it sends, and where. |
| `release/` | The release tooling and the public release key, so you can verify a download. |
| `SECURITY.md` | How to report a vulnerability. |
| `SBOM.md` | What third-party software the app contains and under which licenses. |

## What this repository lets you check

1. **The app has no hidden data collection.** Search the code for `fetch(`: `core/service.js` and `core/update-check.js` talk to my servers, `core/feeds.js` (off by default; only when you press Refresh) reads only the `https://` feed addresses you typed and never follows a redirect, `core/ai-rpc.js` talks only to an address on the same computer (and refuses any other), and `network/NETWORK.md` lists every call.
2. **Your data stays local.** Nothing in `core/` sends your lists anywhere.
3. **Updates are safe.** `core/migrate.js` and `core/service.js` show the downgrade guard, the snapshots taken before updates and before data migrations, and the refusal to touch data that is newer than the app.
4. **A download is genuine.** See `release/VERIFY.md`.
5. **Your encrypted file has no back door.** `core/store.js` shows the format: a random data key encrypts the file (AES-256-GCM), and that key is stored locked under your passphrase and, if you made one, under your recovery key (scrypt). Nothing is sent to the server, so nobody but you can unlock it.
6. **Phone and sync makes no network request from the desktop app.** `core/syncfile.js` and the sync methods in `core/service.js` only read and write files in a folder the user chose. The files are encrypted (AES-256-GCM, PBKDF2-SHA256, 600,000 rounds) under a separate passphrase that is never stored. See `SYNC-FORMAT.md`. The phone page runs in the browser and talks only to the cloud the user connects (see `phone/cloud.js` and `network/NETWORK.md`).
7. **The AI helper is opt-in and permissioned; deleting always asks.** `core/ai.js` holds the permission checks (four category switches, a separate “allow changes” switch, and the “keep away from any AI” mark that wins over everything, so a marked item can be neither read nor changed), the description and the undo for each change, and the reader for a written list of changes. `core/ai-rpc.js` holds the waiting list (changes wait until the person accepts them; only the connector can be set to “apply at once”, with Undo; deletes and the finishing of a to-do that moves a rating always wait, and a copy of the data is saved before a delete is applied), and the local-only chat (`localBase` accepts only `http://127.0.0.1` or `localhost`, and redirects are refused; the chat can only propose changes, never apply them). `core/ai-socket.js` is the local socket (a file in the app’s own folder, mode 0600, open only while the connector is on). It makes no network connection for the connector. What an AI program does with data it reads is under that company’s terms, not this program’s.
8. **The language setting makes no network request.** The app and the phone page are available in English, Lithuanian and Arabic (right to left). The language is chosen from the computer's language or in Settings, is stored only on the computer (and in the phone's browser), and the texts are files that are loaded from the app itself. `core/msg.js` shows how the few texts made inside `core/` are translated.
9. **The free trial asks for little.** The only extra request is `/v1/trial` (an email address and a random installation ID), listed in `network/NETWORK.md`.

## What is not here

The license server's secrets and customer data, the website's server settings, and the desktop app's user-interface code (it contains no data handling; it is the screens only) are not published. If you are a customer, auditor or authority and need to see more, write to the contact in `SECURITY.md`.

## License of this repository

See `LICENSE`. You may read, run the engine tests and verify. You may not copy it into another product or redistribute it.

This repository and the program are proprietary. They are separate from [adim.cc](https://adim.cc), whose articles and media are published under the Creative Commons license CC BY-NC-SA 4.0. That Creative Commons license does not apply to the program or the code in this repository. The one exception is `SYNC-FORMAT.md`, the written description of the sync file format, which is published under CC BY-NC-SA 4.0 (see the license line inside that file).

## Groups

Group Mode (the Groups screen) keeps a shared, signed record of what a group of adults voluntarily intend (rules the members confirm, decisions by vote, tasks, notices), in a folder that the members sync themselves. It makes no network request. The code is in `core/group-*.js`; how it works is described on https://asp.adim.cc/groups-technical.

Money (the Money screen, `core/money.js`) is a planning tool for figures the user types in: a day-by-day view for tight months (Fluctuation) and a monthly, yearly and five-yearly budget with a stockpile tracker (Budget). It makes no network request, never connects to a bank, never moves money, is not given to the AI helper, and is left out of the phone file unless the user switches that on. It is not financial advice.

The Tax planner (inside Money; `core/taxpack.js`, `core/taxdata.js`, `core/taxlt.js`) is an optional estimate for people working in Lithuania on an individual activity certificate (income tax, Sodra contributions, VAT, what is set aside and what is free to spend). The rates live in one rule pack with a source and a check date for each value, and some values are marked "needs confirmation". It makes no network request, reads no website, is not given to the AI helper, and is left out of the phone file unless the user switches that on. It is an estimate, not tax advice.