/* ClipForge landing v2 — splash loader, interactive demo, reveals, counters,
   tilt, magnetic buttons, parallax, marquee, scroll progress. */
"use strict";
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const reduced = !!window.__cfReduced;

/* ---------- splash loader: logo draws, % counts, curtain lifts ---------- */
(function runSplash() {
  const splash = $("#splash"), fill = $("#splashFill"), pct = $("#splashPct");
  document.body.classList.add("splashing");
  const t0 = performance.now();
  const MIN = reduced ? 150 : 1400, MAX = reduced ? 250 : 2600;
  let done = false, shown = 0;
  function finish() {
    if (done) return; done = true;
    if (fill) fill.style.width = "100%";
    if (pct) pct.textContent = "100%";
    splash?.classList.add("done");
    document.body.classList.remove("splashing");
    document.body.classList.add("ready");
    startCounters();
    setTimeout(() => splash?.remove(), reduced ? 60 : 950);
  }
  const tick = setInterval(() => {
    const el = performance.now() - t0;
    const target = Math.min(100, Math.round((el / MAX) * 100));
    shown = Math.min(100, shown + Math.max(1, Math.round((target - shown) * 0.28) + 1));
    if (fill) fill.style.width = shown + "%";
    if (pct) pct.textContent = shown + "%";
    if (el >= MIN && shown >= 97) { clearInterval(tick); finish(); }
    else if (el >= MAX) { clearInterval(tick); finish(); }
  }, 45);
  splash?.addEventListener("click", () => { clearInterval(tick); finish(); }, { once: true });
  addEventListener("keydown", () => { clearInterval(tick); finish(); }, { once: true });
})();

/* ---------- scroll reveals (below-the-fold sections) ---------- */
const io = new IntersectionObserver((entries) => {
  entries.forEach((e) => { if (e.isIntersecting) { e.target.classList.add("in"); io.unobserve(e.target); } });
}, { threshold: 0.1, rootMargin: "0px 0px -6% 0px" });
$$(".reveal").forEach((el) => {
  const hero = el.closest(".hero");
  if (!hero) el.classList.add("watched");
  io.observe(el);
});

/* ---------- animated counters ---------- */
let countersStarted = false;
function startCounters() {
  if (countersStarted) return; countersStarted = true;
  $$(".count").forEach((el) => {
    const to = +el.dataset.to || 0;
    if (reduced) { el.textContent = to; return; }
    const t0 = performance.now(), dur = 1100;
    (function step(now) {
      const p = Math.min(1, (now - t0) / dur);
      el.textContent = Math.round(to * (1 - Math.pow(1 - p, 3)));
      if (p < 1) requestAnimationFrame(step);
    })(t0);
  });
}

/* ---------- karaoke caption loop ---------- */
const DEMO = "THIS IS WHERE THE MAGIC HAPPENS";
const box = $("#karaoke");
const words = DEMO.split(" ").map((w) => {
  const el = document.createElement("span");
  el.className = "w"; el.textContent = w; box.appendChild(el); return el;
});
let ki = 0; const kt0 = performance.now();
setInterval(() => {
  words.forEach((w, k) => w.classList.toggle("on", k === ki));
  const ro = $("#tcReadout");
  if (ro) {
    const ms = performance.now() - kt0, t = Math.floor(ms / 1000), f = Math.floor(ms % 1000 / 40);
    const p = (n) => String(n).padStart(2, "0");
    ro.textContent = `${p(Math.floor(t / 3600))}:${p(Math.floor(t % 3600 / 60))}:${p(t % 60)}:${p(f)}`;
  }
  ki = (ki + 1) % words.length;
}, reduced ? 900 : 430);

/* ---------- demo progress loop ---------- */
let pctv = 8;
setInterval(() => {
  pctv = pctv >= 100 ? 8 : Math.min(100, pctv + 7);
  const fill = $("#demoBarFill");
  if (fill) fill.style.width = pctv + "%";
}, reduced ? 700 : 420);

/* ---------- interactive demo: aspect / style / accent ---------- */
const SIZES = { "9:16": "1080×1920", "16:9": "1920×1080", "1:1": "1080×1080", "4:5": "1080×1350" };
const STYLE_LABEL = { bold: "Bold captions", neon: "Neon captions", clean: "Clean captions", minimal: "Minimal captions" };
$$("[data-aspect]").forEach((b) => b.addEventListener("click", () => {
  $$("[data-aspect]").forEach((x) => x.classList.toggle("active", x === b));
  const asp = b.dataset.aspect, mon = $("#monitor");
  mon.className = "monitor tilt" + (asp === "16:9" ? " wide" : asp === "1:1" ? " square" : asp === "4:5" ? " story" : "");
  $("#chipAspect").textContent = asp;
  $("#demoSize").textContent = SIZES[asp] || "";
  mon.animate([{ transform: "scale(.96)" }, { transform: "scale(1)" }], { duration: 350, easing: "cubic-bezier(.34,1.4,.64,1)" });
}));
$$("[data-style]").forEach((b) => b.addEventListener("click", () => {
  $$("[data-style]").forEach((x) => x.classList.toggle("active", x === b));
  const st = b.dataset.style;
  box.className = "karaoke" + (st === "neon" ? " neon" : st === "clean" ? " clean" : st === "minimal" ? " minimal" : "");
  $("#chipStyle").textContent = STYLE_LABEL[st] || "";
}));
$$("[data-accent]").forEach((b) => b.addEventListener("click", () => {
  $$("[data-accent]").forEach((x) => x.classList.toggle("active", x === b));
  document.documentElement.style.setProperty("--cap", b.dataset.accent);
}));

/* ---------- pointer tilt on the monitor ---------- */
const wrap = $("#monitorWrap"), mon = $("#monitor");
if (wrap && mon && !reduced && matchMedia("(pointer:fine)").matches) {
  const hero = $("#hero");
  hero.addEventListener("pointermove", (e) => {
    const r = hero.getBoundingClientRect();
    const rx = ((e.clientY - r.top) / r.height - 0.5) * -7;
    const ry = ((e.clientX - r.left) / r.width - 0.5) * 9;
    mon.style.transform = `rotateX(${rx.toFixed(2)}deg) rotateY(${ry.toFixed(2)}deg)`;
  });
  hero.addEventListener("pointerleave", () => { mon.style.transform = ""; });
}

/* ---------- hero parallax (grid + glows drift on scroll) ---------- */
const grid = $("#heroGrid");
addEventListener("scroll", () => {
  const y = scrollY;
  $("#topbar")?.classList.toggle("scrolled", y > 8);
  const max = document.documentElement.scrollHeight - innerHeight;
  const prog = $("#scrollProgress i");
  if (prog && max > 0) prog.style.width = (y / max * 100) + "%";
  if (grid && !reduced && y < innerHeight * 1.2) grid.style.transform = `translateY(${y * 0.14}px)`;
}, { passive: true });

/* ---------- magnetic buttons ---------- */
if (!reduced && matchMedia("(pointer:fine)").matches) {
  $$(".magnetic").forEach((el) => {
    el.addEventListener("pointermove", (e) => {
      const r = el.getBoundingClientRect();
      const x = (e.clientX - r.left - r.width / 2) * 0.18;
      const y = (e.clientY - r.top - r.height / 2) * 0.28;
      el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
    });
    el.addEventListener("pointerleave", () => { el.style.transform = ""; });
  });
}

/* ---------- feature card spotlight follows the cursor ---------- */
$$(".feat").forEach((card) => {
  card.addEventListener("pointermove", (e) => {
    const r = card.getBoundingClientRect();
    card.style.setProperty("--mx", ((e.clientX - r.left) / r.width * 100) + "%");
    card.style.setProperty("--my", ((e.clientY - r.top) / r.height * 100) + "%");
  });
});

/* ---------- marquee: duplicate content for a seamless loop ---------- */
const track = $("#marqueeTrack");
if (track) track.innerHTML += track.innerHTML;

$("#year").textContent = new Date().getFullYear();
