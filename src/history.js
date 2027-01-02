"use strict";
/* Undo/redo for the whole plan. Each step is a snapshot of the plan as JSON, kept in memory only
   (never saved: a snapshot holds your passwords). View settings (zoom, selection, theme) aren't part of it. */
const HIST = { undo: [], redo: [], last: null, max: 50 };

function histReset(){ HIST.undo = []; HIST.redo = []; HIST.last = JSON.stringify(spec); updHistButtons(); }
function commit(label){
  const s = JSON.stringify(spec);
  if (HIST.last === null){ HIST.last = s; return; }
  if (s === HIST.last) return;
  HIST.undo.push({ snap: HIST.last, label });
  if (HIST.undo.length > HIST.max) HIST.undo.shift();
  HIST.redo = [];
  HIST.last = s;
  updHistButtons();
}
function flushField(){
  const a = document.activeElement;
  if (a && a.dataset && (a.dataset.k || a.dataset.add !== undefined) && /^(INPUT|TEXTAREA)$/.test(a.tagName)) a.blur();
}
function restore(snap){
  spec = normalize(JSON.parse(snap));
  HIST.last = snap;
  if (typeof mapAfterRestore === "function") mapAfterRestore();
  renderAll();
  updHistButtons();
}
function undo(){
  flushField();
  const e = HIST.undo.pop(); if (!e) return;
  HIST.redo.push({ snap: HIST.last, label: e.label });
  restore(e.snap);
  toast("Undid: " + e.label);
}
function redo(){
  flushField();
  const e = HIST.redo.pop(); if (!e) return;
  HIST.undo.push({ snap: HIST.last, label: e.label });
  restore(e.snap);
  toast("Redid: " + e.label);
}
function updHistButtons(){
  const u = $("btnUndo"), r = $("btnRedo");
  if (!u) return;
  const nu = HIST.undo[HIST.undo.length - 1], nr = HIST.redo[HIST.redo.length - 1];
  u.disabled = !nu; r.disabled = !nr;
  u.title = nu ? "Undo: " + nu.label + " (Ctrl+Z)" : "Nothing to undo";
  r.title = nr ? "Redo: " + nr.label + " (Ctrl+Shift+Z)" : "Nothing to redo";
  u.setAttribute("aria-label", u.title); r.setAttribute("aria-label", r.title);
}
/* A readable name for a change made in a form field */
function labelFor(el){
  const k = el.dataset.k || "";
  let field = el.getAttribute("aria-label") || "";
  const lab = el.closest("label.f"); if (!field && lab){ const t = lab.querySelector(".lab"); field = t ? t.textContent.trim() : ""; }
  const lc = el.closest("label.c"); if (!field && lc) field = lc.textContent.trim();
  if (!field && el.dataset.reach !== undefined) field = "Can reach " + el.value;
  if (!field) field = "a setting";
  let m, who = "";
  if ((m = k.match(/^(aps|switches|leases)\.(\d+)/))) who = (spec[m[1]][+m[2]] || {}).name;
  else if ((m = k.match(/^others\.items\.(\d+)/))) who = (spec.others.items[+m[1]] || {}).name;
  else if ((m = k.match(/^vlans\.(\d+)/))) who = "VLAN " + (spec.vlans[+m[1]] || {}).id;
  else if (el.dataset.reach !== undefined) who = "VLAN " + (spec.vlans[+el.dataset.reach] || {}).id;
  else if ((m = k.match(/^ports\.(\d+)/))) who = "router " + (spec.ports[+m[1]] || {}).name;
  else if ((m = k.match(/^forwards\.(\d+)/))) who = "port forward " + (spec.forwards[+m[1]] || {}).name;
  else if ((m = k.match(/^map\.notes\.(\d+)/))) who = "note box";
  return (who ? who + ": " : "") + field.replace(/\s+/g, " ").slice(0, 60);
}
let toastTimer = null;
function toast(msg){
  const t = $("toast"); if (!t) return;
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 2800);
}
document.addEventListener("keydown", e => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
  const k = e.key.toLowerCase();
  if (k !== "z" && k !== "y") return;
  const t = e.target;
  if (t && (t.tagName === "TEXTAREA" || (t.tagName === "INPUT" && !/^(checkbox|radio|button|file)$/.test(t.type)))) return; // the field's own undo
  if (document.querySelector("dialog[open]")) return;
  e.preventDefault();
  if (k === "y" || e.shiftKey) redo(); else undo();
});
