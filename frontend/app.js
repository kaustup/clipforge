/* CLIPFORGE 2.0 frontend — one UI for PC browser, installed PWA and the Android app.
   All processing (yt-dlp/ffmpeg/Whisper) happens on the PC server; this is the client. */
"use strict";
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];

/* ---------- API base: PC-served page uses its own origin; the phone app
   (Capacitor/PWA-opened-offline) uses the saved PC address. ---------- */
function apiBase() {
  const saved = (localStorage.getItem("cf_server") || "").replace(/\/$/, "");
  if (saved) return saved;
  if (/^https?:$/.test(location.protocol)) return location.origin;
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
async function api(path, opts = {}) {
  const r = await fetch(API + path, { headers: { "Content-Type": "application/json" }, ...opts });
  if (!r.ok) { let m = r.statusText; try { m = (await r.json()).detail || m; } catch {} throw new Error(m); }
  return r.json();
}
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmtSize = (n) => n > 1e6 ? (n / 1e6).toFixed(1) + " MB" : Math.max(1, Math.round(n / 1024)) + " KB";
const fmtDur = (s) => { if (!s) return ""; s = Math.round(s); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60; return (h ? h + ":" + String(m).padStart(2, "0") : m) + ":" + String(x).padStart(2, "0"); };
const toSec = (ts) => ts.split(":").reduce((a, p) => a * 60 + +p, 0);
const toTs = (s) => { s = Math.round(s); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60; return h ? `${h}:${String(m).padStart(2, "0")}:${String(x).padStart(2, "0")}` : `${String(m).padStart(2, "0")}:${String(x).padStart(2, "0")}`; };

/* ---------- toasts ---------- */
function toast(msg, kind = "") {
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
    if (!$("#outdirInput").value) $("#outdirInput").value = s.default_outdir || "";
    $("#toolsStatus").innerHTML = Object.entries(s.tools).map(([k, v]) =>
      `<div class="tool-row"><span>${esc(k)}</span><b class="${v ? "ok" : "bad"}">${v ? "ready ✓" : "missing ✕"}</b></div>`).join("")
      + `<div class="tool-row"><span>server</span><b class="ok mono">${esc(API)}</b></div>`;
    const qr = $("#qrImg");
    qr.src = API + "/api/qr"; qr.classList.remove("hidden");
    $("#qrHint").textContent = "Point your phone camera at this code (same Wi-Fi), or use the address above.";
    return s;
  } catch {
    pill.classList.remove("ok"); txt.textContent = "server unreachable";
    $("#toolsStatus").innerHTML = `<div class="tool-row"><span>server</span><b class="bad">unreachable — ${esc(API)}</b></div>`;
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
  while (true) {
    try {
      const j = await api("/api/jobs/" + id);
      setProgress(j.progress, j.label || j.status);
      if (j.status === "done") {
        toast(`Done — ${j.files.filter(f => ["mp4", "mp3"].includes(f.kind)).length} clip(s) ready in your library`, "ok");
        finishBtn(); refreshJobs(); return;
      }
      if (j.status === "error") { toast("Error: " + (j.error || "job failed"), "err"); finishBtn(); refreshJobs(); return; }
      if (j.status === "cancelled") { toast("Job cancelled."); finishBtn(); refreshJobs(); return; }
    } catch (e) { /* transient network blip — keep polling */ }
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

/* ---------- library ---------- */
async function refreshJobs() {
  let jobs = [];
  try { jobs = await api("/api/jobs?limit=30"); } catch { return; }
  const box = $("#jobList");
  if (!jobs.length) { box.innerHTML = `<div class="empty">No clips yet. Generate a clip and it will appear here.</div>`; return; }
  box.innerHTML = jobs.map((j) => {
    const poster = (j.files || []).find((f) => f.kind === "jpg");
    const fileRows = (j.files || []).map((f) => {
      const url = `${API}/api/jobs/${j.id}/files/${encodeURIComponent(f.name)}`;
      const visual = f.kind === "mp4"
        ? `<video controls preload="metadata" playsinline ${poster ? `poster="${API}/api/jobs/${j.id}/files/${encodeURIComponent(poster.name)}"` : ""} src="${url}"></video>`
        : f.kind === "jpg" ? `<img class="thumb" src="${url}" alt="">`
        : `<div class="fi">${esc(f.kind.toUpperCase())}</div>`;
      const dl = f.kind === "srt" || f.kind === "vtt" || f.kind === "ass" || f.kind === "jpg";
      return `<div class="file">${visual}<div class="file-meta"><div class="file-name" title="${esc(f.name)}">${esc(f.name)}</div>
        <div class="file-sub">${esc(f.kind.toUpperCase())} · ${fmtSize(f.size)}</div></div>
        <a class="dl" href="${url}" download>Download</a></div>`;
    }).join("");
    const when = j.created_at ? new Date(j.created_at * 1000).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "";
    const stateLabel = j.status === "running" ? "Forging" : j.status.charAt(0).toUpperCase() + j.status.slice(1);
    return `<article class="job"><div class="job-head"><span class="job-state st-${j.status}">${stateLabel}</span>
      <span class="job-label">${esc(j.label || "")}</span><span class="file-sub">${when}</span></div>
      ${j.status === "running" || j.status === "queued" ? `<div class="bar"><i style="width:${j.progress}%"></i></div>` : ""}
      ${j.error ? `<div class="job-err">${esc(j.error.slice(0, 300))}</div>` : ""}
      <div class="files">${fileRows}</div>
      <div class="job-actions"><button class="mini-btn" data-copy="${esc(j.cfg?.outdir || "")}">Copy output folder</button>
      <button class="mini-btn danger" data-del="${j.id}">Delete ${j.files?.length ? "& files" : ""}</button></div></article>`;
  }).join("");
  $$("[data-copy]").forEach((b) => b.addEventListener("click", () => { navigator.clipboard?.writeText(b.dataset.copy); toast("Output folder copied.", "ok"); }));
  $$("[data-del]").forEach((b) => b.addEventListener("click", async () => {
    await api(`/api/jobs/${b.dataset.del}?files=true`, { method: "DELETE" }).catch(() => {});
    refreshJobs();
  }));
}
$("#refreshBtn").addEventListener("click", refreshJobs);
setInterval(async () => { if (document.querySelector(".st-running,.st-queued")) refreshJobs(); }, 4000);

/* ---------- settings modal ---------- */
$("#settingsBtn").addEventListener("click", () => {
  $("#settingsModal").classList.remove("hidden");
  $("#serverUrlInput").value = localStorage.getItem("cf_server") || API;
  checkStatus();
});
$("#closeSettings").addEventListener("click", () => $("#settingsModal").classList.add("hidden"));
$("#settingsModal").addEventListener("click", (e) => { if (e.target === e.currentTarget) e.currentTarget.classList.add("hidden"); });
$("#saveServerBtn").addEventListener("click", () => {
  const v = $("#serverUrlInput").value.trim().replace(/\/$/, "");
  if (v) localStorage.setItem("cf_server", v); else localStorage.removeItem("cf_server");
  toast("Saved. Reloading app…", "ok"); setTimeout(() => location.reload(), 700);
});

/* ---------- init ---------- */
loadPrefs();
buildKaraoke(); setPlaying(true); updatePreview(); renderTimeline(); refreshJobs(); checkStatus();
if ("serviceWorker" in navigator && /^https?:$/.test(location.protocol)) {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}
addEventListener("online", checkStatus);
