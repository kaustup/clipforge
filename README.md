# ✂️ CLIPFORGE 2.0 — AI Video Clipper for PC & Mobile

Paste a YouTube link + time ranges → ClipForge downloads just those sections,
transcribes locally with Whisper, burns animated captions, and exports ready-to-post clips.

**One animated UI, three ways to run it:**

| | How |
|---|---|
| 💻 **PC app** | `ClipForge.exe` (PyInstaller, see below) — native window, or just the server |
| 📱 **Android app** | Capacitor APK in [`mobile-app/`](mobile-app/) |
| 🌐 **Phone browser / PWA** | Open the PC's LAN address on your phone and “Add to Home Screen” |

Processing (yt-dlp · ffmpeg · Whisper) runs **entirely on your PC** — nothing is
uploaded to a cloud service. The phone/browser is a remote control that talks
to the PC server over your Wi-Fi (port 8765).

## Quick start (PC)

Requirements: **Python 3.12**, **ffmpeg/ffprobe on PATH**
(`winget install Gyan.FFmpeg`), and on Windows the **Microsoft Visual C++
Redistributable 2015–2022 x64** (Whisper's `ctranslate2` needs
`MSVCP140.dll`/`VCRUNTIME140.dll` — subtitles fail without it).

```powershell
.\run.ps1                 # creates .venv, installs deps, starts the server
# → open http://127.0.0.1:8765   (phone: the http://<your-pc-ip>:8765 address it prints)
```

Or the native-window PC app:

```powershell
.\.venv\Scripts\python desktop.py
```

## Build the deliverables

```powershell
.\build_exe.ps1           # → dist\ClipForge.exe  (bundles UI + yt-dlp.exe; uses PATH ffmpeg if not bundled)
cd mobile-app; npm install; npm run apk    # → android\app\build\outputs\apk\debug\app-debug.apk
```

## Features

- **Inputs:** YouTube/any yt-dlp link (with thumbnail + chapter info), file
  upload (drag & drop), or a local file path on the PC
- **Ranges:** one per line (`00:04:45 - 00:05:45`), lone timestamp = +60s,
  tap-a-chapter to fill, one-tap split-by-chapters, +15/+30/+60s chips
- **Presets:** Reels/TikTok 9:16, YouTube 16:9, Square 1:1, Story 4:5, Original
  — 1080p/720p/480p/Original, with a live karaoke caption preview that morphs to the aspect
- **Captions:** AI subtitles (Whisper tiny→large-v3, auto-detect + 13 languages,
  optional translate-to-English) in 4 styles — **Bold** word-highlight, **Neon** glow,
  **Clean**, **Minimal** — × 6 highlight colours, with SRT/VTT/styled-ASS sidecars
- **Extras:** audio-only MP3 mode, loudness normalisation, poster thumbnails,
  job queue with cancel
- **Library vault:** every finished clip is copied (hardlinked) into
  `data/library/` with a SHA-256 manifest and a full snapshot of its settings.
  Delete the file in the output folder and the Library still plays/downloads
  it — or **Re-run** it to re-cut from the original source. Search, filter
  (video/audio/original-deleted), sort, in-app player. Older clips found in
  the output folder are imported automatically on startup.
- **Security:** the server generates a per-install token (`data/.token`).
  This PC connects automatically; phones/other browsers present the token
  (the Settings QR code carries it, or paste it in Settings). Host-header
  allowlist, locked CORS, home-confined output folders, upload type/size
  limits, rate limiting, and security headers throughout.
- **Phone connect:** QR code in Settings, server-address + token settings in the mobile app

Alternative to the old form: `clipforge.py` now launches the PC app above —
the engine lives in `core.py`, the server in `server.py`, the UI in `frontend/`.

## Layout

```
core.py        engine: yt-dlp download-sections, faster-whisper, ASS/SRT/VTT, ffmpeg render
vault.py       local clip library: managed copies + SHA-256 index + job snapshots in data/library/
server.py      FastAPI server (jobs, uploads, metadata, files, library) + LAN serving, token-secured
frontend/      animated PWA UI (also the Capacitor webDir)
desktop.py     PC app: local server + native Qt WebEngine window (browser fallback)
clipforge.spec PyInstaller build for ClipForge.exe
mobile-app/    Capacitor Android project (appId com.clipforge.app)
```

## Notes

- First subtitle run downloads the Whisper model once (~75 MB for `base`); after that it's offline.
- The server binds `0.0.0.0` so your phone can reach it — keep it on your own Wi-Fi/Tailscale.
- Output defaults to `~/Videos/ClipForge`; change it in the UI per job.
