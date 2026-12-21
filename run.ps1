# Dev / quick start: server only (open the printed URL in a browser or on your phone)
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot
if (-not (Test-Path .venv)) {
  py -3.12 -m venv .venv
  .\.venv\Scripts\python -m pip install -r requirements.txt
}
# PC app window instead of browser:  .\.venv\Scripts\python desktop.py
.\.venv\Scripts\python server.py
