/* ClipForge landing — live karaoke preview, demo progress, scroll reveals. */
"use strict";
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;

/* karaoke caption loop (mirrors the app preview) */
const DEMO = "THIS IS WHERE THE MAGIC HAPPENS";
const box = $("#karaoke");
const words = DEMO.split(" ").map((w) => {
  const el = document.createElement("span");
  el.className = "w"; el.textContent = w; box.appendChild(el); return el;
});
let ki = 0, t0 = performance.now();
setInterval(() => {
  words.forEach((w, k) => w.classList.toggle("on", k === ki));
  const ro = $("#tcReadout");
  if (ro) {
    const ms = performance.now() - t0, t = Math.floor(ms / 1000), f = Math.floor(ms % 1000 / 40);
    const p = (n) => String(n).padStart(2, "0");
    ro.textContent = `${p(Math.floor(t / 3600))}:${p(Math.floor(t % 3600 / 60))}:${p(t % 60)}:${p(f)}`;
  }
  ki = (ki + 1) % words.length;
}, reduced ? 900 : 430);

/* demo progress bar loops 8% -> 100% */
let pct = 8;
setInterval(() => {
  pct = pct >= 100 ? 8 : Math.min(100, pct + 7);
  const fill = $("#demoBarFill");
  if (fill) fill.style.width = pct + "%";
}, reduced ? 700 : 420);

/* scroll reveals */
const io = new IntersectionObserver((entries) => {
  entries.forEach((e) => { if (e.isIntersecting) { e.target.classList.add("in"); io.unobserve(e.target); } });
}, { threshold: 0.12 });
$$(".reveal").forEach((el) => io.observe(el));

/* scrolled header shadow */
addEventListener("scroll", () => {
  $("#topbar")?.classList.toggle("scrolled", scrollY > 8);
}, { passive: true });

$("#year").textContent = new Date().getFullYear();
