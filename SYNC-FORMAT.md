# The Adim Starting Point sync file (format 1)

This document describes the file that "Phone and sync" (errand mode) writes into a folder you chose, and that the phone page reads and writes. It is published so you can check what is in the file and who can read it, and so that other tools can read your own data from it.

**License of this document:** [Creative Commons Attribution-NonCommercial-ShareAlike 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/) (CC BY-NC-SA 4.0), the same as the articles on [adim.cc](https://adim.cc). The program, its name and its logo are not covered by that license.

## What it is for

One place holds your data at a time. On the computer you press "Take my data out": the app writes an encrypted copy into the sync file and becomes read-only (the *errand* is on). On the phone you open the file, edit, and "Check in", which makes a new file with a higher version number. Back on the computer you press "Bring it back": the app opens the new file and replaces its data (after taking a snapshot). The file travels through a folder that your own sync tool (Dropbox, Nextcloud, Syncthing and so on) keeps up to date. The app and the phone page make no network request for it.

## File name

`adim-starting-point.sync.r<rev>.json`, where `<rev>` is the version number (older versions of the app wrote `adim-starting-point.sync.json`; both are read). Because every write has its own name, a sync tool never has to replace or rename a file. The computer looks at every file in the folder whose name starts with `adim-starting-point`, contains `sync` and ends with `.json`, ignores anything that is not a valid sync file, and uses the one with the highest `state.rev`. Copies that sync tools make ("... (1)", "conflicted copy") are therefore harmless.

## Layout

A single JSON object:

```json
{
  "app": "adim-starting-point",
  "format": "sync",
  "syncVersion": 1,
  "state": { "mode": "errand", "rev": 3, "writer": "desktop", "updated": "2026-12-19T10:00:00.000Z", "holder": "Phone" },
  "kdf":    { "alg": "PBKDF2-SHA256", "iter": 600000, "salt": "<base64, 16 bytes>" },
  "cipher": { "alg": "AES-256-GCM", "iv": "<base64, 12 bytes>" },
  "payload": "<base64: ciphertext followed by the 16-byte GCM tag>"
}
```

* `state` is **not secret**. It lets the app tell, without the passphrase, which file is newest and whether the data is out.
  * `mode`: `"errand"` (the data is on the phone) or `"home"` (the data is on the computer).
  * `rev`: whole number, starts at 1, goes up by at least 1 with every write by either side.
  * `writer`: `"desktop"` or `"phone"`.
  * `updated`: ISO 8601 time of the write.
  * `holder`: a short label, for display only.
* The `payload` is encrypted. A new random `salt` and `iv` are made on **every write**.

## Encryption

1. The key is `PBKDF2-HMAC-SHA256(passphrase, salt, iter)`, 256 bits. The passphrase is Unicode-normalised (NFKC) and encoded as UTF-8. `iter` is 600,000 when writing. A reader accepts 200,000 to 5,000,000 and refuses anything outside that range.
2. The payload is `AES-256-GCM(key, iv, plaintext, aad)` with a 128-bit tag appended to the ciphertext.
3. `aad` (the additional authenticated data) is the UTF-8 text `asp-sync-1|<rev>|<mode>|<writer>|<updated>`, built from `state` (`holder` is only a display label and is not part of it). Changing the plain `state` of a file therefore makes the decryption fail: nobody can turn a file that says "data is out" into one that says "data is home", or change its version number, without the passphrase.
4. The plaintext is the UTF-8 JSON `{ "data": <your data, the same layout as an export>, "savedAt": "<updated>" }`.

A wrong passphrase and a changed file are indistinguishable by design: both fail the GCM tag check.

## The calendar file (format 1, `"format": "calendar"`)

The optional two-way calendar sync uses a second, smaller file in the same folder: `adim-starting-point-calendar-sync.r<rev>.json`. It has the same layout and the same encryption as above, with these differences:

* `"format": "calendar"`, and `state.mode` is always `"home"`. A reader of the main sync file ignores calendar files, and the calendar reader ignores main files.
* The `aad` is `asp-cal-1|<rev>|<mode>|<writer>|<updated>`.
* The plaintext is `{ "data": { "calendar": { "events": [...], "deleted": [{ "id": "...", "ts": <ms> }] } }, "savedAt": "<updated>" }`. `events` are the calendar events as in an export; `deleted` are tombstones, kept 90 days.
* **Both sides may write at any time.** A writer reads every calendar file in the folder, merges them (per event the newest `updated` wins, a deletion wins over an older edit), writes one new file with `rev = highest rev read + 1`, and then removes only the files it read and merged. A file it has not read is never removed.
* The same sync passphrase protects both files.

## What the passphrase is

A separate **sync passphrase** (8 characters or more), chosen when you first take your data out. It is never stored by the app or the phone page; you type it each time. It is not your app passphrase. Anyone who gets the file and can guess the passphrase can read your data, so use a strong one. The number of PBKDF2 rounds only slows guessing down; it does not replace a good passphrase.

## What a sync provider can see

That the file exists, its size and when it changed, and the plain `state` (version, who wrote it last, whether the data is out). Not your data.

## Reference code

`core/syncfile.js` (this repository) is the complete reader and writer. It uses only the Web Crypto API, so the same file runs in the desktop program and in the browser. The phone page is a static page that contains that same file.

## Limits

The "one place at a time" rule is kept by the file, not by a server. The program refuses to edit while its own state says the data is out, but it cannot stop you from copying an old file back or editing a copy elsewhere. If two devices write at the same time, the one with the higher `rev` wins and the other's changes are not merged. (The calendar file is the exception: it is merged, see above.)
