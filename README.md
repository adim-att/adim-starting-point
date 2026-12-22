# Adim Starting Point: the parts you can inspect

[Adim Starting Point](https://asp.adim.cc) is a desktop to-do board for GNU/Linux (with a phone page for Android), sold by subscription. It is designed only for the GNU/Linux and Android ecosystem; there are no plans for Windows, Mac or iPhone versions, and running under Windows' WSL is not supported. The full program is not open source. This repository publishes the parts that decide whether you can trust it, so that customers, auditors and authorities can read them and check them:

**The story behind it:** [How I built Adim Starting Point](https://adim.cc/how-i-built-adim-starting-point/), where the idea came from, what it did for me, and how I built it.

| Folder | What it is |
|---|---|
| `engine/` | The formula engine: how ratings turn into "what needs attention first". Pure functions, with tests (`cd engine && node --test`). |
| `core/` | The data layer: data layout, migrations, snapshots and backup, the signed-update check, the offline license-token check (`verify.js`). |
| `phone/` | The phone page at `asp.adim.cc/phone/`: the loader (`phone.js`), the cloud connectors (`cloud.js`, Nextcloud WebDAV and Dropbox), the small service worker that receives a shared file (`sw.js`), the manifest and the per-folder `.htaccess`. The screens file (`app.js`) is the app's own UI and is not copied here; it is served as a plain file from the page. |
| `SYNC-FORMAT.md` | The format of the encrypted sync file used by "Phone and sync" (errand mode). Published under CC BY-NC-SA 4.0. The reader/writer is `core/syncfile.js`. |
| `network/` | `NETWORK.md`: every network request the app makes, what it sends, and where. |
| `release/` | The release tooling and the public release key, so you can verify a download. |
| `SECURITY.md` | How to report a vulnerability. |
| `SBOM.md` | What third-party software the app contains and under which licenses. |

## What this repository lets you check

1. **The app has no hidden data collection.** Search the code for `fetch(`: `core/service.js` is the only place the app talks to the network, and `network/NETWORK.md` lists every call.
2. **Your data stays local.** Nothing in `core/` sends your lists anywhere.
3. **Updates are safe.** `core/migrate.js` and `core/service.js` show the downgrade guard, the snapshots taken before updates and before data migrations, and the refusal to touch data that is newer than the app.
4. **A download is genuine.** See `release/VERIFY.md`.
5. **Your encrypted file has no back door.** `core/store.js` shows the format: a random data key encrypts the file (AES-256-GCM), and that key is stored locked under your passphrase and, if you made one, under your recovery key (scrypt). Nothing is sent to the server, so nobody but you can unlock it.
6. **Phone and sync makes no network request from the desktop app.** `core/syncfile.js` and the sync methods in `core/service.js` only read and write files in a folder the user chose. The files are encrypted (AES-256-GCM, PBKDF2-SHA256, 600,000 rounds) under a separate passphrase that is never stored. See `SYNC-FORMAT.md`. The phone page runs in the browser and talks only to the cloud the user connects (see `phone/cloud.js` and `network/NETWORK.md`).
7. **The free trial asks for little.** The only extra request is `/v1/trial` (an email address and a random installation ID), listed in `network/NETWORK.md`.

## What is not here

The license server's secrets and customer data, the website's server settings, and the desktop app's user-interface code (it contains no data handling; it is the screens only) are not published. If you are a customer, auditor or authority and need to see more, write to the contact in `SECURITY.md`.

## License of this repository

See `LICENSE`. You may read, run the engine tests and verify. You may not copy it into another product or redistribute it.

This repository and the program are proprietary. They are separate from [adim.cc](https://adim.cc), whose articles and media are published under the Creative Commons license CC BY-NC-SA 4.0. That Creative Commons license does not apply to the program or the code in this repository. The one exception is `SYNC-FORMAT.md`, the written description of the sync file format, which is published under CC BY-NC-SA 4.0 (see the license line inside that file).
