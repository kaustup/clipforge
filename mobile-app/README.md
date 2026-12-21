# ClipForge mobile (Android)

The mobile app is the same animated web UI wrapped with Capacitor. Video
processing (yt-dlp / ffmpeg / Whisper) runs on your PC — the phone sends the
job over your network and downloads the finished clips.

## Build the APK

Requires Node 20+, **JDK 21** (Capacitor 9 fails on Java 17 with
`invalid source release: 21` — e.g. portable Temurin 21 in `tools\jdk21` with
`JAVA_HOME` pointing at it) and the Android SDK (`ANDROID_HOME` set, e.g. `C:\Android\sdk`).

```powershell
npm install
npm run apk          # syncs ../frontend into the app and builds a debug APK
# APK lands in:  android\app\build\outputs\apk\debug\app-debug.apk
```

Release build: in `android\app\build.gradle` set a signing config, then
`gradlew.bat assembleRelease`.

## Use it

1. Start ClipForge on the PC (`python desktop.py`, `server.py`, or `ClipForge.exe`)
   — it listens on port 8765 for the whole LAN.
2. On the phone: open the app → ⚙ Settings → enter the PC address
   (`http://<pc-ip>:8765`, shown in the PC app / server console, or scan the QR code there).
3. Paste a link or upload a video, set ranges, tap **GENERATE CLIPS**.
   Finished clips stream back to the phone's library for preview/download.

No server address typed? If you open the PC server URL directly in your phone
browser instead, you can install ClipForge as a PWA (Add to Home Screen) and
skip the APK entirely.
