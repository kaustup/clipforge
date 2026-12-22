/* CLIPFORGE 2.0 frontend — one UI for PC browser, installed PWA and the Android app.
   All processing (yt-dlp/ffmpeg/Whisper) happens on the PC server; this is the client. */
"use strict";
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];

/* ---------- API base: PC-served page uses its own origin; the phone app
   (Capacitor, served from http://localhost inside the WebView) must use the
   saved PC address — its own origin is the phone itself, never the server. ---------- */
function isEmbeddedShell() {
  return location.protocol === "capacitor:"
    || (location.hostname === "localhost" && !location.port);
}
function apiBase() {
  const saved = (localStorage.getItem("cf_server") || "").replace(/\/$/, "");
  if (saved) return saved;
  if (/^https?:$/.test(location.protocol) && !isEmbeddedShell()) return location.origin;
  return "http://127.0.0.1:8765";
}
const API = apiBase();
const PRESET_PREF = "cf_prefs_v2";
let state = { source: "url", uploadedPath: null, meta: null, activeJob: null };
let prefs = {};
try { prefs = JSON.parse(localStorage.getItem(PRESET_PREF) || "{}"); } catch { prefs = {}; }
function savePrefs() {
  const ids = ["urlInput", "rangesInput", "qualitySel", "aspectSel", "modeSel", "modelSel", "langSel", "styleSel", "outdirInput"];
  const t = {};
  ids.forEach((id) => { t[id] = document.getElementById(id)?.value; });
  ["tSubs", "tBurn", "tSrt", "tVtt", "tAss", "tThumb", "tLoud", "tTranslate"].forEach((id) => { t[id] = document.getElementById(id)?.checked; });
  t.accent = document.querySelector(".accent.active")?.dataset.accent; t.preset = document.querySelector(".preset.active")?.dataset.preset;
  localStorage.setItem(PRESET_PREF, JSON.stringify(t));
}
function loadPrefs() {
  Object.entries(prefs).forEach(([id, v]) => {
    const el = document.getElementById(id); if (!el || v === undefined) return;
    if (el.type === "checkbox") el.checked = !!v; else el.value = v;
  });
  if (prefs.accent) $$(".accent").forEach((a) => a.classList.toggle("active", a.dataset.accent === prefs.accent));
  if (prefs.preset) $$(".preset").forEach((p) => p.classList.toggle("active", p.dataset.preset === prefs.preset));
}

/* ---------- appearance preferences (Settings → Appearance) ---------- */
const UI_PREF = "cf_ui_prefs";
let uiPrefs = {};
try { uiPrefs = JSON.parse(localStorage.getItem(UI_PREF) || "{}"); } catch { uiPrefs = {}; }
function saveUiPrefs() { try { localStorage.setItem(UI_PREF, JSON.stringify(uiPrefs)); } catch {} }
function resolvedTheme() {
  if (uiPrefs.theme === "light" || uiPrefs.theme === "dark") return uiPrefs.theme;
  return matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
}
function applyUi() {
  const root = document.documentElement;
  const theme = resolvedTheme();
  root.dataset.theme = theme;
  if (uiPrefs.accent) root.style.setProperty("--accent", uiPrefs.accent);
  if (uiPrefs.accentInk) root.style.setProperty("--accent-ink", uiPrefs.accentInk);
  root.dataset.density = uiPrefs.density === "compact" ? "compact" : "comfortable";
  root.dataset.motion = uiPrefs.motion === "reduced" ? "reduced" : "full";
  root.dataset.splash = uiPrefs.splash === false ? "off" : "on";
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = theme === "light" ? "#f2f2f4" : "#111113";
  if (uiPrefs.motion === "reduced") window.__cfReduced = true;
}
function syncAppearanceControls() {
  $$("#themeSeg .seg").forEach((b) => b.classList.toggle("active", b.dataset.theme === (uiPrefs.theme || "dark")));
  $$(".uaccent").forEach((b) => b.classList.toggle("active",
    (uiPrefs.accent || "#ff5c1a").toLowerCase() === (b.dataset.uaccent || "").toLowerCase()));
  const d = $("#densitySel"); if (d) d.value = uiPrefs.density === "compact" ? "compact" : "comfortable";
  const m = $("#motionSel"); if (m) m.value = uiPrefs.motion === "reduced" ? "reduced" : "full";
  const s = $("#splashToggle"); if (s) s.checked = uiPrefs.splash !== false;
}
$$("#themeSeg .seg").forEach((b) => b.addEventListener("click", () => {
  uiPrefs.theme = b.dataset.theme; saveUiPrefs(); applyUi(); syncAppearanceControls();
  toast(b.dataset.theme === "auto" ? "Theme follows your system." : `Theme: ${b.dataset.theme}`, "ok");
}));
$$(".uaccent").forEach((b) => b.addEventListener("click", () => {
  uiPrefs.accent = b.dataset.uaccent; uiPrefs.accentInk = b.dataset.uink;
  saveUiPrefs(); applyUi(); syncAppearanceControls();
}));
$("#densitySel")?.addEventListener("change", (e) => { uiPrefs.density = e.target.value; saveUiPrefs(); applyUi(); });
$("#motionSel")?.addEventListener("change", (e) => {
  uiPrefs.motion = e.target.value; saveUiPrefs(); applyUi();
  window.__cfReduced = e.target.value === "reduced" || matchMedia("(prefers-reduced-motion: reduce)").matches;
});
$("#splashToggle")?.addEventListener("change", (e) => { uiPrefs.splash = e.target.checked; saveUiPrefs(); applyUi(); });
matchMedia("(prefers-color-scheme: light)").addEventListener?.("change", () => { if (!uiPrefs.theme || uiPrefs.theme === "auto") applyUi(); });
applyUi();
function cfToken() { try { return localStorage.getItem("cf_token") || ""; } catch { return ""; } }
async function api(path, opts = {}) {
  const headers = { "Content-Type": "application/json", ...(opts.headers || {}) };
  const t = cfToken(); if (t) headers["X-CF-Token"] = t;
  let r;
  try {
    r = await fetch(API + path, { ...opts, headers, credentials: "same-origin" });
  } catch {
    throw new Error(`Can't reach ClipForge at ${API}. Is the PC server running — and is that your PC's address (not this phone)? Check Settings → PC server address.`);
  }
  const raw = await r.text();
  let data = null;
  try { data = JSON.parse(raw); } catch {}
  if (!r.ok) throw new Error((data && data.detail) || r.statusText || `Request failed (${r.status})`);
  if (data === null) {
    throw new Error(`Wrong address: ${API} answered with a web page, not ClipForge. Set your PC's ClipForge address in Settings (gear icon).`);
  }
  return data;
}
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmtSize = (n) => n > 1e6 ? (n / 1e6).toFixed(1) + " MB" : Math.max(1, Math.round(n / 1024)) + " KB";
const fmtDur = (s) => { if (!s) return ""; s = Math.round(s); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60; return (h ? h + ":" + String(m).padStart(2, "0") : m) + ":" + String(x).padStart(2, "0"); };
const toSec = (ts) => ts.split(":").reduce((a, p) => a * 60 + +p, 0);
const toTs = (s) => { s = Math.round(s); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60; return h ? `${h}:${String(m).padStart(2, "0")}:${String(x).padStart(2, "0")}` : `${String(m).padStart(2, "0")}:${String(x).padStart(2, "0")}`; };

/* ---------- toasts ---------- */
let lastToast = "", lastToastAt = 0;
function toast(msg, kind = "") {
  const now = Date.now();
  if (msg === lastToast && now - lastToastAt < 3000) return;  // no toast spam on retry loops
  lastToast = msg; lastToastAt = now;
  const t = document.createElement("div"); t.className = "toast " + kind; t.textContent = msg;
  $("#toasts").appendChild(t);
  setTimeout(() => { t.classList.add("out"); setTimeout(() => t.remove(), 380); }, 4200);
}
/* ---------- karaoke caption preview with transport timecode ---------- */
const DEMO = "THIS IS WHERE THE MAGIC HAPPENS";
let karaoke = { playing: true, i: 0, t0: performance.now(), pausedAt: 0 };
function tcString(ms) {
  const t = Math.floor(ms / 1000), f = Math.floor(ms % 1000 / 40);
  const p = (n) => String(n).padStart(2, "0");
  return `${p(Math.floor(t / 3600))}:${p(Math.floor(t % 3600 / 60))}:${p(t % 60)}:${p(f)}`;
}
function buildKaraoke() {
  const box = $("#karaoke");
  box.innerHTML = DEMO.split(" ").map((w) => `<span class="w">${esc(w)}</span>`).join("");
  const words = $$("#karaoke .w");
  clearInterval(box._t);
  karaoke.t0 = performance.now(); karaoke.i = 0;
  box._t = setInterval(() => {
    if (!karaoke.playing) return;
    words.forEach((w, k) => w.classList.toggle("on", k === karaoke.i));
    const ro = $("#tcReadout"); if (ro) ro.textContent = tcString(performance.now() - karaoke.t0);
    karaoke.i = (karaoke.i + 1) % words.length;
  }, 420);
}
function setPlaying(on) {
  karaoke.playing = on;
  $("#playIcon").classList.toggle("hidden", on);
  $("#pauseIcon").classList.toggle("hidden", !on);
  if (on) karaoke.t0 = performance.now() - karaoke.pausedAt;
  else karaoke.pausedAt = performance.now() - karaoke.t0;
}
$("#playBtn")?.addEventListener("click", () => setPlaying(!karaoke.playing));

/* ---------- timeline strip: ranges as blocks on a ruler ---------- */
function parseRangeLine(ln) {
  const m = ln.trim().match(/^(\d+(?::\d+){0,2})\s*(?:[-–>]+\s*(\d+(?::\d+){0,2}))?\s*$/);
  if (!m) return null;
  const a = toSec(m[1]), b = m[2] ? toSec(m[2]) : a + 60;
  return b > a ? { a, b, label: ln.trim() } : null;
}
function renderTimeline() {
  const track = $("#tlTrack"), scale = $("#tlScale"); if (!track) return;
  const lines = $("#rangesInput").value.split("\n");
  const parsed = lines.map((ln, i) => ({ ...parseRangeLine(ln), i, raw: ln })).filter((r) => r.a !== undefined && r.a !== null);
  const first = parsed[0];
  $("#tcRange").textContent = first ? `${toTs(first.a)} – ${toTs(first.b)}` : "—";
  if (!parsed.length) {
    track.innerHTML = `<div class="tl-empty">No valid ranges</div>`;
    scale.innerHTML = "";
    return;
  }
  const max = Math.max(...parsed.map((r) => r.b));
  track.innerHTML = parsed.map((r) =>
    `<div class="tl-block" data-line="${r.i}" title="${esc(r.label)} — click to remove" style="left:${(r.a / max * 100).toFixed(2)}%;width:${Math.max((r.b - r.a) / max * 100, 1.5).toFixed(2)}%"><span class="mono">${esc(r.label)}</span></div>`).join("");
  scale.innerHTML = `<span>00:00</span><span>${toTs(max / 2)}</span><span>${toTs(max)}</span>`;
  $$("#tlTrack .tl-block").forEach((b) => b.addEventListener("click", () => {
    const ta = $("#rangesInput"), ls = ta.value.split("\n");
    ls.splice(+b.dataset.line, 1);
    ta.value = ls.join("\n");
    renderTimeline(); savePrefs();
  }));
}
function accentCss(name) {
  return { yellow: "#ffe600", orange: "#ff8a3d", cyan: "#00e5ff", pink: "#ff4da6", green: "#00ffaa", white: "#ffffff" }[name] || "#ffe600";
}
function updatePreview() {
  const asp = $("#aspectSel").value, style = $("#styleSel").value;
  const phone = $("#phoneFrame");
  phone.className = "monitor" + (asp === "16:9" ? " wide" : asp === "1:1" ? " square" : asp === "4:5" ? " story" : "");
  $("#liveTag").textContent = asp === "Original" ? "Original" : asp;
  const k = $("#karaoke");
  k.className = "karaoke" + (style === "Clean" ? " clean" : style === "Minimal" ? " minimal" : "");
  const accent = document.querySelector(".accent.active")?.dataset.accent || "yellow";
  document.documentElement.style.setProperty("--cap", accentCss(accent));
  $("#previewHint").textContent = style === "Clean" ? "Clean sentence captions, easy to read"
    : style === "Minimal" ? "Minimal captions — small and low in the frame"
    : style === "Neon" ? "Neon captions in the highlight colour, word by word"
    : "Burned-in caption style, playing live";
}

/* ---------- server status ---------- */
async function checkStatus() {
  const pill = $("#serverPill"), txt = $("#serverPillText");
  try {
    const s = await api("/api/status");
    pill.classList.add("ok"); txt.textContent = "PC server online";
    try {
      const cfg = await api("/api/config");
      if (!$("#outdirInput").value && cfg.default_outdir) $("#outdirInput").value = cfg.default_outdir;
    } catch { /* token not set yet on this device — outdir stays editable */ }
    $("#toolsStatus").innerHTML = Object.entries(s.tools).map(([k, v]) =>
      `<div class="tool-row"><span>${esc(k)}</span><b class="${v ? "ok" : "bad"}">${v ? "ready ✓" : "missing ✕"}</b></div>`).join("")
      + `<div class="tool-row"><span>server</span><b class="ok mono">${esc(API)}</b></div>`;
    const qr = $("#qrImg");
    qr.src = API + "/api/qr"; qr.classList.remove("hidden");
    $("#qrHint").textContent = "Point your phone camera at this code (same Wi-Fi), or use the address above.";
    return s;
  } catch {
    pill.classList.remove("ok"); txt.textContent = "server unreachable";
    $("#toolsStatus").innerHTML = `<div class="tool-row"><span>server (current address)</span><b class="bad mono">${esc(API)}</b></div>`
      + `<div class="tool-row"><span>fix</span><b>Set the PC's ClipForge address above${cfToken() ? " (token saved ✓)" : " + token"}</b></div>`;
    if (isEmbeddedShell() && !localStorage.getItem("cf_server")) {
      toast(`Phone app has no PC address yet — tap the gear, set the server address${cfToken() ? "" : " and token"}.`, "err");
    }
    return null;
  }
}

/* ---------- source tabs ---------- */
$$(".tab").forEach((t) => t.addEventListener("click", () => {
  $$(".tab").forEach((x) => x.classList.toggle("active", x === t));
  state.source = t.dataset.source;
  ["url", "upload", "local"].forEach((s) => $("#pane-" + s).classList.toggle("hidden", s !== state.source));
}));

/* ---------- metadata & chapters ---------- */
$("#fetchBtn").addEventListener("click", async () => {
  const url = $("#urlInput").value.trim(); if (!url) return toast("Paste a video link first.", "err");
  $("#metaSkeleton").classList.remove("hidden"); $("#metaCard").classList.add("hidden");
  try {
    const m = await api("/api/metadata", { method: "POST", body: JSON.stringify({ url }) });
    state.meta = m;
    $("#metaThumb").src = m.thumbnail || ""; $("#phoneThumb").src = m.thumbnail || ""; $("#phoneThumb").classList.toggle("hidden", !m.thumbnail);
    $("#metaTitle").textContent = m.title || "Untitled video";
    $("#metaSub").textContent = [m.uploader, m.duration ? fmtDur(m.duration) : "", m.view_count ? Number(m.view_count).toLocaleString() + " views" : ""].filter(Boolean).join(" · ");
    $("#metaChapters").innerHTML = (m.chapters || []).map((c, i) =>
      `<button class="chapter" data-i="${i}">${esc(toTs(c.start_time))} ${esc(c.title || "Part " + (i + 1))}</button>`).join("");
    $$("#metaChapters .chapter").forEach((b) => b.addEventListener("click", () => {
      const c = m.chapters[+b.dataset.i];
      setRanges([`${toTs(c.start_time)} - ${toTs(c.end_time)}`]);
      toast(`Chapter range added: ${c.title || ""}`);
    }));
    $("#chaptersBtn").classList.toggle("hidden", !(m.chapters || []).length);
    $("#metaCard").classList.remove("hidden");
  } catch (e) { toast("Could not read that link: " + e.message, "err"); }
  finally { $("#metaSkeleton").classList.add("hidden"); }
});
function setRanges(lines) {
  const ta = $("#rangesInput");
  const cur = ta.value.split("\n").filter((l) => l.trim());
  ta.value = [...cur.filter((l) => /^\s*\d/.test(l) && !lines.includes(l)), ...lines].join("\n");
  savePrefs(); renderTimeline();
}
$("#chaptersBtn").addEventListener("click", () => {
  const ch = state.meta?.chapters || []; if (!ch.length) return;
  $("#rangesInput").value = ch.map((c) => `${toTs(c.start_time)} - ${toTs(c.end_time)}`).join("\n");
  savePrefs(); renderTimeline(); toast(`Split into ${ch.length} chapter clips`);
});
$$(".chip").forEach((c) => c.addEventListener("click", () => {
  const m = $("#rangesInput").value.match(/(\d+(?::\d+){0,2})/);
  if (!m) return toast("Type a start time first, e.g. 00:04:45", "err");
  const a = toSec(m[1]);
  setRanges([`${m[1]} - ${toTs(a + +c.dataset.add)}`]);
}));

/* ---------- upload ---------- */
const dz = $("#dropzone"), fi = $("#fileInput");
dz.addEventListener("click", () => fi.click());
dz.addEventListener("keydown", (e) => { if (e.key === "Enter") fi.click(); });
["dragover", "dragenter"].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add("drag"); }));
["dragleave", "drop"].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove("drag"); }));
dz.addEventListener("drop", (e) => { const f = e.dataTransfer.files[0]; if (f) uploadFile(f); });
fi.addEventListener("change", () => { if (fi.files[0]) uploadFile(fi.files[0]); });
function uploadFile(file) {
  $("#uploadName").textContent = `Uploading ${file.name} (${fmtSize(file.size)})…`;
  const bar = $("#uploadBar"); bar.classList.remove("hidden"); const fill = bar.querySelector("i");
  const xhr = new XMLHttpRequest();
  xhr.open("POST", API + "/api/uploads");
  const tk = cfToken(); if (tk) xhr.setRequestHeader("X-CF-Token", tk);
  xhr.upload.onprogress = (e) => { if (e.lengthComputable) fill.style.width = Math.round(e.loaded / e.total * 100) + "%"; };
  xhr.onload = () => {
    try {
      const r = JSON.parse(xhr.responseText);
      if (xhr.status >= 300) throw new Error(r.detail || "Upload failed");
      state.uploadedPath = r.local_path;
      $("#uploadName").textContent = `✓ ${r.name} ready on the PC server`;
      fill.style.width = "100%"; toast("Video uploaded to your PC. Now set ranges and generate.", "ok");
    } catch (e) { $("#uploadName").textContent = "Upload failed: " + e.message; toast("Upload failed: " + e.message, "err"); }
  };
  xhr.onerror = () => toast("Upload failed — is the PC server reachable?", "err");
  const fd = new FormData(); fd.append("file", file); xhr.send(fd);
}

/* ---------- presets / accents / preview wiring ---------- */
const PRESETS = {
  reels: { aspect: "9:16", quality: "1080p" }, youtube: { aspect: "16:9", quality: "1080p" },
  square: { aspect: "1:1", quality: "1080p" }, story: { aspect: "4:5", quality: "1080p" },
  original: { aspect: "Original", quality: "Original" },
};
$$(".preset").forEach((p) => p.addEventListener("click", () => {
  $$(".preset").forEach((x) => x.classList.toggle("active", x === p));
  const pr = PRESETS[p.dataset.preset];
  $("#aspectSel").value = pr.aspect; $("#qualitySel").value = pr.quality;
  updatePreview(); savePrefs();
}));
$("#aspectSel").addEventListener("change", () => { $$(".preset").forEach((x) => x.classList.remove("active")); updatePreview(); savePrefs(); });
$("#qualitySel").addEventListener("change", savePrefs);
$("#styleSel").addEventListener("change", () => { updatePreview(); savePrefs(); });
$$(".accent").forEach((a) => a.addEventListener("click", () => {
  $$(".accent").forEach((x) => x.classList.toggle("active", x === a)); updatePreview(); savePrefs();
}));
["modelSel", "langSel", "modeSel"].forEach((id) => $("#" + id).addEventListener("change", savePrefs));
["tSubs", "tBurn", "tSrt", "tVtt", "tAss", "tThumb", "tLoud", "tTranslate"].forEach((id) => $("#" + id).addEventListener("change", savePrefs));
$("#rangesInput").addEventListener("input", () => { savePrefs(); renderTimeline(); });
$("#urlInput").addEventListener("input", savePrefs);
$("#outdirInput").addEventListener("input", savePrefs);

/* ---------- generate / poll ---------- */
function collectCfg() {
  const cfg = {
    ranges_text: $("#rangesInput").value, quality: $("#qualitySel").value, aspect: $("#aspectSel").value,
    model: $("#modelSel").value, lang: $("#langSel").value, style: $("#styleSel").value,
    accent: document.querySelector(".accent.active")?.dataset.accent || "yellow",
    subs: $("#tSubs").checked, burn: $("#tBurn").checked, srt: $("#tSrt").checked, vtt: $("#tVtt").checked,
    ass_out: $("#tAss").checked, thumbnail: $("#tThumb").checked, loudnorm: $("#tLoud").checked,
    translate: $("#tTranslate").checked, mode: $("#modeSel").value,
    outdir: $("#outdirInput").value.trim() || undefined,
    title: state.meta?.title || undefined,
  };
  if (state.source === "url") cfg.url = $("#urlInput").value.trim();
  if (state.source === "upload") cfg.local_path = state.uploadedPath;
  if (state.source === "local") cfg.local_path = $("#localPath").value.trim();
  return cfg;
}
$("#goBtn").addEventListener("click", async () => {
  const cfg = collectCfg();
  if (!cfg.url && !cfg.local_path) return toast(state.source === "upload" ? "Upload a video first." : "Add a link or file first.", "err");
  const btn = $("#goBtn"); btn.disabled = true; $("#goLabel").textContent = "Working";
  $("#progressWrap").classList.remove("hidden"); setProgress(2, "Queueing…");
  try {
    const job = await api("/api/jobs", { method: "POST", body: JSON.stringify(cfg) });
    state.activeJob = job.id; pollJob(job.id);
    toast("Job started — watch it forge below.", "ok");
  } catch (e) {
    toast(e.message, "err"); btn.disabled = false; $("#goLabel").textContent = "Generate clips";
    $("#progressWrap").classList.add("hidden");
  }
});
let shownPct = 0;
function setProgress(p, label) {
  shownPct = p; $("#barFill").style.width = p + "%"; $("#pctText").textContent = p + "%";
  if (label) $("#statusText").textContent = label;
}
async function pollJob(id) {
  let failures = 0;
  while (true) {
    try {
      const j = await api("/api/jobs/" + id);
      failures = 0;
      setProgress(j.progress, j.label || j.status);
      if (j.status === "done") {
        toast(`Done — ${j.files.filter(f => ["mp4", "mp3"].includes(f.kind)).length} clip(s) saved to your Library vault`, "ok");
        finishBtn(); refreshJobs(); refreshLibrary(); return;
      }
      if (j.status === "error") { toast("Error: " + (j.error || "job failed"), "err"); finishBtn(); refreshJobs(); return; }
      if (j.status === "cancelled") { toast("Job cancelled."); finishBtn(); refreshJobs(); return; }
    } catch (e) {
      if (++failures >= 8) {  // server gone or wrong address — say so once, stop hammering
        toast("Lost the PC server: " + e.message, "err");
        finishBtn(); refreshJobs(); return;
      }
    }
    await new Promise((r) => setTimeout(r, 900));
  }
}
function finishBtn() {
  const btn = $("#goBtn"); btn.disabled = false; $("#goLabel").textContent = "Generate clips";
  setTimeout(() => $("#progressWrap").classList.add("hidden"), 2600);
}
$("#cancelBtn").addEventListener("click", async () => {
  if (!state.activeJob) return;
  await api(`/api/jobs/${state.activeJob}/cancel`, { method: "POST" }).catch(() => {});
  toast("Cancelling…");
});

/* ---------- job queue ---------- */
async function refreshJobs() {
  let jobs = [];
  try { jobs = await api("/api/jobs?limit=30"); } catch { return; }
  const box = $("#jobList");
  if (!jobs.length) { box.innerHTML = `<div class="empty">No jobs yet. Generate a clip and it will appear here — then live in your Library below.</div>`; return; }
  box.innerHTML = jobs.map((j, idx) => {
    const nClips = (j.files || []).filter((f) => ["mp4", "mp3"].includes(f.kind)).length;
    const when = j.created_at ? new Date(j.created_at * 1000).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "";
    const stateLabel = j.status === "running" ? "Forging" : j.status.charAt(0).toUpperCase() + j.status.slice(1);
    return `<article class="job" style="--i:${idx}"><div class="job-head"><span class="job-state st-${j.status}">${stateLabel}</span>
      <span class="job-label">${esc(j.label || "")}</span><span class="file-sub">${when}</span></div>
      ${j.status === "running" || j.status === "queued" ? `<div class="bar"><i style="width:${j.progress}%"></i></div>` : ""}
      ${j.error ? `<div class="job-err">${esc(j.error.slice(0, 300))}</div>` : ""}
      ${j.status === "done" ? `<div class="file-sub" style="margin-top:6px">${nClips} clip(s) vaulted in your Library</div>` : ""}
      <div class="job-actions">${j.status === "running" || j.status === "queued" ? `<button class="mini-btn danger" data-cancel="${j.id}">Cancel</button>` : ""}
      <button class="mini-btn" data-copy="${esc(j.cfg?.outdir || "")}">Copy output folder</button>
      <button class="mini-btn danger" data-del="${j.id}">Remove job</button></div></article>`;
  }).join("");
  $$("[data-copy]").forEach((b) => b.addEventListener("click", () => { navigator.clipboard?.writeText(b.dataset.copy); toast("Output folder copied.", "ok"); }));
  $$("[data-cancel]").forEach((b) => b.addEventListener("click", async () => {
    await api(`/api/jobs/${b.dataset.cancel}/cancel`, { method: "POST" }).catch(() => {});
    toast("Cancelling…");
  }));
  $$("[data-del]").forEach((b) => b.addEventListener("click", async () => {
    await api(`/api/jobs/${b.dataset.del}`, { method: "DELETE" }).catch(() => {});
    refreshJobs();
  }));
}
$("#refreshBtn").addEventListener("click", () => { refreshJobs(); refreshLibrary(); });
setInterval(async () => { if (document.querySelector(".st-running,.st-queued")) { refreshJobs(); refreshLibrary(); } }, 4000);

/* ---------- library vault ---------- */
const libState = { q: "", kind: "all", sort: "newest", items: [] };
const libFileUrl = (id, name) => `${API}/api/library/${id}/files/${encodeURIComponent(name)}`;
function clipStateBadge(i) {
  if (!i.managed_exists) return `<span class="badge bad">vault copy missing</span>`;
  if (!i.original_exists) return `<span class="badge warn">original deleted · vault copy safe</span>`;
  return `<span class="badge ok">vault copy ✓</span>`;
}
async function refreshLibrary() {
  let data;
  try {
    const qs = new URLSearchParams(libState); 
    data = await api("/api/library?" + qs.toString());
  } catch { return; }
  libState.items = data.items;
  const s = data.stats;
  $("#libStats").textContent = `${s.count} clip${s.count === 1 ? "" : "s"} · ${fmtSize(s.total_bytes)} vaulted locally` +
    (s.vault_missing_original ? ` · ${s.vault_missing_original} original(s) deleted but kept` : "");
  $("#navCount").textContent = s.count ? s.count : "";
  const grid = $("#libraryGrid");
  if (!data.items.length) {
    grid.innerHTML = `<div class="empty lib-empty">${libState.q || libState.kind !== "all"
      ? "No clips match that search/filter yet."
      : "No clips yet — forge your first one above and it will be kept here forever (locally)."}</div>`;
    return;
  }
  grid.innerHTML = data.items.map((i, idx) => {
    const poster = i.poster ? `<img class="clip-poster" loading="lazy" src="${libFileUrl(i.id, i.poster)}" alt="">` : "";
    const media = ["mp4", "mkv", "mov", "webm"].includes(i.kind)
      ? (poster || `<video class="clip-poster" preload="metadata" playsinline muted src="${libFileUrl(i.id, i.name)}"></video>`)
      : i.kind === "mp3" || i.kind === "m4a" || i.kind === "wav"
        ? `<div class="clip-audio"><svg viewBox="0 0 24 24" width="30" height="30" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg></div>`
        : `<div class="clip-audio">${esc(i.kind.toUpperCase())}</div>`;
    const rangeTxt = (i.ranges || []).map((r) => Array.isArray(r) ? r.join("–") : r).join(", ");
    const when = i.created_at ? new Date(i.created_at * 1000).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" }) : "";
    const metaBits = [rangeTxt, i.aspect, i.quality, i.source_type].filter(Boolean).join(" · ");
    const canRerun = (i.ranges || []).length > 0;
    return `<article class="clip-card" style="--i:${idx}">
      <div class="clip-media">${media}<span class="clip-kind mono">${esc(i.kind.toUpperCase())}</span></div>
      <div class="clip-body">
        <div class="clip-name" title="${esc(i.name)}">${esc(i.title || i.name)}</div>
        <div class="clip-file mono" title="${esc(i.name)}">${esc(i.name)}</div>
        <div class="clip-meta mono">${esc(metaBits)}</div>
        <div class="clip-sub mono">${fmtSize(i.size)} · ${when}</div>
        <div class="clip-badges">${clipStateBadge(i)}<span class="badge ghost mono" title="SHA-256 of the vault copy">sha ${esc((i.sha256 || "").slice(0, 10))}…</span></div>
        <div class="clip-actions">
          ${i.managed_exists ? `<button class="mini-btn primary" data-play="${i.id}">Play</button><a class="mini-btn" href="${libFileUrl(i.id, i.name)}" download>Download</a>` : ""}
          ${canRerun ? `<button class="mini-btn" data-rerun="${i.id}" title="Re-cut this clip from its saved source + ranges">↻ Re-run</button>` : ""}
          <button class="mini-btn" data-copypath="${esc(i.original_path)}" title="Copy the original output path">Copy path</button>
          <button class="mini-btn danger" data-libdel="${i.id}">Remove</button>
        </div>
      </div></article>`;
  }).join("");
  $$("[data-play]").forEach((b) => b.addEventListener("click", () => openPlayer(b.dataset.play)));
  $$("[data-rerun]").forEach((b) => b.addEventListener("click", () => rerunClip(b.dataset.rerun, b)));
  $$("[data-copypath]").forEach((b) => b.addEventListener("click", () => { navigator.clipboard?.writeText(b.dataset.copypath); toast("Original path copied.", "ok"); }));
  $$("[data-libdel]").forEach((b) => b.addEventListener("click", async () => {
    if (b.dataset.armed !== "1") { b.dataset.armed = "1"; b.textContent = "Click again to remove vault copy"; setTimeout(() => { b.dataset.armed = ""; b.textContent = "Remove"; }, 3000); return; }
    await api(`/api/library/${b.dataset.libdel}`, { method: "DELETE" }).catch(() => {});
    toast("Removed from your local vault. The output-folder file was left untouched.", "ok");
    refreshLibrary();
  }));
}
async function rerunClip(id, btn) {
  btn.disabled = true; const old = btn.textContent; btn.textContent = "Queueing…";
  try {
    const job = await api(`/api/library/${id}/rerun`, { method: "POST" });
    state.activeJob = job.id;
    $("#progressWrap").classList.remove("hidden"); setProgress(2, "Re-cutting from Library…");
    $("#goBtn").disabled = true; $("#goLabel").textContent = "Working";
    document.querySelector(".create")?.scrollIntoView({ behavior: window.__cfReduced ? "auto" : "smooth", block: "start" });
    toast("Re-cut queued — same source, ranges and settings as the original.", "ok");
    pollJob(job.id);
  } catch (e) { toast(e.message, "err"); }
  btn.disabled = false; btn.textContent = old;
}
let libSearchT = null;
$("#libSearch").addEventListener("input", (e) => {
  clearTimeout(libSearchT);
  libSearchT = setTimeout(() => { libState.q = e.target.value.trim(); refreshLibrary(); }, 250);
});
$$("#libFilters .fchip").forEach((c) => c.addEventListener("click", () => {
  $$("#libFilters .fchip").forEach((x) => x.classList.toggle("active", x === c));
  libState.kind = c.dataset.kind; refreshLibrary();
}));
$("#libSort").addEventListener("change", (e) => { libState.sort = e.target.value; refreshLibrary(); });

/* ---------- player modal ---------- */
function openPlayer(id) {
  const i = libState.items.find((x) => x.id === id); if (!i) return;
  $("#playerTitle").textContent = i.title || i.name;
  const url = libFileUrl(i.id, i.name);
  $("#playerStage").innerHTML = i.kind === "mp3" || i.kind === "m4a" || i.kind === "wav"
    ? `<audio controls autoplay src="${url}"></audio><div class="clip-audio big">${esc(i.kind.toUpperCase())}</div>`
    : `<video controls autoplay playsinline src="${url}" ${i.poster ? `poster="${libFileUrl(i.id, i.poster)}"` : ""}></video>`;
  $("#playerMeta").textContent = [i.name, fmtSize(i.size), i.aspect, i.quality,
    (i.ranges || []).map((r) => Array.isArray(r) ? r.join("–") : r).join(", ")].filter(Boolean).join(" · ");
  $("#playerActions").innerHTML = `<a class="btn" href="${url}" download>Download</a>
    ${(i.ranges || []).length ? `<button class="btn" id="playerRerun">↻ Re-run this clip</button>` : ""}
    <span class="hint-txt">${i.original_exists ? "Original file still in the output folder." : "Original was deleted — this vault copy is your surviving copy."}</span>`;
  const rb = $("#playerRerun");
  if (rb) rb.addEventListener("click", () => { closePlayer(); rerunClip(i.id, rb); });
  $("#playerModal").classList.remove("hidden");
}
function closePlayer() {
  $("#playerModal").classList.add("hidden");
  $("#playerStage").innerHTML = "";  // stops playback/download
}
$("#closePlayer").addEventListener("click", closePlayer);
$("#playerModal").addEventListener("click", (e) => { if (e.target === e.currentTarget) closePlayer(); });
addEventListener("keydown", (e) => { if (e.key === "Escape") { closePlayer(); $("#settingsModal").classList.add("hidden"); } });

/* ---------- settings modal ---------- */
$("#settingsBtn").addEventListener("click", () => {
  $("#settingsModal").classList.remove("hidden");
  $("#serverUrlInput").value = localStorage.getItem("cf_server") || API;
  syncAppearanceControls();
  checkStatus();
});
$("#closeSettings").addEventListener("click", () => $("#settingsModal").classList.add("hidden"));
$("#settingsModal").addEventListener("click", (e) => { if (e.target === e.currentTarget) e.currentTarget.classList.add("hidden"); });
$("#saveServerBtn").addEventListener("click", () => {
  const v = $("#serverUrlInput").value.trim().replace(/\/$/, "");
  if (v) localStorage.setItem("cf_server", v); else localStorage.removeItem("cf_server");
  toast("Saved. Reloading app…", "ok"); setTimeout(() => location.reload(), 700);
});
$("#saveTokenBtn").addEventListener("click", () => {
  const v = $("#tokenInput").value.trim();
  if (v) localStorage.setItem("cf_token", v); else localStorage.removeItem("cf_token");
  toast(v ? "Token saved on this device. Reloading…" : "Token cleared.", "ok");
  setTimeout(() => location.reload(), 700);
});
$("#settingsBtn").addEventListener("click", () => {
  $("#tokenInput").placeholder = cfToken() ? "Token saved on this device ✓ (paste to replace)" : "Paste the token from the PC (data/.token)";
});

/* ---------- splash logo transition ---------- */
(function runSplash() {
  const splash = $("#splash");
  if (!splash) { document.body.classList.add("ready"); return; }
  const reduced = !!window.__cfReduced || uiPrefs.motion === "reduced";
  if (uiPrefs.splash === false) {
    splash.remove();
    document.body.classList.add("ready");
    return;
  }
  document.body.classList.add("splashing");
  const t0 = performance.now();
  const MIN = reduced ? 120 : 1150, MAX = reduced ? 200 : 2100;
  let done = false;
  function finish() {
    if (done) return; done = true;
    splash.classList.add("done");
    document.body.classList.remove("splashing");
    document.body.classList.add("ready");
    setTimeout(() => splash.remove(), reduced ? 40 : 850);
  }
  function maybeFinish() {
    const el = performance.now() - t0;
    if (el >= MIN) finish();
    else setTimeout(maybeFinish, MIN - el + 30);
  }
  setTimeout(maybeFinish, MIN);
  setTimeout(finish, MAX);
  const skip = () => finish();
  splash.addEventListener("click", skip, { once: true });
  addEventListener("keydown", skip, { once: true });
})();

/* ---------- scrolled topbar ---------- */
addEventListener("scroll", () => {
  document.querySelector(".topbar")?.classList.toggle("scrolled", scrollY > 8);
}, { passive: true });

/* ---------- init ---------- */
loadPrefs();
buildKaraoke(); setPlaying(true); updatePreview(); renderTimeline(); refreshJobs(); refreshLibrary(); checkStatus();
if ("serviceWorker" in navigator && /^https?:$/.test(location.protocol)) {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}
addEventListener("online", checkStatus);
