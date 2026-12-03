<div align="center">

# 👻 GhostVault

**Your files. Your rules. Zero traces.**

A sleek, single-user, zero-trace personal cloud vault with client-side AES-256 encryption, rich universal file previews, revocable Ghost Links, public embeds, and a fluid dark-mode UI.

[![Live Vault](https://img.shields.io/badge/Live-vault.kaifansari.me-a855f7?style=for-the-badge&logo=vercel&logoColor=white)](https://vault.kaifansari.me)
[![Author](https://img.shields.io/badge/Author-kaifansari.me-22d3ee?style=for-the-badge&logo=safari&logoColor=white)](https://kaifansari.me)
[![License: MIT](https://img.shields.io/badge/License-MIT-22d3aa?style=for-the-badge)](LICENSE)

</div>

---

## ✨ Highlights

### 🔒 Zero-Knowledge Stealth Encryption (AES-256-GCM)
- **In-Browser Encryption:** Toggle **Stealth Mode** to encrypt files locally with **AES-256-GCM** and **PBKDF2-SHA256** (`200,000` iterations) via the Web Crypto API before a single byte leaves your device (`.gvenc`).
- **RAM-Only Key Caching:** Optionally remember your passphrase for the current session in volatile memory — clear it in one click from the topbar pill.
- **In-Place Lock/Unlock:** Encrypt or decrypt existing vault files in-place without losing pins, tags, or notes.

### 📁 Full File & Folder Architecture
- **Direct Presigned Transfers:** Upload files up to **500 MB** (`100 MB` for browser-encrypted files) with concurrent chunked queue management, live speed/progress dock, and conflict resolution (*Skip*, *Keep Both*, *Replace*).
- **Nested Folders:** Create, rename, delete, navigate via breadcrumbs, and drag-and-drop files directly into folders or breadcrumb paths.
- **Smart Folder Uploads:** Drop entire directories with **Keep Exact Structure** or **Upload Flat** modes, plus automatic junk filtering (`node_modules`, `.git`, `.DS_Store`, `__pycache__`).
- **Bulk Operations:** Floating action island for multi-file **ZIP downloads**, **Move**, **Restore**, and **Delete**.
- **Organization & Metadata:** Pin files (`★`), organize with `#tags`, attach per-file notes, compute **SHA-256** checksums in-browser, and restore previous **Snapshots** (version history).

### 🔗 Ghost Links & Public Embeds
- **Ghost Links (`/s/...`):** Generate clean, revocable, expiring links (`10m`, `1h`, `24h`, `7d`) with optional **🔥 Burn After 1 Download** and **🔑 Password Protection**.
- **Public Embeds (`/p/...` & `/e/...`):** Publish permanent, revocable direct URLs and viewer pages with ready-to-copy HTML snippets (`<img>`, `<video>`, `<audio>`, `<iframe>`) for embedding assets on any webpage.

### 👀 Universal Preview & Live Editor
- **Code & Text:** Syntax highlighting (Prism), line numbers, word-wrap toggle, `Ctrl+F` in-file search, and live editing (`Ctrl+S`) with automatic snapshot backups (including encrypted `.gvenc` files).
- **Documents & Data:** Rendered Markdown, pretty-printed JSON, CSV/TSV & multi-sheet Excel (`.xlsx`/`.xls`), Word (`.docx`), ZIP archive tree inspector, SVG visual/code toggle, and sandboxed HTML preview.
- **Media:** Interactive Image Viewer (zoom, pinch-to-zoom, pan, rotate, fullscreen), native + `PDF.js` PDF renderer, and HTML5 audio/video playback.

### 🪦 The Graveyard (Trash Bin)
- Soft-deleted files and folders rest in **The Graveyard** for **7 days** before permanent removal.
- Restore individual/bulk items or burn everything immediately to reclaim quota.

### 🎨 Craft & Experience
- **Typography & Themes:** Crisp **Geist** + **Geist Mono** typography with **Violet** and **Matcha** themes (powered by circular View Transitions).
- **Interactive Mascot & Micro-Interactions:** Expressive Ghost mascot, Stealth Cloak ambient vignette, frosted decrypt reveal, sliding liquid pill indicators, and directional folder/preview transitions.
- **Zero-Friction Workflows:** Global drag-and-drop, `Ctrl+V` clipboard paste (files or text → instant note), Command Palette (`⌘K` / `Ctrl+K`), List/Grid views with lazy thumbnails, and installable **PWA** with Web Share Target support.

---

## ⌨️ Keyboard Shortcuts

| Shortcut | Action |
|---|---|
| `Ctrl / ⌘ + K` | Open Command Palette (fuzzy search files, folders & commands) |
| `/` | Jump to stash search bar (supports `#tag` filtering) |
| `Ctrl / ⌘ + Shift + L` | **Instant Panic Lock** (clears memory & locks vault immediately) |
| `Ctrl / ⌘ + V` | Paste clipboard files to upload, or text to create a quick note |
| `↑` / `↓` / `Home` / `End` | Navigate files and folders |
| `Enter` / `Shift + Enter` | Open folder or preview file / Download file |
| `Space` | Select / deselect focused file |
| `←` / `→` | Previous / next file in Preview modal |
| `Ctrl / ⌘ + F` | Find inside text/code preview |
| `Ctrl / ⌘ + S` | Save changes in live file editor |
| `Esc` | Close active modal, search, or preview |

---

## 🧱 Tech Stack

| Layer | Technology |
|---|---|
| **Backend** | FastAPI (Python 3.11+) deployed as Vercel Serverless Functions |
| **Frontend** | Modular Vanilla ES6+ JavaScript, HTML5, CSS3 (`Geist` & `Geist Mono`) |
| **Encryption** | Web Crypto API (`AES-256-GCM` + `PBKDF2-SHA256`) |
| **Auth & Security** | JWT (`HS256`), Argon2id password hashing, 5-attempt lockout with owner email OTP reset |
| **Storage** | S3-compatible Object Storage via direct presigned URLs (10 GB quota UI) |
| **Hosting** | Vercel ([vault.kaifansari.me](https://vault.kaifansari.me)) |

---

## 📁 Project Structure

```text
ghostvault/
├── api/
│   └── index.py           # FastAPI backend (auth, presigned URLs, shares, embeds, metadata, trash)
├── public/
│   ├── index.html         # Single-page app markup & modals
│   ├── style.css          # Theme tokens, glassmorphic UI & motion system
│   ├── sw.js              # Service Worker (PWA & Web Share Target)
│   ├── assets/            # Icons & favicons
│   └── js/
│       ├── api.js         # API client, session refresh, state & UI helpers
│       ├── app.js         # Core app logic, views, modals & keyboard navigation
│       ├── crypto.js      # Client-side AES-256-GCM encryption & SHA-256
│       ├── folders.js     # Directory traversal, breadcrumbs & folder modals
│       ├── preview.js     # Universal file previewer & live editor
│       └── uploads.js     # Concurrent upload queue, ZIP packer & conflict resolution
├── requirements.txt
├── vercel.json            # Routing & strict security headers (CSP, HSTS, etc.)
└── README.md
```

---

## 🚀 Local Setup

### 1. Clone the repository

```bash
git clone https://github.com/thekaifansari01/ghostvault.git
cd ghostvault
```

### 2. Create & activate a virtual environment

```bash
python -m venv .venv
```

- **Windows:** `.venv\Scripts\activate`
- **macOS / Linux:** `source .venv/bin/activate`

### 3. Install dependencies

```bash
pip install -r requirements.txt
```

### 4. Generate Password Hash & JWT Secret

Run a quick one-liner to generate your Argon2id password hash and a 64-byte JWT secret:

```bash
python -c "import secrets; from argon2 import PasswordHasher; print('APP_PASSWORD_HASH=' + PasswordHasher().hash('YourStrongPassword')); print('JWT_SECRET=' + secrets.token_urlsafe(64))"
```

### 5. Configure environment variables

Create a `.env` file in the root directory based on `.env.example` with your credentials, storage bucket keys, and optional SMTP/owner email settings for lockout OTP verification.

### 6. Run locally

```bash
uvicorn api.index:app --reload --port 8000
```

Open `http://localhost:8000` in your browser.

---

## ☁️ Deploying on Vercel

1. Push the repository to GitHub.
2. Import the project in the [Vercel Dashboard](https://vercel.com/new) with Framework Preset set to **Other**.
3. Add all required environment variables under **Project Settings → Environment Variables** (`Production`, `Preview`, `Development`).
4. Deploy — `vercel.json` automatically configures `/api/*`, `/s/*`, `/p/*`, `/e/*`, PWA routes, and strict security headers.

---

## 🛡️ Security Architecture

| Layer | Implementation |
|---|---|
| **Password Hashing** | Argon2id (never stored in plaintext) + constant-time verification |
| **Session Model** | Stateless JWT (`HS256`) stored **only in JS memory** — no cookies, no `localStorage`; auto-refreshes while active |
| **Brute-Force Lockout** | Locks vault after 5 failed attempts; requires 6-digit OTP sent to owner email to reset |
| **Client-Side Crypto** | AES-256-GCM with random 16-byte salt & 12-byte IV per file; passphrases never leave the browser |
| **HTTP Headers** | Strict Content-Security-Policy (CSP), `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer` |
| **Upload Limits** | Up to 500 MB per file (100 MB encrypted), 2,000 total files cap |

---

## 📜 License

Released under the **MIT License**.

---

<div align="center">

Built with 👻 by **[Kaif Ansari](https://kaifansari.me)**  
[GitHub](https://github.com/thekaifansari01/ghostvault) · [Website](https://kaifansari.me) · [Live Vault](https://vault.kaifansari.me)

</div>