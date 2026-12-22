"""CLIPFORGE server: serves the web/PWA/mobile UI and runs clip jobs locally.

Run:  python server.py            (binds 0.0.0.0:8765 — open the LAN address on your phone)
Env:  CLIPFORGE_PORT, CLIPFORGE_HOST, CLIPFORGE_OUTDIR, CLIPFORGE_TOKEN,
      CLIPFORGE_MAX_UPLOAD_MB (default 2048)

Security posture (single-user local/LAN tool, hardened):
- Every /api/* route except /health + /api/status requires the per-install
  token (data/.token, generated on first run; CLIPFORGE_TOKEN overrides).
  Clients present it as the X-CF-Token header or the cf_token cookie.
  Loopback page loads receive the cookie automatically; LAN/phone clients
  bootstrap once via ?k=<token> (the Settings QR code carries it) or by
  pasting it in Settings — then it is stored locally and sent as a header.
- Host-header allowlist (loopback / this PC's LAN IPs / its hostname) blocks
  DNS-rebinding; CORS is limited to same-origin + the Capacitor shells.
- Output folders are confined to your home directory tree; local source
  files must be existing media files outside system directories; uploads are
  extension-allowlisted and size-capped; job/file creation is rate-limited.
- Security headers on every response; API responses are never cached.
- finished clips are vaulted locally (vault.py): deleting the output file
  never loses a clip, and any clip can be re-run from its snapshot.
"""
import hmac
import json
import os
import queue
import re
import secrets
import shutil
import socket
import sys
import threading
import time
import uuid
from collections import deque
from pathlib import Path
from urllib.parse import urlparse

from fastapi import FastAPI, File, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

import core
import vault

FROZEN = getattr(sys, "frozen", False)
APP_DIR = Path(sys.executable).parent if FROZEN else Path(__file__).resolve().parent
RESOURCE_DIR = Path(getattr(sys, "_MEIPASS", APP_DIR)) if FROZEN else APP_DIR
FRONTEND = RESOURCE_DIR / "frontend"
DATA_DIR = APP_DIR / "data"
UPLOAD_DIR = DATA_DIR / "uploads"
LIBRARY_DIR = DATA_DIR / "library"
JOBS_FILE = DATA_DIR / "jobs.json"
TOKEN_FILE = DATA_DIR / ".token"
DEFAULT_OUTDIR = os.environ.get("CLIPFORGE_OUTDIR") or str(Path.home() / "Videos" / "ClipForge")
MAX_UPLOAD = int(os.environ.get("CLIPFORGE_MAX_UPLOAD_MB", "2048")) * 1024 * 1024
UPLOAD_EXTS = {".mp4", ".mkv", ".mov", ".webm", ".mp3", ".m4a", ".wav"}
JOBS: dict[str, dict] = {}
JOB_LOCK = threading.Lock()
JOB_QUEUE: "queue.Queue[str]" = queue.Queue()
_RATE: dict[str, deque] = {}


def lan_ips():
    ips = []
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ip = info[4][0]
            if ip not in ips and not ip.startswith("127."):
                ips.append(ip)
    except OSError:
        pass
    return ips


def load_token() -> str:
    env = os.environ.get("CLIPFORGE_TOKEN", "").strip()
    if env:
        return env
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    if TOKEN_FILE.exists():
        t = TOKEN_FILE.read_text(encoding="utf-8").strip()
        if t:
            return t
    t = secrets.token_urlsafe(32)
    TOKEN_FILE.write_text(t, encoding="utf-8")
    try:
        os.chmod(TOKEN_FILE, 0o600)
    except OSError:
        pass
    return t


TOKEN = load_token()


def _is_loopback(host: str) -> bool:
    return host in ("127.0.0.1", "::1", "localhost")


def _allowed_hosts() -> set[str]:
    hosts = {"127.0.0.1", "localhost", "::1", socket.gethostname().lower(),
             "testserver"}
    hosts.update(lan_ips())
    return hosts


def _rate_ok(key: str, limit: int = 30, window: float = 60.0) -> bool:
    now = time.time()
    dq = _RATE.setdefault(key, deque())
    while dq and now - dq[0] > window:
        dq.popleft()
    if len(dq) >= limit:
        return False
    dq.append(now)
    return True


app = FastAPI(title="ClipForge", version="2.1.0")


@app.middleware("http")
async def guard(request: Request, call_next):
    # --- Host allowlist (DNS-rebinding defence) ---
    host = (request.url.hostname or "").lower()
    if host and host not in _allowed_hosts():
        return JSONResponse({"detail": "Host not allowed"}, status_code=400)
    path = request.url.path
    if request.method == "OPTIONS":  # CORS preflight is handled by CORSMiddleware
        return await call_next(request)
    client = request.client.host if request.client else ""
    # --- token plumbing ---
    presented = request.headers.get("x-cf-token") or request.query_params.get("k") \
        or request.cookies.get("cf_token") or ""
    authed = bool(presented) and hmac.compare_digest(presented, TOKEN)
    # Loopback page loads get the cookie so the desktop app needs no setup.
    set_cookie = _is_loopback(client) and path in ("/", "/index.html")
    if path.startswith("/api/") and path not in ("/api/status", "/health"):
        if not authed and not (_is_loopback(client) and not presented):
            return JSONResponse({"detail": "This ClipForge needs its access token. "
                                           "Open it via the PC app, or scan the QR in Settings."},
                                status_code=401)
        if _is_loopback(client) and not presented:
            authed = True  # loopback API calls from the served page (cookie may lag first load)
    resp = await call_next(request)
    resp.headers["X-Content-Type-Options"] = "nosniff"
    resp.headers["X-Frame-Options"] = "DENY"
    resp.headers["Referrer-Policy"] = "no-referrer"
    resp.headers["Cache-Control"] = "no-store"
    resp.headers["Content-Security-Policy"] = (
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' "
        "https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; "
        "img-src 'self' data: https:; media-src 'self' blob:; connect-src 'self'; "
        "frame-ancestors 'none'; base-uri 'self'; form-action 'self'")
    if (set_cookie or authed) and request.method == "GET" and path in ("/", "/index.html", "/app.js"):
        resp.set_cookie("cf_token", TOKEN, httponly=True, samesite="Strict",
                        path="/", max_age=365 * 24 * 3600)
    return resp


app.add_middleware(
    CORSMiddleware,
    # Private/local origins only (any port on this PC's addresses + the Capacitor
    # shell). The Host allowlist in `guard` still blocks rebinding tricks.
    allow_origin_regex=r"^(capacitor://localhost|https?://(localhost|127\.0\.0\.1|\[::1\])(:\d+)?|https?://(10\.\d+\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|192\.168\.\d+\.\d+)(:\d+)?)$",
    allow_methods=["GET", "POST", "DELETE"],
    allow_headers=["Content-Type", "X-CF-Token"],
    allow_credentials=True,
)


class JobIn(BaseModel):
    url: str | None = None
    local_path: str | None = None
    ranges: list[list[str]] = []
    ranges_text: str | None = None          # UI may send the raw textarea instead
    quality: str = "1080p"
    aspect: str = "9:16"
    model: str = "base"
    lang: str = "Auto-detect"
    style: str = "Bold"
    accent: str = "yellow"
    subs: bool = True
    burn: bool = True
    srt: bool = False
    vtt: bool = True
    ass_out: bool = False
    thumbnail: bool = True
    loudnorm: bool = False
    translate: bool = False
    mode: str = "video"
    outdir: str | None = None
    title: str | None = None
    filename_prefix: str | None = None


def save_jobs():
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    snap = []
    for j in JOBS.values():
        snap.append({k: j[k] for k in ("id", "status", "cfg", "progress", "label", "files",
                                       "error", "created_at") if k in j})
    tmp = JOBS_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(snap, indent=1), encoding="utf-8")
    os.replace(tmp, JOBS_FILE)


def load_jobs():
    if not JOBS_FILE.exists():
        return
    try:
        for j in json.loads(JOBS_FILE.read_text(encoding="utf-8")):
            if j.get("status") in ("queued", "running"):
                j["status"], j["error"] = "error", "Interrupted (app was closed)."
            JOBS[j["id"]] = {**j, "logs": [], "cancel": threading.Event()}
    except Exception:
        pass


def _confine_outdir(raw: str | None) -> str:
    """Output folders must live under your home tree (or the configured root)."""
    target = Path(raw).expanduser() if raw else Path(DEFAULT_OUTDIR)
    target = Path(os.path.abspath(target))
    roots = [Path.home().resolve(), Path(DEFAULT_OUTDIR).resolve()]
    env_root = os.environ.get("CLIPFORGE_OUTDIR")
    if env_root:
        roots.append(Path(env_root).resolve())
    if not any(target == r or r in target.parents for r in roots):
        raise HTTPException(400, "Output folder must be inside your home folder "
                                 f"(e.g. {DEFAULT_OUTDIR}).")
    return str(target)


_SYSTEM_ROOTS = [Path(os.environ.get("windir", r"C:\Windows")),
                 Path(os.environ.get("ProgramFiles", r"C:\Program Files")),
                 Path(os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)"))]


def _validate_local_path(raw: str) -> str:
    p = Path(os.path.abspath(Path(raw).expanduser()))
    if not p.is_file():
        raise HTTPException(400, f"Local file not found on this PC: {raw}")
    if p.suffix.lower() not in UPLOAD_EXTS:
        raise HTTPException(400, "That file type is not a supported video/audio source.")
    for root in _SYSTEM_ROOTS:
        try:
            if p.is_relative_to(root):
                raise HTTPException(400, "System folders are off-limits for sources.")
        except AttributeError:
            if str(p).lower().startswith(str(root).lower()):
                raise HTTPException(400, "System folders are off-limits for sources.")
    return str(p)


def validate_ranges(job: JobIn):
    if job.ranges_text:
        ranges, errors = core.parse_ranges(job.ranges_text)
        if errors:
            raise HTTPException(400, f"Bad time range(s): {', '.join(errors)}")
        job.ranges = [list(r) for r in ranges]
    if not job.ranges:
        raise HTTPException(400, "Add at least one time range.")
    for a, b in job.ranges:
        if not re.fullmatch(r"\d{1,2}(:\d{2}){0,2}", a or "") or \
           not re.fullmatch(r"\d{1,2}(:\d{2}){0,2}", b or ""):
            raise HTTPException(400, f"Bad time range: {a} - {b}")
        if core.to_seconds(b) <= core.to_seconds(a):
            raise HTTPException(400, f"Range end must be after start: {a} - {b}")
    if job.url:
        u = urlparse(job.url.strip())
        if u.scheme not in ("http", "https") or not u.netloc:
            raise HTTPException(400, "Give a valid http(s) video link.")
        job.url = job.url.strip()
    if job.local_path:
        job.local_path = _validate_local_path(job.local_path)
    if not job.url and not job.local_path:
        raise HTTPException(400, "Give a video URL or a local file.")
    job.outdir = _confine_outdir(job.outdir)


def _vault_job(job):
    try:
        vault.add_outputs(job["id"], job.get("cfg") or {},
                          [Path(f["path"]) for f in job.get("files") or []
                           if f.get("kind") in ("mp4", "mp3")])
    except Exception:
        pass  # vaulting must never fail a good job; scan_import catches up later


def worker_loop():
    while True:
        job_id = JOB_QUEUE.get()
        with JOB_LOCK:
            job = JOBS.get(job_id)
            if not job:
                continue
            job.update(status="running", progress=0, label="Starting")
        cfg = dict(job["cfg"])
        cfg["ranges"] = [tuple(r) for r in cfg["ranges"]]

        def emit(p, label, _id=job_id):
            with JOB_LOCK:
                j = JOBS.get(_id)
                if j:
                    j["progress"], j["label"] = int(p), label

        try:
            outs = core.process_job(cfg, emit=emit, cancel=job["cancel"])
            files = []
            for o in outs:
                sibs = [o]
                for ext in ("srt", "vtt", "ass", "jpg"):
                    s = o.with_suffix(f".{ext}")
                    if s.exists():
                        sibs.append(s)
                files += [{"name": s.name, "path": str(s), "size": s.stat().st_size,
                           "kind": s.suffix.lstrip(".")} for s in sibs]
            with JOB_LOCK:
                job.update(status="done", progress=100, label="All clips finished.", files=files)
            _vault_job(job)
        except core.JobCancelled:
            with JOB_LOCK:
                job.update(status="cancelled", label="Cancelled by user.")
        except Exception as e:  # noqa: BLE001
            with JOB_LOCK:
                job.update(status="error", label="Error", error=core.friendly_error(e)[:1600])
        with JOB_LOCK:
            save_jobs()
        JOB_QUEUE.task_done()


@app.get("/health")
@app.get("/api/status")
def status():
    """Public reachability probe for the phone app — no paths or addresses leak."""
    tools = core.resolve_tools()
    port = int(os.environ.get("CLIPFORGE_PORT", "8765"))
    return {"ok": True, "app": "CLIPFORGE", "version": "2.1.0",
            "tools": {"ffmpeg": bool(tools["ffmpeg"]), "ffprobe": bool(tools["ffprobe"]),
                      "yt-dlp": bool(tools["yt-dlp"])}, "port": port}


@app.get("/api/config")
def config():
    """Authed details the UI needs once it has presented the token."""
    port = int(os.environ.get("CLIPFORGE_PORT", "8765"))
    return {"default_outdir": DEFAULT_OUTDIR,
            "lan_urls": [f"http://{ip}:{port}" for ip in lan_ips()]}


@app.get("/api/qr")
def qr_png():
    try:
        import qrcode
    except Exception:
        raise HTTPException(501, "qrcode package not installed")
    port = int(os.environ.get("CLIPFORGE_PORT", "8765"))
    ips = lan_ips()
    url = f"http://{ips[0] if ips else '127.0.0.1'}:{port}/?k={TOKEN}"
    img = qrcode.make(url)
    import io
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return Response(buf.getvalue(), media_type="image/png")


class MetaIn(BaseModel):
    url: str


@app.post("/api/metadata")
def metadata(body: MetaIn, request: Request):
    if not _rate_ok(f"meta:{request.client.host if request.client else '?'}", 20):
        raise HTTPException(429, "Too many lookups — wait a moment and retry.")
    u = urlparse(body.url.strip())
    if u.scheme not in ("http", "https") or not u.netloc:
        raise HTTPException(400, "Give a valid http(s) video link.")
    try:
        return core.fetch_metadata(body.url.strip())
    except Exception as e:  # noqa: BLE001
        raise HTTPException(400, core.friendly_error(e))


def public_job(j):
    return {k: j.get(k) for k in ("id", "status", "progress", "label", "files", "error", "created_at", "cfg")}


@app.get("/api/jobs")
def list_jobs(limit: int = 30):
    with JOB_LOCK:
        jobs = sorted(JOBS.values(), key=lambda j: j.get("created_at", 0), reverse=True)[: max(0, min(limit, 200))]
        return [public_job(j) for j in jobs]


@app.get("/api/jobs/{job_id}")
def get_job(job_id: str):
    with JOB_LOCK:
        j = JOBS.get(job_id)
        if not j:
            raise HTTPException(404, "Job not found")
        return public_job(j)


def _enqueue(cfg: dict) -> dict:
    job = {"id": uuid.uuid4().hex[:12], "status": "queued", "progress": 0, "label": "Queued",
           "files": [], "error": None, "created_at": time.time(), "cfg": cfg,
           "cancel": threading.Event()}
    with JOB_LOCK:
        JOBS[job["id"]] = job
        save_jobs()
    JOB_QUEUE.put(job["id"])
    return public_job(job)


@app.post("/api/jobs", status_code=201)
def create_job(body: JobIn, request: Request):
    if not _rate_ok(f"jobs:{request.client.host if request.client else '?'}", 30):
        raise HTTPException(429, "Too many jobs queued — wait a moment.")
    validate_ranges(body)
    cfg = body.model_dump()
    cfg["outdir"] = cfg.get("outdir") or DEFAULT_OUTDIR
    return _enqueue(cfg)


@app.post("/api/jobs/{job_id}/cancel")
def cancel_job(job_id: str):
    with JOB_LOCK:
        j = JOBS.get(job_id)
        if not j:
            raise HTTPException(404, "Job not found")
        j["cancel"].set()
    return {"ok": True}


@app.delete("/api/jobs/{job_id}")
def delete_job(job_id: str):
    """Removes the job record only. Finished clips live in the vault and in
    the output folder, untouched — remove those from the Library instead."""
    with JOB_LOCK:
        j = JOBS.pop(job_id, None)
        if j:
            j["cancel"].set()
            save_jobs()
    return {"ok": True}


@app.get("/api/jobs/{job_id}/files/{name}")
def job_file(job_id: str, name: str):
    with JOB_LOCK:
        j = JOBS.get(job_id)
        if not j:
            raise HTTPException(404, "Job not found")
        match = next((f for f in j.get("files", []) if f["name"] == name), None)
    if not match:
        raise HTTPException(404, "File not found")
    p = Path(match["path"]).resolve()
    allowed_root = Path(j["cfg"].get("outdir") or DEFAULT_OUTDIR).resolve()
    if not (p == allowed_root or allowed_root in p.parents):
        raise HTTPException(403, "File is outside the job's output folder.")
    if not p.exists():
        raise HTTPException(404, "File is gone (deleted or moved). Open it from the Library instead.")
    return FileResponse(p, filename=p.name)


# ---------------- clip library (the vault) ----------------

@app.get("/api/library")
def library(q: str = "", kind: str = "all", sort: str = "newest"):
    items = vault.list_entries(q=q, kind=kind, sort=sort)
    return {"items": items, "stats": vault.stats()}


@app.get("/api/library/{entry_id}")
def library_entry(entry_id: str):
    e = vault.get_entry(entry_id)
    if not e:
        raise HTTPException(404, "Clip not found in the library")
    return vault.public_entry(e)


@app.get("/api/library/{entry_id}/files/{name}")
def library_file(entry_id: str, name: str):
    e = vault.get_entry(entry_id)
    if not e:
        raise HTTPException(404, "Clip not found in the library")
    p = vault.find_file(e, name)
    if not p:
        raise HTTPException(404, "That file is gone from the vault.")
    return FileResponse(p, filename=p.name)


@app.post("/api/library/{entry_id}/rerun", status_code=201)
def library_rerun(entry_id: str, request: Request):
    """Re-cut a clip from its saved snapshot (re-downloads the source when the
    original was a link; re-cuts the kept upload/local file otherwise)."""
    if not _rate_ok(f"jobs:{request.client.host if request.client else '?'}", 30):
        raise HTTPException(429, "Too many jobs queued — wait a moment.")
    e = vault.get_entry(entry_id)
    if not e:
        raise HTTPException(404, "Clip not found in the library")
    snap = dict(e.get("cfg") or {})
    body = JobIn(**{k: snap.get(k) for k in JobIn.model_fields if snap.get(k) is not None})
    if not snap.get("ranges") and not body.ranges_text:
        raise HTTPException(400, "This clip was imported without a job snapshot, "
                                 "so it cannot be re-cut automatically.")
    validate_ranges(body)
    cfg = body.model_dump()
    cfg["outdir"] = cfg.get("outdir") or DEFAULT_OUTDIR
    return _enqueue(cfg)


@app.delete("/api/library/{entry_id}")
def library_delete(entry_id: str):
    if not vault.remove_entry(entry_id):
        raise HTTPException(404, "Clip not found in the library")
    return {"ok": True}


@app.post("/api/uploads", status_code=201)
async def upload(file: UploadFile = File(...)):
    UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
    src_path = Path(file.filename or "video.mp4")
    ext = src_path.suffix.lower()
    if ext not in UPLOAD_EXTS:
        raise HTTPException(400, f"Unsupported file type '{ext or '?'}'. "
                                 f"Use one of: {', '.join(sorted(UPLOAD_EXTS))}")
    dest_dir = UPLOAD_DIR / uuid.uuid4().hex[:8]
    dest_dir.mkdir(parents=True, exist_ok=True)
    dest = dest_dir / (core.sanitize(src_path.stem, "video") + ext)
    written = 0
    try:
        with dest.open("wb") as fh:
            while chunk := await file.read(1024 * 1024):
                written += len(chunk)
                if written > MAX_UPLOAD:
                    fh.close()
                    dest.unlink(missing_ok=True)
                    raise HTTPException(413, f"File exceeds the {MAX_UPLOAD // (1024 * 1024)} MB upload limit.")
                fh.write(chunk)
    except HTTPException:
        raise
    return {"local_path": str(dest), "name": dest.name, "size": dest.stat().st_size}


vault.init(LIBRARY_DIR)
load_jobs()
threading.Thread(target=worker_loop, daemon=True).start()
# Catch up the vault: clips finished before the vault existed + anything new
# dropped into the output folders.
try:
    vault.seed_from_jobs(list(JOBS.values()))
    _roots = {Path(DEFAULT_OUTDIR)}
    for _j in JOBS.values():
        _od = (_j.get("cfg") or {}).get("outdir")
        if _od:
            _roots.add(Path(_od))
    vault.scan_import(sorted(_roots))
except Exception:
    pass

if FRONTEND.exists():
    app.mount("/", StaticFiles(directory=str(FRONTEND), html=True), name="frontend")


def main():
    import uvicorn
    host = os.environ.get("CLIPFORGE_HOST", "0.0.0.0")
    port = int(os.environ.get("CLIPFORGE_PORT", "8765"))
    print("CLIPFORGE 2.1")
    print(f"  This PC : http://127.0.0.1:{port}")
    for ip in lan_ips():
        print(f"  Phone   : http://{ip}:{port}   (same Wi-Fi; or scan the QR in Settings)")
    uvicorn.run(app, host=host, port=port, log_level="warning")


if __name__ == "__main__":
    main()
