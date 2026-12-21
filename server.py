"""CLIPFORGE server: serves the web/PWA/mobile UI and runs clip jobs locally.

Run:  python server.py            (binds 0.0.0.0:8765 — open the LAN address on your phone)
Env:  CLIPFORGE_PORT, CLIPFORGE_HOST, CLIPFORGE_OUTDIR
The heavy work (yt-dlp / ffmpeg / Whisper) happens on this machine; the PC app,
browser and Android app are all clients of this one server.
"""
import json
import os
import queue
import shutil
import socket
import sys
import threading
import time
import uuid
from pathlib import Path

from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

import core

FROZEN = getattr(sys, "frozen", False)
APP_DIR = Path(sys.executable).parent if FROZEN else Path(__file__).resolve().parent
RESOURCE_DIR = Path(getattr(sys, "_MEIPASS", APP_DIR)) if FROZEN else APP_DIR
FRONTEND = RESOURCE_DIR / "frontend"
DATA_DIR = APP_DIR / "data"
UPLOAD_DIR = DATA_DIR / "uploads"
JOBS_FILE = DATA_DIR / "jobs.json"
DEFAULT_OUTDIR = os.environ.get("CLIPFORGE_OUTDIR") or str(Path.home() / "Videos" / "ClipForge")
JOBS: dict[str, dict] = {}
JOB_LOCK = threading.Lock()
JOB_QUEUE: "queue.Queue[str]" = queue.Queue()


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
    JOBS_FILE.write_text(json.dumps(snap, indent=1), encoding="utf-8")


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


def validate_ranges(job: JobIn):
    if job.ranges_text:
        ranges, errors = core.parse_ranges(job.ranges_text)
        if errors:
            raise HTTPException(400, f"Bad time range(s): {', '.join(errors)}")
        job.ranges = [list(r) for r in ranges]
    if not job.ranges:
        raise HTTPException(400, "Add at least one time range.")
    for a, b in job.ranges:
        if core.to_seconds(b) <= core.to_seconds(a):
            raise HTTPException(400, f"Range end must be after start: {a} - {b}")
    if not job.url and not job.local_path:
        raise HTTPException(400, "Give a video URL or a local file.")
    if job.local_path and not Path(job.local_path).exists():
        raise HTTPException(400, f"Local file not found on this PC: {job.local_path}")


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
        except core.JobCancelled:
            with JOB_LOCK:
                job.update(status="cancelled", label="Cancelled by user.")
        except Exception as e:  # noqa: BLE001
            with JOB_LOCK:
                job.update(status="error", label="Error", error=core.friendly_error(e)[:1600])
        with JOB_LOCK:
            save_jobs()
        JOB_QUEUE.task_done()


app = FastAPI(title="ClipForge", version="2.0.0")
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"],
                   allow_headers=["*"])


@app.get("/health")
@app.get("/api/status")
def status():
    tools = core.resolve_tools()
    port = int(os.environ.get("CLIPFORGE_PORT", "8765"))
    return {"ok": True, "app": "CLIPFORGE", "version": "2.0.0",
            "tools": {"ffmpeg": bool(tools["ffmpeg"]), "ffprobe": bool(tools["ffprobe"]),
                      "yt-dlp": bool(tools["yt-dlp"])},
            "default_outdir": DEFAULT_OUTDIR, "lan_urls": [f"http://{ip}:{port}" for ip in lan_ips()],
            "port": port}


@app.get("/api/qr")
def qr_png():
    try:
        import qrcode
    except Exception:
        raise HTTPException(501, "qrcode package not installed")
    port = int(os.environ.get("CLIPFORGE_PORT", "8765"))
    ips = lan_ips()
    url = f"http://{ips[0] if ips else '127.0.0.1'}:{port}"
    img = qrcode.make(url)
    import io
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return Response(buf.getvalue(), media_type="image/png")


class MetaIn(BaseModel):
    url: str


@app.post("/api/metadata")
def metadata(body: MetaIn):
    try:
        return core.fetch_metadata(body.url.strip())
    except Exception as e:  # noqa: BLE001
        raise HTTPException(400, core.friendly_error(e))


def public_job(j):
    return {k: j.get(k) for k in ("id", "status", "progress", "label", "files", "error", "created_at", "cfg")}


@app.get("/api/jobs")
def list_jobs(limit: int = 30):
    with JOB_LOCK:
        jobs = sorted(JOBS.values(), key=lambda j: j.get("created_at", 0), reverse=True)[:limit]
        return [public_job(j) for j in jobs]


@app.get("/api/jobs/{job_id}")
def get_job(job_id: str):
    with JOB_LOCK:
        j = JOBS.get(job_id)
        if not j:
            raise HTTPException(404, "Job not found")
        return public_job(j)


@app.post("/api/jobs", status_code=201)
def create_job(body: JobIn):
    validate_ranges(body)
    cfg = body.model_dump()
    cfg["outdir"] = cfg.get("outdir") or DEFAULT_OUTDIR
    job = {"id": uuid.uuid4().hex[:12], "status": "queued", "progress": 0, "label": "Queued",
           "files": [], "error": None, "created_at": time.time(), "cfg": cfg,
           "cancel": threading.Event()}
    with JOB_LOCK:
        JOBS[job["id"]] = job
        save_jobs()
    JOB_QUEUE.put(job["id"])
    return public_job(job)


@app.post("/api/jobs/{job_id}/cancel")
def cancel_job(job_id: str):
    with JOB_LOCK:
        j = JOBS.get(job_id)
        if not j:
            raise HTTPException(404, "Job not found")
        j["cancel"].set()
    return {"ok": True}


@app.delete("/api/jobs/{job_id}")
def delete_job(job_id: str, files: bool = False):
    with JOB_LOCK:
        j = JOBS.pop(job_id, None)
        if j:
            j["cancel"].set()
            save_jobs()
    if j and files:
        for f in j.get("files", []):
            try:
                Path(f["path"]).unlink(missing_ok=True)
            except OSError:
                pass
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
    p = Path(match["path"])
    if not p.exists():
        raise HTTPException(404, "File is gone (deleted or moved).")
    return FileResponse(p, filename=p.name)


@app.post("/api/uploads", status_code=201)
async def upload(file: UploadFile = File(...)):
    UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
    dest_dir = UPLOAD_DIR / uuid.uuid4().hex[:8]
    dest_dir.mkdir(parents=True, exist_ok=True)
    src_path = Path(file.filename or "video.mp4")
    dest = dest_dir / (core.sanitize(src_path.stem, "video") + (src_path.suffix or ".mp4"))
    with dest.open("wb") as fh:
        shutil.copyfileobj(file.file, fh, length=1024 * 1024)
    return {"local_path": str(dest), "name": dest.name, "size": dest.stat().st_size}


load_jobs()
threading.Thread(target=worker_loop, daemon=True).start()

if FRONTEND.exists():
    app.mount("/", StaticFiles(directory=str(FRONTEND), html=True), name="frontend")


def main():
    import uvicorn
    host = os.environ.get("CLIPFORGE_HOST", "0.0.0.0")
    port = int(os.environ.get("CLIPFORGE_PORT", "8765"))
    print("CLIPFORGE 2.0")
    print(f"  This PC : http://127.0.0.1:{port}")
    for ip in lan_ips():
        print(f"  Phone   : http://{ip}:{port}   (same Wi-Fi; or scan the QR in Settings)")
    uvicorn.run(app, host=host, port=port, log_level="warning")


if __name__ == "__main__":
    main()
