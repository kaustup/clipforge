"""CLIPFORGE core engine (Qt-free, shared by PC app, server and mobile client).

Paste a video URL (or give a local file) + time ranges -> download the section,
transcribe with faster-whisper, burn animated captions, export MP4 (+SRT/VTT/MP3/poster).

Requires ffmpeg/ffprobe on PATH. yt-dlp is used from PATH if present, else via
`python -m yt_dlp` (pip package). faster-whisper is imported lazily, only when
subtitles are requested, so the engine works without it for plain clipping.
"""
import json
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

NOWIN = getattr(subprocess, "CREATE_NO_WINDOW", 0)
TS_RE = re.compile(r"^\s*(\d+(?::\d+){0,2})\s*(?:[-–>]+\s*(\d+(?::\d+){0,2}))?\s*$")
SINGLE_LEN = 60  # seconds, when a range line has only a start timestamp

# ASS colours are BGR hex (no &H). Orange brand: RGB(255,138,61) -> 3D8AFF
ACCENTS = {
    "yellow": "00FFFF",
    "orange": "3D8AFF",
    "cyan": "FFE500",
    "pink": "A64DFF",
    "green": "AAFF00",
    "white": "FFFFFF",
}
STYLES = ["Bold", "Clean", "Neon", "Minimal"]
LANGUAGES = ["Auto-detect", "en", "ne", "hi", "es", "fr", "de", "it", "pt",
             "ja", "ko", "zh", "ar", "ru"]


class JobCancelled(Exception):
    pass


def friendly_error(e) -> str:
    """Turn raw yt-dlp failures into an explanation a person can act on."""
    msg = str(e)
    low = msg.lower()
    if "429" in msg or "too many requests" in low or "sign in to confirm" in low:
        msg += ("\n\nYouTube rate-limited this connection (HTTP 429). This is YouTube "
                "throttling your IP, not a bug in ClipForge. Wait a few minutes and press "
                "Generate again — or use a VPN/different network, or upload the video file "
                "directly.")
    elif "private video" in low or "video unavailable" in low:
        msg += "\n\nThat video is private, deleted, or region-locked for this connection."
    elif "unsupported url" in low:
        msg += "\n\nThat link is not a video page yt-dlp can read. Check the URL and try again."
    return msg


def to_seconds(ts: str) -> int:
    s = 0
    for p in ts.split(":"):
        s = s * 60 + int(p)
    return s


def fmt_hms(sec: float) -> str:
    sec = int(round(sec))
    h, r = divmod(sec, 3600)
    m, s = divmod(r, 60)
    return f"{h}:{m:02d}:{s:02d}" if h else f"{m:02d}:{s:02d}"


def fmt_ass(t: float) -> str:
    cs = int(round(t * 100))
    h, cs = divmod(cs, 360000)
    m, cs = divmod(cs, 6000)
    s, cs = divmod(cs, 100)
    return f"{h}:{m:02d}:{s:02d}.{cs:02d}"


def fmt_srt(t: float) -> str:
    ms = int(round(t * 1000))
    h, ms = divmod(ms, 3600000)
    m, ms = divmod(ms, 60000)
    s, ms = divmod(ms, 1000)
    return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"


def fmt_vtt(t: float) -> str:
    return fmt_srt(t).replace(",", ".")


def parse_ranges(text: str):
    """Parse 'start - end' lines (a lone timestamp means +60s). Returns (ranges, errors)."""
    ranges, errors = [], []
    for ln in (text or "").splitlines():
        if not ln.strip():
            continue
        m = TS_RE.match(ln)
        if not m:
            errors.append(ln.strip())
            continue
        a = m.group(1)
        b = m.group(2) or fmt_hms(to_seconds(a) + SINGLE_LEN)
        if to_seconds(b) <= to_seconds(a):
            errors.append(ln.strip())
            continue
        ranges.append((a, b))
    return ranges, errors


def ranges_from_chapters(chapters, min_seconds: float = 0):
    out = []
    for ch in chapters or []:
        a, b = ch.get("start_time"), ch.get("end_time")
        if a is None or b is None or (b - a) < min_seconds:
            continue
        out.append((fmt_hms(a), fmt_hms(b)))
    return out


def sanitize(name: str, fallback: str = "clip") -> str:
    name = re.sub(r"[^\w\- ]+", "", (name or "").strip(), flags=re.UNICODE)
    name = re.sub(r"\s+", "_", name).strip("_")[:60]
    return name or fallback


def run(cmd, on_line=None, cwd=None, cancel=None):
    p = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                         text=True, encoding="utf-8", errors="replace",
                         cwd=cwd, creationflags=NOWIN)
    tail = []
    try:
        for line in p.stdout:
            if cancel is not None and cancel.is_set():
                p.kill()
                raise JobCancelled()
            tail.append(line)
            tail = tail[-30:]
            if on_line:
                on_line(line.rstrip())
    finally:
        if p.poll() is None:
            try:
                p.kill()
            except OSError:
                pass
    if p.wait() != 0:
        raise RuntimeError(f"{Path(cmd[0]).name} failed:\n" + "".join(tail[-8:]))


def _bundled(name: str):
    """Exe-bundled tool lookup (PyInstaller): tools/ next to the exe or in _MEIPASS."""
    for base in (Path(getattr(sys, "_MEIPASS", "")), Path(sys.executable).parent):
        cand = base / name
        if str(base) and cand.exists():
            return str(cand)
    return None


def yt_impersonate_args(url: str):
    """Browser impersonation for YouTube: plain requests from many IPs now get
    HTTP 429 bot-throttling, while an impersonated Chrome client passes.
    Verified against real 429s; requires curl-cffi (bundled in yt-dlp.exe)."""
    u = (url or "").lower()
    return ["--impersonate", "chrome"] if ("youtube.com" in u or "youtu.be" in u) else []


def resolve_tools():
    frozen = getattr(sys, "frozen", False)
    ytdlp_bin = _bundled("yt-dlp.exe") or shutil.which("yt-dlp") or shutil.which("yt_dlp")
    if ytdlp_bin:
        ytdlp = [ytdlp_bin]
    elif frozen:
        ytdlp = None  # 'python -m yt_dlp' cannot work inside a frozen exe
    else:
        try:
            import yt_dlp  # noqa: F401
            ytdlp = [sys.executable, "-m", "yt_dlp"]
        except Exception:
            ytdlp = None
    return {"yt-dlp": ytdlp,
            "ffmpeg": _bundled("ffmpeg.exe") or shutil.which("ffmpeg"),
            "ffprobe": _bundled("ffprobe.exe") or shutil.which("ffprobe")}


def target_size(aspect: str, quality: str, src_w: int, src_h: int):
    h = {"1080p": 1080, "720p": 720, "480p": 480}.get(quality)
    if aspect == "Original":
        if h is None:
            return src_w - src_w % 2, src_h - src_h % 2
        w = int(src_w * h / src_h)
        return w - w % 2, h
    if aspect == "9:16":
        # "1080p" for a vertical video means 1080 wide -> 1920 tall (full Reels/TikTok size)
        return (h, h * 16 // 9 // 2 * 2) if h else (1080, 1920)
    if aspect == "4:5":
        return (h * 4 // 5 // 2 * 2, h) if h else (1080, 1350)
    if aspect == "1:1":
        return (h, h) if h else (1080, 1080)
    # 16:9
    return (h * 16 // 9 // 2 * 2, h) if h else (1920, 1080)


def build_ass(words, size, style, path, accent="yellow"):
    w, h = size
    accent_hex = ACCENTS.get(accent, ACCENTS["yellow"])
    fs = int(h * (0.05 if w >= h else 0.04))
    if style == "Minimal":
        fs = int(fs * 0.8)
    bold = -1 if style in ("Bold", "Neon") else 0
    outline = max(2, fs // (8 if style == "Neon" else 12))
    shadow = 2 if style == "Neon" else 1
    margin_v = int(h * (0.05 if style == "Minimal" else 0.18 if h > w else 0.08))
    primary = f"&H00{accent_hex}" if style == "Neon" else "&H00FFFFFF"
    head = (
        "[Script Info]\nScriptType: v4.00+\n"
        f"PlayResX: {w}\nPlayResY: {h}\n\n"
        "[V4+ Styles]\n"
        "Format: Name,Fontname,Fontsize,PrimaryColour,SecondaryColour,OutlineColour,BackColour,"
        "Bold,Italic,Underline,StrikeOut,ScaleX,ScaleY,Spacing,Angle,BorderStyle,Outline,Shadow,"
        "Alignment,MarginL,MarginR,MarginV,Encoding\n"
        f"Style: Default,Arial,{fs},{primary},&H00FFFFFF,&H00000000,&H64000000,"
        f"{bold},0,0,0,100,100,0,0,1,{outline},{shadow},2,40,40,{margin_v},1\n\n"
        "[Events]\nFormat: Layer,Start,End,Style,Name,MarginL,MarginR,MarginV,Effect,Text\n"
    )
    lines = []
    chunk = 3
    for i in range(0, len(words), chunk):
        grp = words[i:i + chunk]
        for j, wd in enumerate(grp):
            start = wd["start"]
            end = grp[j + 1]["start"] if j + 1 < len(grp) else wd["end"]
            if end <= start:
                end = start + 0.05
            if style in ("Clean", "Minimal"):
                text = " ".join(x["word"] for x in grp)
            else:
                parts = []
                for k, x in enumerate(grp):
                    t = x["word"].upper()
                    parts.append(r"{\c&H00" + accent_hex + r"&}" + t + r"{\c&HFFFFFF&}" if k == j else t)
                text = " ".join(parts)
            lines.append(f"Dialogue: 0,{fmt_ass(start)},{fmt_ass(end)},Default,,0,0,0,,{text}")
    Path(path).write_text(head + "\n".join(lines) + "\n", encoding="utf-8")


def build_srt(segments, path):
    out = []
    for i, s in enumerate(segments, 1):
        out.append(f"{i}\n{fmt_srt(s['start'])} --> {fmt_srt(s['end'])}\n{s['text'].strip()}\n")
    Path(path).write_text("\n".join(out), encoding="utf-8")


def build_vtt(segments, path):
    out = ["WEBVTT\n"]
    for s in segments:
        out.append(f"{fmt_vtt(s['start'])} --> {fmt_vtt(s['end'])}\n{s['text'].strip()}\n")
    Path(path).write_text("\n".join(out), encoding="utf-8")


def probe(url_or_path: str, ffprobe: str):
    if Path(str(url_or_path)).exists() and ffprobe:
        pr = subprocess.run(
            [ffprobe, "-v", "error", "-select_streams", "v:0", "-show_entries",
             "stream=width,height:format=duration", "-of", "json", str(url_or_path)],
            capture_output=True, text=True, creationflags=NOWIN)
        data = json.loads(pr.stdout or "{}")
        st = (data.get("streams") or [{}])[0]
        return int(st.get("width", 0)), int(st.get("height", 0)), \
            float((data.get("format") or {}).get("duration", 0) or 0)
    return 0, 0, 0.0


def fetch_metadata(url: str, timeout: int = 60):
    """yt-dlp info: title, duration, chapters, thumbnail — for the UI preview/auto-split."""
    tools = resolve_tools()
    if not tools["yt-dlp"]:
        raise RuntimeError("yt-dlp is not available. Install it with: pip install yt-dlp")
    p = subprocess.run([*tools["yt-dlp"], "--no-playlist", "-j", "--no-warnings",
                        *yt_impersonate_args(url),
                        "--retries", "10", "--extractor-retries", "5", "--retry-sleep", "5", url],
                       capture_output=True, text=True, encoding="utf-8", errors="replace",
                       timeout=timeout, creationflags=NOWIN)
    if p.returncode != 0:
        raise RuntimeError((p.stderr or p.stdout or "yt-dlp could not read this URL")[-500:])
    info = json.loads(p.stdout)
    chapters = [{"start_time": c.get("start_time"), "end_time": c.get("end_time"),
                 "title": c.get("title", "")} for c in (info.get("chapters") or [])]
    return {"title": info.get("title", ""), "duration": info.get("duration"),
            "chapters": chapters, "thumbnail": info.get("thumbnail"),
            "webpage_url": info.get("webpage_url"), "uploader": info.get("uploader"),
            "view_count": info.get("view_count")}


class Engine:
    """Processes one job config. `emit(progress:int, label:str)` reports progress."""

    def __init__(self, cfg, emit=lambda p, l: None, cancel=None):
        self.cfg = cfg
        self.emit = emit
        self.cancel = cancel
        self._model = None

    def check_cancel(self):
        if self.cancel is not None and self.cancel.is_set():
            raise JobCancelled()

    def next_name(self, outdir: Path, prefix: str, a: str, b: str, ext: str) -> Path:
        stem = f"{sanitize(prefix)}_{a.replace(':', '-')}-{b.replace(':', '-')}"
        out, n = outdir / f"{stem}.{ext}", 1
        while out.exists():
            n += 1
            out = outdir / f"{stem}_{n}.{ext}"
        return out

    def transcribe(self, wav: Path, cfg):
        from faster_whisper import WhisperModel
        if self._model is None:
            self._model = WhisperModel(cfg.get("model", "base"), device="cpu", compute_type="int8")
        lang = None if cfg.get("lang", "Auto-detect") == "Auto-detect" else cfg.get("lang")
        # Decode the 16kHz PCM wav ourselves and pass samples, bypassing faster-whisper's
        # av.open() path (PyAV 19 dropped the metadata_errors kwarg it passes).
        audio = wav
        try:
            import wave as _wave
            import numpy as _np
            with _wave.open(str(wav), "rb") as wf:
                frames = wf.readframes(wf.getnframes())
                audio = _np.frombuffer(frames, dtype=_np.int16).astype(_np.float32) / 32768.0
        except Exception:
            audio = wav  # fall back to file-path decoding
        segs, info = self._model.transcribe(
            audio, language=lang, word_timestamps=True, vad_filter=True,
            task="translate" if cfg.get("translate") else "transcribe")
        words, segments = [], []
        for s in segs:
            self.check_cancel()
            segments.append({"start": float(s.start), "end": float(s.end), "text": s.text})
            for w in (s.words or []):
                words.append({"start": float(w.start), "end": float(w.end), "word": w.word.strip()})
            self.emit(min(70, 38 + int(32 * s.end / max(info.duration, 1))), "Transcribing")
        return words, segments, info.language

    def process(self):
        c = self.cfg
        tools = resolve_tools()
        if not (tools["yt-dlp"] and tools["ffmpeg"] and tools["ffprobe"]):
            raise RuntimeError("yt-dlp, ffmpeg and ffprobe must be available "
                               "(ffmpeg/ffprobe on PATH, yt-dlp via pip or PATH).")
        ffmpeg, ffprobe = tools["ffmpeg"], tools["ffprobe"]
        outdir = Path(c.get("outdir") or (Path.home() / "Videos" / "ClipForge"))
        outdir.mkdir(parents=True, exist_ok=True)
        ranges = c["ranges"]
        total = len(ranges)
        results = []
        for idx, (a, b) in enumerate(ranges, 1):
            self.check_cancel()
            base = f"[{idx}/{total}] "
            a_sec, b_sec = to_seconds(a), to_seconds(b)
            dur = max(b_sec - a_sec, 1)
            with tempfile.TemporaryDirectory(prefix="clipforge_") as tmp:
                tmp = Path(tmp)
                # ---- obtain the segment as segment.mp4 -------------------------
                local = c.get("local_path")
                if local:
                    self.emit(4, base + "Preparing local file")
                    if c.get("mode") == "audio":
                        src_name = Path(local).name
                        shutil.copy2(local, tmp / src_name)
                        src = tmp / src_name
                    else:
                        run([ffmpeg, "-y", "-ss", str(a_sec), "-to", str(b_sec), "-i", str(local),
                             "-c:v", "libx264", "-preset", "ultrafast", "-crf", "18",
                             "-c:a", "aac", "segment.mp4"], cwd=str(tmp), cancel=self.cancel)
                        src = tmp / "segment.mp4"
                else:
                    self.emit(2, base + "Downloading")
                    h = {"1080p": 1080, "720p": 720}.get(c.get("quality", "1080p"))
                    fmt = (f"bv*[height<={h}]+ba/b[height<={h}]/b" if h else "bv*+ba/b")

                    def on_dl(line):
                        m = re.search(r"\[download\]\s+([\d.]+)%", line)
                        if m:
                            self.emit(int(float(m.group(1)) * 0.3), base + "Downloading")
                    run([*tools["yt-dlp"], "--no-playlist", "--force-keyframes-at-cuts",
                         *yt_impersonate_args(c.get("url", "")),
                         "--retries", "10", "--fragment-retries", "10", "--extractor-retries", "5",
                         "--retry-sleep", "5",
                         "--download-sections", f"*{a}-{b}", "-f", fmt,
                         "--merge-output-format", "mp4", "-o", "segment.%(ext)s",
                         c["url"]], on_dl, cwd=str(tmp), cancel=self.cancel)
                    src = next(tmp.glob("segment.*"))
                    if src.suffix != ".mp4":
                        run([ffmpeg, "-y", "-i", src.name, "-c:v", "libx264", "-preset", "ultrafast",
                             "-crf", "18", "-c:a", "aac", "segment.mp4"],
                            cwd=str(tmp), cancel=self.cancel)
                        src = tmp / "segment.mp4"

                # ---- subtitles --------------------------------------------------
                words, segments = [], []
                if c.get("subs", True):
                    self.emit(32, base + "Extracting audio")
                    run([ffmpeg, "-y", "-i", src.name, "-vn", "-ac", "1", "-ar", "16000",
                         "audio.wav"], cwd=str(tmp), cancel=self.cancel)
                    self.emit(38, base + "Transcribing (first run downloads the model)")
                    words, segments, lang = self.transcribe(tmp / "audio.wav", c)
                    self.emit(70, base + f"Transcribed ({lang})")

                prefix = c.get("filename_prefix") or c.get("title") or "clip"
                loud = ["-af", "loudnorm=I=-16:TP=-1.5:LRA=11"] if c.get("loudnorm") else []

                # ---- audio-only mode -------------------------------------------
                if c.get("mode") == "audio":
                    out = self.next_name(outdir, prefix, a, b, "mp3")

                    def on_aud(line):
                        m = re.match(r"out_time_ms=(\d+)", line)
                        if m:
                            self.emit(min(97, 72 + int(25 * int(m.group(1)) / (dur * 1_000_000))),
                                      base + "Exporting MP3")
                    self.emit(72, base + "Exporting MP3")
                    run([ffmpeg, "-y", "-i", src.name, *loud, "-codec:a", "libmp3lame",
                         "-b:a", "192k", "-progress", "pipe:1", "-nostats", str(out)],
                        on_aud, cwd=str(tmp), cancel=self.cancel)
                    if segments and c.get("srt"):
                        build_srt(segments, out.with_suffix(".srt"))
                    if segments and c.get("vtt"):
                        build_vtt(segments, out.with_suffix(".vtt"))
                    results.append(out)
                    self.emit(100, base + "Done")
                    continue

                # ---- video mode -------------------------------------------------
                sw, sh, _ = probe(str(src), ffprobe)
                if not sw or not sh:
                    raise RuntimeError("Could not read the source video dimensions.")
                tw, th = target_size(c.get("aspect", "9:16"), c.get("quality", "1080p"), sw, sh)
                vf = [f"scale={tw}:{th}:force_original_aspect_ratio=increase", f"crop={tw}:{th}"]
                if words and c.get("burn", True):
                    build_ass(words, (tw, th), c.get("style", "Bold"),
                              tmp / "subs.ass", c.get("accent", "yellow"))
                    vf.append("ass=subs.ass")
                out = self.next_name(outdir, prefix, a, b, "mp4")
                if segments and c.get("srt"):
                    build_srt(segments, out.with_suffix(".srt"))
                if segments and c.get("vtt"):
                    build_vtt(segments, out.with_suffix(".vtt"))
                if segments and c.get("ass_out"):
                    build_ass(words, (tw, th), c.get("style", "Bold"),
                              out.with_suffix(".ass"), c.get("accent", "yellow"))

                def on_render(line):
                    m = re.match(r"out_time_ms=(\d+)", line)
                    if m:
                        self.emit(min(97, 72 + int(25 * int(m.group(1)) / (dur * 1_000_000))),
                                  base + "Rendering")
                self.emit(72, base + "Rendering")
                run([ffmpeg, "-y", "-i", src.name, "-vf", ",".join(vf),
                     "-c:v", "libx264", "-preset", "veryfast", "-crf", "20",
                     *loud, "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart",
                     "-progress", "pipe:1", "-nostats", str(out)],
                    on_render, cwd=str(tmp), cancel=self.cancel)
                if c.get("thumbnail", True):
                    try:
                        run([ffmpeg, "-y", "-ss", str(min(1.5, dur / 2)), "-i", str(out),
                             "-frames:v", "1", str(out.with_suffix(".jpg"))], cancel=self.cancel)
                    except Exception:
                        pass  # poster is a bonus; never fail a good clip over it
                results.append(out)
            self.emit(100, base + "Done")
        return results


def process_job(cfg, emit=lambda p, l: None, cancel=None):
    return Engine(cfg, emit=emit, cancel=cancel).process()
