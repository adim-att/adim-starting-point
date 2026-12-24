# Software bill of materials (v0.8.0, no new dependencies since 0.3.1)

The program's own code has **no third-party runtime dependencies** (no npm packages are bundled). It runs inside Electron, which bundles Chromium and Node.js. Their license texts ship inside every installer (`LICENSE.electron.txt` and `LICENSES.chromium.html`, in the install folder).

| Component | Role | License |
|---|---|---|
| Electron | Application shell | MIT |
| Chromium (inside Electron) | Renders the window | BSD-3-Clause and others, see `LICENSES.chromium.html` |
| Node.js (inside Electron) | Runs the program's code | MIT and others |
| electron-builder (build time only, not shipped) | Makes the installers | MIT |

Update this file when the Electron version changes (see `npm ls electron`).
