"""CLIPFORGE clip vault: a local, persistent library of every clip ever finished.

Each finished output is copied (hardlinked when possible) into data/library/<id>/
with a SHA-256 manifest entry in data/library/index.json, alongside a full
snapshot of the job config that produced it. Deleting the file in the output
folder therefore never loses the clip: the vault copy still plays/downloads,
and the snapshot can re-run the job (re-download / re-cut) at any time.

Everything stays on this machine — no network, no cloud.
"""
import hashlib
import json
import os
import shutil
import threading
import time
import uuid
from pathlib import Path

MEDIA_EXTS = {".mp4", ".mp3", ".mkv", ".mov", ".webm", ".m4a", ".wav"}
SIDECAR_EXTS = {".srt", ".vtt", ".ass", ".jpg", ".png"}
ALL_EXTS = MEDIA_EXTS | SIDECAR_EXTS

_LOCK = threading.Lock()
ROOT: Path | None = None          # set by server.py (APP_DIR / "data" / "library")
_INDEX: Path | None = None
_entries: list[dict] = []


def init(root: Path):
    global ROOT, _INDEX, _entries
    ROOT = root
    _INDEX = root / "index.json"
    ROOT.mkdir(parents=True, exist_ok=True)
    _entries = []
    if _INDEX.exists():
        try:
            _entries = json.loads(_INDEX.read_text(encoding="utf-8"))
        except Exception:
            _entries = []
    return ROOT


def _save():
    tmp = _INDEX.with_suffix(".tmp")
    tmp.write_text(json.dumps(_entries, indent=1), encoding="utf-8")
    os.replace(tmp, _INDEX)


def _sha256(p: Path) -> str:
    h = hashlib.sha256()
    with p.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def _place(src: Path, dst: Path):
    """Hardlink when the volume allows it (instant, zero extra space, and the
    data survives deletion of either name); fall back to a copy."""
    try:
        os.link(src, dst)
    except OSError:
        shutil.copy2(src, dst)


def _kind_of(p: Path) -> str:
    return p.suffix.lstrip(".").lower()


def _find(p: Path, stem: str | None = None, ext: str | None = None):
    s = p.with_suffix(ext) if stem is None else None
    return s if s.exists() else None


def add_outputs(job_id: str, cfg: dict, out_paths: list[Path]):
    """Vault one finished job's outputs. Returns the new entry ids."""
    new_ids = []
    with _LOCK:
        for out in out_paths:
            if not out.exists() or out.suffix.lower() not in MEDIA_EXTS:
                continue
            existing = next((e for e in _entries if e["original_path"] == str(out)), None)
            if existing is not None:
                if existing["size"] == out.stat().st_size and \
                        (ROOT / existing["managed_dir"] / existing["name"]).exists():
                    continue  # already vaulted, unchanged (e.g. re-import scan)
                # A re-run recreated this path with new content: refresh in place.
                entry_id = existing["id"]
                dest_dir = ROOT / existing["managed_dir"]
                shutil.rmtree(dest_dir, ignore_errors=True)
                dest_dir.mkdir(parents=True, exist_ok=True)
                files = []
                siblings = [out]
                for ext in ("srt", "vtt", "ass", "jpg"):
                    s = out.with_suffix(f".{ext}")
                    if s.exists():
                        siblings.append(s)
                for s in siblings:
                    dst = dest_dir / s.name
                    _place(s, dst)
                    files.append({"name": s.name, "kind": _kind_of(s),
                                  "size": dst.stat().st_size, "sha256": _sha256(dst)})
                existing.update({"name": out.name, "kind": _kind_of(out),
                                 "size": out.stat().st_size,
                                 "sha256": next(f["sha256"] for f in files if f["name"] == out.name),
                                 "files": files, "job_id": job_id,
                                 "poster": next((f["name"] for f in files if f["kind"] == "jpg"), None),
                                 "cfg": cfg, "created_at": time.time()})
                new_ids.append(entry_id)
                continue
            eid = uuid.uuid4().hex[:16]
            dest_dir = ROOT / eid
            dest_dir.mkdir(parents=True, exist_ok=True)
            files = []
            siblings = [out]
            for ext in ("srt", "vtt", "ass", "jpg"):
                s = out.with_suffix(f".{ext}")
                if s.exists():
                    siblings.append(s)
            for s in siblings:
                dst = dest_dir / s.name
                _place(s, dst)
                files.append({"name": s.name, "kind": _kind_of(s),
                              "size": dst.stat().st_size, "sha256": _sha256(dst)})
            poster = next((f["name"] for f in files if f["kind"] == "jpg"), None)
            entry = {
                "id": eid, "job_id": job_id, "name": out.name,
                "kind": _kind_of(out), "size": out.stat().st_size,
                "sha256": next(f["sha256"] for f in files if f["name"] == out.name),
                "original_path": str(out), "managed_dir": eid, "files": files,
                "poster": poster, "title": cfg.get("title") or out.stem,
                "cfg": cfg, "created_at": time.time(),
            }
            _entries.append(entry)
            new_ids.append(eid)
        if new_ids:
            _save()
    return new_ids


def scan_import(roots: list[Path]):
    """Import media files found in output folders that the vault has not seen
    (clips made before the vault existed, or dropped into the folder by hand)."""
    added = []
    seen = {e["original_path"] for e in _entries}
    for root in roots:
        try:
            files = sorted(p for p in root.iterdir()
                           if p.is_file() and p.suffix.lower() in MEDIA_EXTS)
        except OSError:
            continue
        for f in files:
            if str(f) not in seen:
                added += add_outputs("import", {"title": f.stem, "ranges": []}, [f])
    return added


def public_entry(e: dict) -> dict:
    managed = ROOT / e["managed_dir"] / e["name"]
    original = Path(e["original_path"])
    cfg = e.get("cfg") or {}
    ranges = cfg.get("ranges") or []
    return {
        "id": e["id"], "job_id": e.get("job_id"), "name": e["name"], "kind": e["kind"],
        "size": e["size"], "sha256": e["sha256"], "created_at": e.get("created_at"),
        "title": e.get("title") or e["name"], "poster": e.get("poster"),
        "original_path": e["original_path"],
        "original_exists": original.exists(), "managed_exists": managed.exists(),
        "files": e["files"],
        "source_url": cfg.get("url"), "source_type": (
            "Link" if cfg.get("url") else "This PC" if cfg.get("local_path") else "Imported"),
        "ranges": ranges,
        "aspect": cfg.get("aspect"), "quality": cfg.get("quality"),
        "style": cfg.get("style"), "mode": cfg.get("mode"),
    }


def list_entries(q: str = "", kind: str = "all", sort: str = "newest"):
    with _LOCK:
        items = [public_entry(e) for e in _entries]
    q = (q or "").strip().lower()
    if q:
        items = [i for i in items if q in i["name"].lower() or q in i["title"].lower()
                 or q in str(i.get("source_url") or "").lower()]
    if kind == "video":
        items = [i for i in items if i["kind"] in ("mp4", "mkv", "mov", "webm")]
    elif kind == "audio":
        items = [i for i in items if i["kind"] in ("mp3", "m4a", "wav")]
    elif kind == "missing":
        items = [i for i in items if not i["original_exists"] and i["managed_exists"]]
    elif kind == "gone":
        items = [i for i in items if not i["managed_exists"]]
    key = {"newest": lambda i: -(i["created_at"] or 0),
           "oldest": lambda i: (i["created_at"] or 0),
           "name": lambda i: i["name"].lower(),
           "size": lambda i: -i["size"]}.get(sort, lambda i: -(i["created_at"] or 0))
    return sorted(items, key=key)


def stats():
    with _LOCK:
        items = [public_entry(e) for e in _entries]
    return {"count": len(items),
            "total_bytes": sum(i["size"] for i in items if i["managed_exists"]),
            "vault_missing_original": sum(1 for i in items
                                          if not i["original_exists"] and i["managed_exists"]),
            "vault_ok": sum(1 for i in items if i["managed_exists"])}


def get_entry(entry_id: str):
    with _LOCK:
        return next((e for e in _entries if e["id"] == entry_id), None)


def managed_path(entry: dict, name: str | None = None) -> Path:
    return ROOT / entry["managed_dir"] / (name or entry["name"])


def find_file(entry: dict, name: str):
    f = next((x for x in entry["files"] if x["name"] == name), None)
    if not f:
        return None
    p = ROOT / entry["managed_dir"] / name
    return p if p.exists() else None


def remove_entry(entry_id: str) -> bool:
    """Remove the vault copy and index row. The original output file is left alone."""
    with _LOCK:
        e = next((x for x in _entries if x["id"] == entry_id), None)
        if not e:
            return False
        _entries.remove(e)
        _save()
    shutil.rmtree(ROOT / e["managed_dir"], ignore_errors=True)
    return True


def seed_from_jobs(jobs):
    """Vault outputs of already-finished jobs (first run after this upgrade)."""
    added = []
    for j in jobs:
        for f in j.get("files") or []:
            if f.get("kind") in ("mp4", "mp3"):
                added += add_outputs(j["id"], j.get("cfg") or {}, [Path(f["path"])])
    return added
