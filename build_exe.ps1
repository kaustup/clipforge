# Build ClipForge.exe (PC app). Run from this folder:  powershell -ExecutionPolicy Bypass -File .\build_exe.ps1
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

if (-not (Test-Path .venv)) { py -3.12 -m venv .venv }
.\.venv\Scripts\python -m pip install --upgrade pip
.\.venv\Scripts\python -m pip install -r requirements.txt pyinstaller

# Bundle the standalone yt-dlp.exe (the pip module can't run as a subprocess inside the exe)
New-Item -ItemType Directory -Force tools | Out-Null
if (-not (Test-Path tools\yt-dlp.exe)) {
  Invoke-WebRequest "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe" -OutFile tools\yt-dlp.exe
}
# Optional: drop ffmpeg.exe/ffprobe.exe into tools\ to bundle them too (else app uses PATH).

.\.venv\Scripts\pyinstaller --noconfirm clipforge.spec
Write-Host "`nPC app built: dist\ClipForge.exe"
Write-Host "Note: needs ffmpeg on PATH unless ffmpeg.exe/ffprobe.exe were placed in tools\ before building."
