# Genna S3 Browser
A desktop app (Vite + Vue JS + Electron) for managing files in **S3-compatible object storage**. It is provider-agnostic: AWS S3, MinIO, Biznet Gio Object Storage, Cloudflare R2, Wasabi, DigitalOcean Spaces, Ceph RGW, and any other service that supports the S3 API.

Credentials entered by the user:

| Field | Example |
|-------|---------|
| S3 Endpoint | `https://s3.ap-southeast-1.amazonaws.com` (AWS), `https://minio.example.com` (MinIO), or the endpoint from your provider's portal |
| Region | `us-east-1` (default; use your provider's region if it has one) |
| Default bucket | `bucket-name` |
| Access Key | `xxxxx` |
| Secret Key | `xxxxx` |

Credentials must be stored securely by the app.

Design System: based on https://atlassian.design/components, renamed to "Genna Design System".
The app is packaged as a `.deb` file and can be installed on Ubuntu.

## Security (Secure Coding)

### Credential storage
- Store the Access Key and Secret Key with Electron `safeStorage` (encrypted via libsecret / GNOME Keyring on Ubuntu). Never store them in plaintext files, `localStorage`, or logs.
- If no keyring is available, show a warning and never silently fall back to plaintext.
- The Secret Key is never sent back to the renderer after saving; only a masked version is shown (e.g. `****abcd`).
- Provide a "Delete credentials" / logout action that removes the data from storage.

### Electron architecture
- `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webSecurity: true`.
- All S3 operations run in the **main process**; the renderer only calls a limited API through `preload` + `contextBridge` (never expose raw `ipcRenderer`).
- Validate every IPC argument in the main process (type, length, allowed characters). Check `event.senderFrame` so only the app window can call it.
- Use a strict Content Security Policy (`default-src 'self'`, no `unsafe-eval`, no `unsafe-inline` for scripts).
- Block navigation and new windows (`will-navigate`, `setWindowOpenHandler`); external links open via `shell.openExternal` only for validated `https:` URLs.
- Disable DevTools in production builds. Enable Electron Fuses (disable `RunAsNode` and `EnableNodeCliInspectArguments`, enable ASAR integrity).

### Input & data
- The endpoint must be `https://`; reject `http://` and validate the URL format.
- Sanitize file names/object keys on download: prevent path traversal (`../`), illegal characters, and overwriting files without confirmation.
- Never render file names or metadata as HTML (`v-html` is forbidden for data from S3).
- File preview: limit types and sizes; never execute downloaded files.
- Use short-lived presigned URLs for share links.

### Other
- Never log credentials, Authorization headers, or signed URLs.
- Error messages shown to the user are generic; technical details only go to a redacted local log.
- Dependencies: run `npm audit`, pin versions, update Electron regularly.
- Use AWS SDK v3 (`@aws-sdk/client-s3`) with `forcePathStyle` for compatibility with various S3 providers.

## UI
- Follow the Genna Design System (Atlassian-based): color tokens, typography, 8px spacing grid, icons, and components (Button, Textfield, Modal, Flag/Toast, Table, Breadcrumbs, Spinner, Empty State).
- Support **Light & Dark mode** (follows the system theme, can be changed manually).
- Layout: sidebar (buckets/connections), header (breadcrumb path + search + actions), main area (file list), optional file detail panel on the right.
- File list views: **List** (name, size, type, modified date columns) and **Grid** (thumbnails for images).
- Icons per file type (folder, image, video, document, archive, etc.).
- Human-readable file sizes (KB/MB/GB); dates formatted in the user's system locale.
- Responsive to window size, with a minimum window width so the layout never breaks.
- Color contrast meets WCAG AA.

## UX
- **Onboarding**: first-run connection form with inline validation and a "Test connection" button before saving.
- Supports **multiple connection profiles** (save, select, edit, delete).
- **Multi-bucket**: within one connection (same endpoint + credentials) the bucket list is shown in the sidebar and can be opened directly. If the credentials lack `ListBuckets` permission, a bucket can be opened by typing its name ("Open another bucket…"). The last bucket & folder are remembered per connection.
- Folder navigation with breadcrumbs, back/forward buttons, and double-click to open folders.
- **Upload**: drag & drop files/folders, upload button, multipart upload for large files, per-file progress bar, cancel/retry.
- **Download**: choose save location, progress bar, download many files at once.
- File actions: create folder, rename, delete (with confirmation dialog), copy path/URL, generate a share link (presigned) with selectable expiry.
- Multi-select (Ctrl/Shift + click), select all, and right-click context menu.
- Search/filter in the current folder and sorting per column.
- Pagination / infinite scroll for buckets with many objects (using `ContinuationToken`).
- Quick preview for images, text, and PDF.
- **Clear feedback**: loading skeletons, empty states ("This folder is empty"), success/failure toasts, error messages that explain the fix (e.g. "Invalid credentials. Check your Access Key").
- Offline / dropped-connection handling with a retry option.
- Keyboard shortcuts: `Delete` delete, `F2` rename, `Ctrl+A` select all, `Ctrl+F` search, `Enter` open, `Backspace` go up a folder.
- Accessibility: full keyboard navigation, visible focus state, ARIA labels.
- Remember user preferences (theme, view mode, last opened folder) — never sensitive data.
- Interface language: English.

## Packaging
- Build a `.deb` with `electron-builder` (target `deb`, category `Utility`, app icon, name "Genna S3 Browser").
- Include the `libsecret-1-0` dependency in the `.deb` package so `safeStorage` works.

## Installation (Ubuntu)

Installer file: `genna-s3-browser_<version>_amd64.deb` (download from the GitHub **Releases** page, or build it yourself into the `release/` folder).
Supports Ubuntu 22.04 and later (64-bit / amd64).

### Option 1 — Graphical (double-click)

1. Download `genna-s3-browser_<version>_amd64.deb`.
2. Open the **Downloads** folder in Files (Nautilus).
3. Right-click the `.deb` file → **Open With → App Center** (Ubuntu 24.04+) or **Software Install** (Ubuntu 22.04).
4. Click **Install**, then enter your account password.
5. When done, open the application menu (the **Super** / ⊞ key) and search for **Genna S3 Browser**.

> If App Center refuses to open a local `.deb` file, use Option 2 (terminal).

### Option 2 — Terminal

```bash
cd ~/Downloads
sudo apt update
sudo apt install ./genna-s3-browser_<version>_amd64.deb
```

Use `./` in front of the file name so `apt` installs the local file **with all its dependencies** (including `libsecret-1-0` for secure credential storage).

Run the app:

```bash
genna-s3-browser
```

Alternative with `dpkg` (if `apt` is not available):

```bash
sudo dpkg -i genna-s3-browser_<version>_amd64.deb
sudo apt -f install        # install missing dependencies
```

### Update & uninstall

```bash
# Update: just install the new .deb; saved connections are kept
sudo apt install ./genna-s3-browser_<new-version>_amd64.deb

# Uninstall the app
sudo apt remove genna-s3-browser

# (Optional) also remove saved connections & preferences
rm -rf ~/.config/"Genna S3 Browser"
```

### Troubleshooting

| Problem | Solution |
|---------|----------|
| Warning **"System keyring unavailable"** | Install & enable a keyring: `sudo apt install gnome-keyring libsecret-1-0`, then log out and back in. Without a keyring, credentials are only kept while the app is open. |
| App won't open / sandbox error | Reinstall via `apt` so the post-install script (AppArmor profile & `chrome-sandbox`) runs: `sudo apt install --reinstall ./genna-s3-browser_<version>_amd64.deb` |
| `apt` says **"is already the newest version"** and installs nothing | The `.deb` version equals the installed one. Bump `version` in `package.json` before rebuilding, or force a reinstall: `sudo apt install --reinstall ./genna-s3-browser_<version>_amd64.deb` |
| "Cannot connect to the server" | Check your internet connection and make sure the endpoint starts with `https://`. |
| "Invalid credentials" | Double-check the Access Key & Secret Key in your storage provider's console/portal. |

---

## Building from Source (GitHub)

### General requirements

- **Node.js 20 LTS or newer** (22/24 recommended) + npm — https://nodejs.org
- **Git**
- Internet connection (to download Electron & packaging tools on the first build)
- About 2 GB of disk space

### Get the source code

```bash
git clone https://github.com/<username>/genna-s3-browser.git
cd genna-s3-browser
npm ci            # install dependencies exactly as in package-lock.json
npm test          # make sure unit tests pass
```

> If Electron fails to download during `npm ci` (e.g. because npm blocks install scripts), run: `node node_modules/electron/install.js`

Try the app without building an installer:

```bash
npm start
```

> VS Code users: run `unset ELECTRON_RUN_AS_NODE` in the VS Code terminal before `npm start` (VS Code sets this variable, which makes Electron run as plain Node). Packaged builds are unaffected because the `RunAsNode` fuse is disabled.

All build output goes to the **`release/`** folder. Build **on the target OS** (Linux on Linux, Windows on Windows, macOS on a Mac).

> To publish the `.deb` and `.exe` from GitHub instead of building locally, see [Automated release (GitHub Actions)](#automated-release-github-actions).

### 1. Linux / Ubuntu (`.deb`)

```bash
# Ubuntu / Debian
sudo apt update
sudo apt install -y git curl build-essential
# Node.js 22 LTS via NodeSource (or use nvm)
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs

git clone https://github.com/<username>/genna-s3-browser.git
cd genna-s3-browser
npm ci
npm run dist:linux
```

Output: `release/genna-s3-browser_<version>_amd64.deb` → install with `sudo apt install ./release/genna-s3-browser_<version>_amd64.deb`.
A portable (no-installer) version is also available at `release/linux-unpacked/genna-s3-browser`.

### 2. Windows (`.exe` installer)

Run on **Windows 10/11 (64-bit)** using PowerShell:

```powershell
# Install Node.js LTS & Git (or download manually from nodejs.org & git-scm.com)
winget install OpenJS.NodeJS.LTS
winget install Git.Git
# Close and reopen PowerShell so PATH is refreshed

git clone https://github.com/<username>/genna-s3-browser.git
cd genna-s3-browser
npm ci
npm run dist:win
```

Output: `release\Genna S3 Browser Setup <version>.exe` — an installer that lets you choose the install folder and creates a desktop shortcut.

Notes:
- Credentials are encrypted with **Windows DPAPI** (automatic, no setup needed).
- The installer is not code-signed, so Windows SmartScreen may show **"Windows protected your PC"** → click **More info → Run anyway**. For public distribution, use a code signing certificate (see the electron-builder docs: *Code Signing*).
- **Building from Linux** (no Windows PC) — pick one:
  - **`.exe` installer** — requires **Wine**, because NSIS has to run a Windows program to build the uninstaller. Without Wine you get the error `wine process failed ENOENT`.
    ```bash
    sudo apt install wine
    wine --version        # make sure it is installed
    npm run dist:win
    ```
  - **Portable `.zip`** — no Wine needed:
    ```bash
    npm run dist:win:portable
    ```
    Output: `release/Genna S3 Browser-<version>-win.zip`. Extract on Windows and run `genna-s3-browser.exe`. Because it is built without Wine, the icon & version info in the `.exe` file are Electron's defaults (the app window icon is still correct).

### 3. macOS (`.dmg`)

Run on a **Mac** (Intel or Apple Silicon) with macOS 12 or later. `.dmg` builds only work on macOS.

```bash
# Xcode Command Line Tools (includes git & build tools)
xcode-select --install
# Node.js via Homebrew (https://brew.sh) or download from nodejs.org
brew install node

git clone https://github.com/<username>/genna-s3-browser.git
cd genna-s3-browser
npm ci
npm run dist:mac
```

Output: `release/Genna S3 Browser-<version>-arm64.dmg` (Apple Silicon) or `...-x64.dmg` (Intel).
To build both at once: `npx vite build && npx electron-builder --mac dmg --x64 --arm64`.

Notes:
- Credentials are encrypted with the **macOS Keychain**; on first use macOS asks for Keychain access → choose **Always Allow**.
- The app is not signed or notarized by Apple, so Gatekeeper blocks it on first launch. Fix: open **System Settings → Privacy & Security → Open Anyway**, or from the terminal:
  ```bash
  xattr -dr com.apple.quarantine "/Applications/Genna S3 Browser.app"
  ```
  Public distribution requires an Apple Developer account (signing + notarization).

### Build command summary

| Command | Build platform | Output in `release/` |
|---------|----------------|----------------------|
| `npm run dist:linux` | Linux | `genna-s3-browser_<version>_amd64.deb` |
| `npm run dist:win` | Windows (or Linux + Wine) | `Genna S3 Browser Setup <version>.exe` |
| `npm run dist:win:portable` | Windows / Linux (no Wine) | `Genna S3 Browser-<version>-win.zip` |
| `npm run dist:mac` | macOS | `Genna S3 Browser-<version>-<arch>.dmg` |
| `npm start` | all | runs the app without an installer |
| `npm test` | all | validation & security unit tests |

### Versioning (automatic)

Every `npm run dist*` automatically **bumps the patch number** in `package.json` (and `package-lock.json`) before building, e.g. `0.1.1 → 0.1.2 → 0.1.3`. The new version is used for the installer name & metadata, so `apt` always treats it as an update.

Replace `<version>` in the commands above with the built version (see `ls release/`), e.g. `sudo apt install ./release/genna-s3-browser_0.1.2_amd64.deb`.

Bump the version manually (without building):

```bash
npm version patch --no-git-tag-version   # 0.1.2 -> 0.1.3  (small fix)
npm version minor --no-git-tag-version   # 0.1.3 -> 0.2.0  (new feature)
npm version major --no-git-tag-version   # 0.2.0 -> 1.0.0  (first stable / breaking change)
```

Build without bumping the version (e.g. for testing): `npx vite build && npx electron-builder --linux deb`.

> If a build fails, the version has still been bumped — that's fine, the next build uses the following number. Clean old files out of `release/` occasionally so they don't pile up.

### Automated release (GitHub Actions)

The workflow [`.github/workflows/release.yml`](.github/workflows/release.yml) builds the installers on GitHub's runners, so you don't need a Windows machine or Wine:

| Runner | Output |
|--------|--------|
| `ubuntu-latest` | `genna-s3-browser_<version>_amd64.deb` |
| `windows-latest` | `Genna S3 Browser Setup <version>.exe` |

Each run installs dependencies with `npm ci`, runs `npm test`, then builds. A failing test stops the release.

**Publish a release** (run on your machine, from `main` with everything committed):

```bash
git pull
npm version patch          # or: minor / major
git push --follow-tags     # pushes the commit and the tag; the tag starts the build
```

`npm version` bumps `package.json`, commits, and creates the tag `v<version>`. Pick the level by what changed:

| Command | Example (from 0.1.1) | Use for |
|---------|----------------------|---------|
| `npm version patch` | 0.1.1 → **0.1.2** | Bug fixes, no new features |
| `npm version minor` | 0.1.1 → **0.2.0** | New features, nothing breaks for users |
| `npm version major` | 0.1.1 → **1.0.0** | First stable release, or breaking changes after it |
| `npm version 0.3.0` | 0.1.1 → **0.3.0** | Set an exact version |

All levels start the same build: any tag matching `v*` does. After about 10 minutes a new Release named `v<version>` appears on the repository's **Releases** page with its own `.deb` and `.exe`. Follow the progress in the **Actions** tab.

Each tag creates a **new** Release; older Releases and their files stay available. The newest one is marked **Latest**, and `https://github.com/<username>/genna-s3-browser/releases/latest` always points to it.

> **Beta:** versions below `1.0.0` are beta builds. Run `npm version major` (0.x → 1.0.0) for the first stable release. Earlier test builds were numbered 1.1.x; if one is installed, `apt` treats 0.x as a downgrade, so remove it first (`sudo apt remove genna-s3-browser`) or install with `sudo apt install --allow-downgrades ./genna-s3-browser_<version>_amd64.deb`.

No Release is created or updated when:
- `npm test` fails (the build stops).
- Only `git push` is run without `--follow-tags` (the tag stays on your machine).
- The workflow is started manually with **Run workflow** (files go to **Artifacts** only).

**Test build without a release:** open **Actions → Release → Run workflow**. The files are attached to that run under **Artifacts** (kept for 90 days); no Release is created.

Notes:
- Run `npm version` only once per release. If you also run `npm run dist:*` locally, it bumps the version again, so the local and GitHub version numbers will drift apart.
- Pushing to `main` without a tag does not start a build; only tags matching `v*` do.
- The `.exe` is not code-signed, so Windows SmartScreen shows an "unknown publisher" warning on first run (**More info → Run anyway**). Signing needs a code-signing certificate added as repository secrets (`CSC_LINK`, `CSC_KEY_PASSWORD`). Never commit the certificate file.
- `npm version` refuses to run with uncommitted changes. Commit first.
- Don't use `--no-git-tag-version` for a GitHub release: without a tag nothing is built.
- Wrong bump, **not pushed yet**: `git tag -d v<version>` then `git reset --hard HEAD~1` (discards uncommitted changes too).
- Wrong tag **already pushed**: `git push origin :refs/tags/v<version>` and `git tag -d v<version>`, then delete the Release on GitHub if one was created.

### Structure

| Path | Contents |
|------|----------|
| `electron/main.js` | Main process: window hardening, validated IPC, S3 operations, transfer queue |
| `electron/preload.js` | Narrow API via `contextBridge` |
| `electron/util.js` | Input validation, path sanitizing, error message mapping (tested in `test/`) |
| `src/style.css` | Genna Design System tokens & components (light/dark) |
| `src/components/` | `ConnectView` (manage connections), `Browser` (file browser), `Modal`, `Icon` |

### Notes
- Credentials are stored in `~/.config/Genna S3 Browser/profiles.bin`, encrypted with `safeStorage` (permission 600). If no keyring is available, credentials are kept in memory only.
- The ASAR integrity fuse is not yet supported by Electron on Linux, so it is not enabled (the fuse config applies to all platforms).
- Connections use `forcePathStyle: true` and `WHEN_REQUIRED` checksums for compatibility with AWS S3 and S3-compatible services (MinIO, Ceph, Biznet Gio, etc.).

## License

[MIT](LICENSE) © 2026 Eko Salvinus
