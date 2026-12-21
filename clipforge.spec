# -*- mode: python ; coding: utf-8 -*-
"""ClipForge PC app build:  pyinstaller clipforge.spec   (see build_exe.ps1)
Bundles the web UI, yt-dlp.exe (tools/yt-dlp.exe, fetched by the build script) and,
if present, tools/ffmpeg.exe + tools/ffprobe.exe. Without bundled ffmpeg the app
uses ffmpeg from PATH. faster-whisper is collected so subtitles work out of the box.
"""
from pathlib import Path

from PyInstaller.utils.hooks import collect_all

root = Path(SPEC).parent if "SPEC" in dir() else Path.cwd()
datas = [(str(root / "frontend"), "frontend")]
binaries = []
for tool in ("yt-dlp.exe", "ffmpeg.exe", "ffprobe.exe"):
    p = root / "tools" / tool
    if p.exists():
        binaries.append((str(p), "."))

hidden = ["core", "server", "desktop", "uvicorn.logging", "uvicorn.protocols.http.auto",
          "uvicorn.protocols.websockets.auto", "uvicorn.lifespan.on", "qrcode", "qrcode.image.pil"]
for mod in ("faster_whisper", "ctranslate2", "yt_dlp", "curl_cffi"):
    try:
        d, b, h = collect_all(mod)
        datas += d; binaries += b; hidden += h
    except Exception:
        hidden.append(mod)

a = Analysis(
    [str(root / "desktop.py")],
    pathex=[str(root)],
    binaries=binaries,
    datas=datas,
    hiddenimports=hidden,
    hookspath=[], hooksconfig={}, runtime_hooks=[], excludes=[], noarchive=False, optimize=0,
)
pyz = PYZ(a.pure)
exe = EXE(
    pyz, a.scripts, a.binaries, a.datas, [],
    name="ClipForge",
    debug=False, bootloader_ignore_signals=False, strip=False, upx=True,
    upx_exclude=[], runtime_tmpdir=None, console=True, disable_windowed_traceback=False,
    argv_emulation=False, target_arch=None, codesign_identity=None, entitlements_file=None,
    icon=[str(root / "icon.ico")] if (root / "icon.ico").exists() else None,
)
