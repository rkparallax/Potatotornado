"use strict";
/* ---------- network map ----------
   Drawn from the plan. Box positions, bend points, planned lines and note boxes are saved in the plan (spec.map);
   zoom, pan and selection are view settings and are not. */
const NODE_W = 176, NODE_H = 68, GAP_X = 28, GAP_Y = 104, PAD = 40;
const VLAN_COLORS = {
  light: ["#1F6FEB", "#B05A00", "#2E8B57", "#8E44AD", "#C2185B", "#00838F", "#6D4C41", "#5E35B1"],
  dark:  ["#8CC2FF", "#FFB65C", "#7FD8A4", "#D7A6F5", "#FF8FB8", "#6FE3EC", "#D7B49E", "#B9A6FF"]
};
function vlanColor(id){
  const i = spec.vlans.findIndex(v => v.id === id);
  const pal = VLAN_COLORS[document.documentElement.dataset.theme === "dark" ? "dark" : "light"];
  return i < 0 ? "var(--muted)" : pal[i % pal.length];
}
const cut = (s, n) => String(s).length > n ? String(s).slice(0, n - 1) + "…" : String(s);

let addState = { type: "unmanaged", name: "", to: "router", port: "", vlan: null, otherType: "pc", custom: "", noteText: "", noteIcon: "switch", open: false };
let selection = new Set();          // node ids, "e:<child id>" for a cable, "p:<id>" for a planned line
let view = { s: 1, tx: 0, ty: 0, init: false };
let drawMode = "network";           // or "planned"
let wheelZoom = false;
try { wheelZoom = localStorage.getItem("pt-wheelzoom") === "1"; } catch (e) {}
let lastModel = null, drag = null;
const pointers = new Map();

/* ---------- ids and the plan objects behind them ---------- */
function kindOf(id){
  if (id === "modem" || id === "router" || id === "wifi") return id;
  return id.split(":")[0];                        // sw, ap, dev, oth, note, e, p
}
function objOf(id){
  const k = kindOf(id), n = id.slice(id.indexOf(":") + 1);
  const pick = (coll, arr, key) => { const i = arr.findIndex(x => x[key || "name"] === n); return i < 0 ? null : { coll, i, obj: arr[i], path: `${coll}.${i}` }; };
  if (k === "sw") return pick("switches", spec.switches);
  if (k === "ap") return pick("aps", spec.aps);
  if (k === "dev") return pick("leases", spec.leases);
  if (k === "oth") return pick("others.items", spec.others.items);
  if (k === "note") return pick("map.notes", spec.map.notes, "id");
  return null;
}
const nameOf = id => id === "router" ? spec.hostname : id === "modem" ? "modem" : id === "wifi" ? "Wi-Fi" : (objOf(id) || { obj: {} }).obj.name || "note box";
function exists(id){
  if (id.startsWith("e:")) return exists(id.slice(2));
  if (id.startsWith("p:")) return spec.map.planned.some(p => p.id === id.slice(2));
  if (id === "modem" || id === "router") return true;
  if (id === "wifi") return !!(lastModel && lastModel.byId.wifi);
  return !!objOf(id);
}
/* keep positions, bends, planned lines and the selection when something is renamed */
function renameNode(prefix, oldName, newName, newPrefix){
  const a = prefix + oldName, b = (newPrefix || prefix) + newName;
  if (a === b) return;
  const m = spec.map;
  if (m.pos[a]){ m.pos[b] = m.pos[a]; delete m.pos[a]; }
  if (m.bends[a]){ m.bends[b] = m.bends[a]; delete m.bends[a]; }
  for (const p of m.planned){ if (p.from === a) p.from = b; if (p.to === a) p.to = b; }
  for (const s of [...selection]){ if (s === a){ selection.delete(s); selection.add(b); } if (s === "e:" + a){ selection.delete(s); selection.add("e:" + b); } }
}
function forgetNode(id){
  const m = spec.map;
  delete m.pos[id]; delete m.bends[id];
  m.planned = m.planned.filter(p => p.from !== id && p.to !== id);
  selection.delete(id); selection.delete("e:" + id);
}
function mapAfterRestore(){ lastModel = null; selection = new Set([...selection].filter(id => id !== "wifi" && exists(id))); }
const randId = () => Math.random().toString(36).slice(2, 8);

/* ---------- model: everything needed to draw, as plain geometry (also used for exports) ---------- */
function parentIdOf(to){
  if (!to) return null;
  if (to === "router") return "router";
  if (to === WIFI || to === WIFI_ROAM) return "wifi";
  const ap = wifiApOf(to); if (ap) return "ap:" + ap;
  return "sw:" + to;
}
function mapModel(){
  const rI = deviceInfo(spec.router, "router");
  const nodes = [], byId = {};
  const add = n => { n.w = n.w || NODE_W; n.h = n.h || NODE_H; nodes.push(n); byId[n.id] = n; return n; };
  add({ id: "modem", kind: "modem", icon: "modem", title: "Modem", sub: "or ISP box in bridge mode", parent: null });
  add({ id: "router", kind: "router", icon: "router", title: spec.hostname, sub: rI.name.replace(/\s*\(.*\)$/, ""), tag: rI.tested ? "" : "Not yet tested", parent: "modem", link: { label: rI.wan ? "WAN " + rI.wan : "WAN", style: "wan" } });
  for (const s of spec.switches)
    add({ id: "sw:" + s.name, kind: isManaged(s) ? "switch" : "unmanaged", icon: isManaged(s) ? "switch" : "unmanaged", title: s.name, sub: isManaged(s) ? `managed · ${spec.prefix}.${spec.mgmtVlan}.${s.host}` : "unmanaged", tag: isManaged(s) ? "" : "No per-port networks", parent: parentIdOf(s.link && s.link.to), lk: s.link });
  for (const a of spec.aps){
    if (!a.enabled) continue;
    const d = deviceInfo(a, "ap");
    add({ id: "ap:" + a.name, kind: "ap", icon: "ap", title: a.name, sub: `${spec.prefix}.${apVlanId(spec, a)}.${a.host}${isMesh(a) ? " (mesh)" : ""}`, meta: d.name.replace(/\s*\(.*\)$/, ""), tag: d.tested ? "" : "Not yet tested", parent: isMesh(a) ? "router" : parentIdOf(a.link && a.link.to), lk: isMesh(a) ? null : a.link, mesh: isMesh(a) ? a.meshVlan : null });
  }
  for (const l of spec.leases)
    add({ id: "dev:" + l.name, kind: "device", icon: "device", title: l.name, sub: `${spec.prefix}.${l.vlan}.${l.host}`, meta: "reserved address", parent: parentIdOf(l.link && l.link.to), lk: l.link, vlan: l.vlan });
  if (spec.others.on) for (const o of spec.others.items){
    const tl = o.type === "other" ? (o.custom || "Other") : (OTHER_TYPES.find(t => t[0] === o.type) || [0, "Device"])[1];
    add({ id: "oth:" + o.name, kind: "other", icon: o.type === "other" ? "other" : o.type, title: o.name, sub: tl, meta: o.vlan ? `VLAN ${o.vlan}` : (o.note || ""), parent: parentIdOf(o.link && o.link.to), lk: o.link, vlan: o.vlan, visual: true });
  }
  const usesCloud = nodes.some(n => n.parent === "wifi");
  if (usesCloud) add({ id: "wifi", kind: "wifi", icon: "cloud", title: "Wi-Fi", sub: "any access point", parent: null });
  for (const nb of spec.map.notes){
    const lines = String(nb.text || "").split("\n");
    add({ id: "note:" + nb.id, kind: "note", icon: nb.icon || "", title: lines[0] || "Note", sub: lines[1] || "", meta: lines.slice(2).join(" "), parent: null, isNote: true });
  }
  // how each child is fed
  for (const n of nodes){
    if (n.kind === "modem" || n.kind === "router" || n.kind === "wifi" || n.isNote) continue;
    if (!n.parent || !byId[n.parent]){ n.parent = null; n.loose = true; continue; }
    if (n.mesh != null){ n.link = { label: `mesh · VLAN ${n.mesh}`, style: "mesh" }; continue; }
    const to = n.lk.to;
    if (isWifiLink(to)){ n.link = { label: to === WIFI_ROAM ? "roams" : to === WIFI ? "" : "Wi-Fi", style: "wifi" }; continue; }
    const feed = portCarries(spec, to, n.lk.port);
    const parentIsUnmanaged = byId[n.parent].kind === "unmanaged";
    const portTxt = parentIsUnmanaged ? "" : (n.lk.port ? (to === "router" ? n.lk.port : "port " + n.lk.port) : "");
    if (!feed || feed.mode === "any") n.link = { label: portTxt, style: "unknown" };
    else if (feed.mode === "unused") n.link = { label: `${portTxt} · unused`, style: "bad" };
    else if (feed.mode === "trunk") n.link = { label: `${portTxt}${portTxt ? " · " : ""}trunk`, style: "trunk" };
    else n.link = { label: `${portTxt}${portTxt ? " · " : ""}VLAN ${feed.vlan}`, style: "access", vlan: feed.vlan };
  }
  // automatic tree layout; the Wi-Fi cloud gets its own little tree to the right
  const kids = {};
  for (const n of nodes) if (n.parent && !n.loose) (kids[n.parent] = kids[n.parent] || []).push(n);
  const width = id => { const k = kids[id] || []; return k.length ? k.reduce((s, c) => s + width(c.id), 0) + GAP_X * (k.length - 1) : NODE_W; };
  const depthOf = {};
  const place = (n, left, depth) => {
    const w = width(n.id);
    n.ax = Math.round(left + (w - NODE_W) / 2); n.ay = PAD + depth * (NODE_H + GAP_Y); depthOf[n.id] = depth;
    let x = left;
    for (const c of (kids[n.id] || [])){ place(c, x, depth + 1); x += width(c.id) + GAP_X; }
  };
  place(byId.modem, PAD, 0);
  let right = PAD + width("modem");
  if (byId.wifi){
    const apDepth = Math.max(1, ...nodes.filter(n => n.kind === "ap" && depthOf[n.id] != null).map(n => depthOf[n.id]));
    place(byId.wifi, right + GAP_X * 2, apDepth + 1);
    right += GAP_X * 2 + width("wifi");
  }
  const placed = nodes.filter(n => n.ax != null);
  let bottom = Math.max(...placed.map(n => n.ay + NODE_H));
  const loose = nodes.filter(n => n.ax == null && !n.isNote);
  const notes = nodes.filter(n => n.isNote);
  const perRow = Math.max(4, Math.floor((right - PAD) / (NODE_W + GAP_X)));
  const row = (list, labelY) => { list.forEach((n, k) => { n.ax = PAD + (k % perRow) * (NODE_W + GAP_X); n.ay = labelY + 20 + Math.floor(k / perRow) * (NODE_H + 28); }); return labelY + 20 + Math.ceil(list.length / perRow) * (NODE_H + 28); };
  let looseLabelY = null, notesLabelY = null;
  const looseShown = loose.filter(n => !spec.map.pos[n.id]);
  const notesShown = notes.filter(n => !spec.map.pos[n.id]);
  if (looseShown.length){ looseLabelY = bottom + 56; bottom = row(looseShown, looseLabelY); }
  if (notesShown.length){ notesLabelY = bottom + 40; bottom = row(notesShown, notesLabelY); }
  loose.filter(n => n.ax == null).forEach(n => { n.ax = PAD; n.ay = bottom + 40; });
  notes.filter(n => n.ax == null).forEach(n => { n.ax = PAD; n.ay = bottom + 40; });
  for (const n of nodes){ const p = spec.map.pos[n.id]; n.x = p ? p.x : n.ax; n.y = p ? p.y : n.ay; }

  // cables: own start point along the parent's bottom edge and own lane, unless the user bent them
  const edges = [];
  for (const p of nodes){
    const ch = nodes.filter(n => n.parent === p.id && !n.loose).sort((a, b) => a.x - b.x);
    if (!ch.length) continue;
    const y1 = p.y + p.h;
    const items = ch.map((n, i) => ({ n, sx: Math.round(p.x + p.w * (i + 1) / (ch.length + 1)), cx: n.x + n.w / 2, y2: n.y }));
    const left = items.filter(it => it.cx < it.sx - 1).sort((a, b) => a.cx - b.cx);
    const rightS = items.filter(it => it.cx > it.sx + 1).sort((a, b) => b.cx - a.cx);
    const lanes = Math.max(left.length, rightS.length, 1);
    left.forEach((it, j) => { it.lane = j; }); rightS.forEach((it, j) => { it.lane = j; });
    for (const it of items){
      const n = it.n, bends = spec.map.bends[n.id];
      let pts;
      if (bends && bends.length) pts = [[it.sx, y1], ...bends.map(b => [b[0], b[1]]), [it.cx, it.y2]];
      else if (it.lane == null) pts = [[it.sx, y1], [it.sx, it.y2]];
      else { const ly = Math.round(y1 + Math.max(12, (it.y2 - y1) * (it.lane + 1) / (lanes + 1) * 0.8)); pts = [[it.sx, y1], [it.sx, ly], [it.cx, ly], [it.cx, it.y2]]; }
      if (!(bends && bends.length) && it.lane == null) it.cx = it.sx;
      const end = pts[pts.length - 1];
      const note = n.lk && n.lk.note ? n.lk.note : "";
      edges.push({ id: "e:" + n.id, from: p, to: n, pts, style: n.link.style, vlan: n.link.vlan, label: [n.link.label, note].filter(Boolean).join(" · "), lx: end[0] + 8, ly: end[1] - 8, custom: !!(bends && bends.length) });
    }
  }
  // the cloud is reached through every AP (and the router's own radio when there are no APs)
  const cloudLinks = [];
  if (byId.wifi){
    const c = byId.wifi, src = nodes.filter(n => n.kind === "ap");
    if (!src.length && spec.routerRadio.on) src.push(byId.router);
    for (const s of src) cloudLinks.push([[s.x + s.w / 2, s.y + s.h], [c.x + c.w / 2, c.y]]);
  }
  // planned lines
  const planned = [];
  for (const pl of spec.map.planned){
    const a = byId[pl.from], b = byId[pl.to]; if (!a || !b) continue;
    const bends = (pl.bends || []).map(q => [q[0], q[1]]);
    const ca = [a.x + a.w / 2, a.y + a.h / 2], cb = [b.x + b.w / 2, b.y + b.h / 2];
    const pts = [clipToBox(a, bends[0] || cb), ...bends, clipToBox(b, bends[bends.length - 1] || ca)];
    const k = Math.floor((pts.length - 1) / 2), mid = [(pts[k][0] + pts[k + 1][0]) / 2, (pts[k][1] + pts[k + 1][1]) / 2];
    planned.push({ id: "p:" + pl.id, pl, pts, label: pl.label || "", lx: mid[0] + 6, ly: mid[1] - 6 });
  }
  const xs = nodes.map(n => n.x), ys = nodes.map(n => n.y);
  const minX = Math.min(...xs) - PAD, minY = Math.min(...ys) - PAD;
  const maxX = Math.max(...nodes.map(n => n.x + n.w)) + PAD, maxY = Math.max(...nodes.map(n => n.y + n.h)) + PAD;
  return { nodes, byId, edges, cloudLinks, planned, looseLabelY, notesLabelY, minX, minY, maxX, maxY };
}
function clipToBox(n, toward){
  const cx = n.x + n.w / 2, cy = n.y + n.h / 2, dx = toward[0] - cx, dy = toward[1] - cy;
  if (!dx && !dy) return [cx, cy];
  const s = Math.min(dx ? (n.w / 2) / Math.abs(dx) : Infinity, dy ? (n.h / 2) / Math.abs(dy) : Infinity);
  return [Math.round(cx + dx * s), Math.round(cy + dy * s)];
}

function edgeStyle(style, vlan){
  switch (style){
    case "trunk": case "wan": return { stroke: "var(--ink)", width: 3, dash: "" };
    case "access": return { stroke: vlanColor(vlan), width: 3, dash: "" };
    case "mesh": return { stroke: "var(--muted)", width: 2.5, dash: "6 6" };
    case "wifi": return { stroke: "var(--muted)", width: 2, dash: "1 5" };
    case "bad": return { stroke: "var(--red)", width: 2.5, dash: "2 5" };
    case "planned": return { stroke: "var(--focus)", width: 2, dash: "10 6" };
    default: return { stroke: "var(--muted)", width: 2, dash: "2 5" };
  }
}
const ptsAttr = pts => pts.map(p => p.join(",")).join(" ");

/* the drawing itself; withUi adds hit areas, selection and handles (left out of exports) */
function mapLayers(m, withUi){
  const t = s => esc(s);
  let out = "";
  for (const c of m.cloudLinks) out += `<polyline points="${ptsAttr(c)}" fill="none" stroke="var(--muted)" stroke-width="1.5" stroke-dasharray="1 5" stroke-linecap="round" opacity=".7" pointer-events="none"/>`;
  for (const e of m.edges){
    const s = edgeStyle(e.style, e.vlan);
    if (withUi && selection.has(e.id)) out += `<polyline points="${ptsAttr(e.pts)}" fill="none" stroke="var(--focus)" stroke-width="${s.width + 6}" stroke-opacity=".35" stroke-linejoin="round" pointer-events="none"/>`;
    out += `<polyline points="${ptsAttr(e.pts)}" fill="none" stroke="${s.stroke}" stroke-width="${s.width}" ${s.dash ? `stroke-dasharray="${s.dash}"` : ""} stroke-linejoin="round" stroke-linecap="round" pointer-events="none"/>`;
    if (withUi) out += `<polyline class="ehit" data-sel="${t(e.id)}" points="${ptsAttr(e.pts)}" fill="none" stroke="transparent" stroke-width="14"><title>${t(nameOf(e.to.id))} ← ${t(nameOf(e.from.id))}${e.label ? ": " + t(e.label) : ""}</title></polyline>`;
  }
  for (const p of m.planned){
    const s = edgeStyle("planned");
    if (withUi && selection.has(p.id)) out += `<polyline points="${ptsAttr(p.pts)}" fill="none" stroke="var(--focus)" stroke-width="8" stroke-opacity=".3" pointer-events="none"/>`;
    out += `<polyline points="${ptsAttr(p.pts)}" fill="none" stroke="${s.stroke}" stroke-width="${s.width}" stroke-dasharray="${s.dash}" stroke-linejoin="round" stroke-linecap="round" pointer-events="none"/>`;
    if (withUi) out += `<polyline class="ehit" data-sel="${t(p.id)}" points="${ptsAttr(p.pts)}" fill="none" stroke="transparent" stroke-width="14"><title>Planned line${p.label ? ": " + t(p.label) : ""}</title></polyline>`;
  }
  const lab = (x, y, s, fill) => `<text x="${x}" y="${y}" font-size="12" font-weight="600" fill="${fill || "var(--ink)"}" stroke="var(--paper)" stroke-width="4" paint-order="stroke" pointer-events="none">${t(s)}</text>`;
  for (const e of m.edges) if (e.label) out += lab(e.lx, e.ly, cut(e.label, 40));
  if (m.looseLabelY != null) out += `<text x="${PAD}" y="${m.looseLabelY}" font-size="13" font-weight="700" fill="var(--muted)" pointer-events="none">Not connected yet: drag the round handle to connect, or set "Plugged into"</text>`;
  if (m.notesLabelY != null) out += `<text x="${PAD}" y="${m.notesLabelY}" font-size="13" font-weight="700" fill="var(--muted)" pointer-events="none">Note boxes</text>`;
  for (const n of m.nodes){
    const dashed = n.kind === "unmanaged" || n.loose || n.visual || n.isNote;
    const sw = n.kind === "router" ? 3 : 1.5;
    const isSel = withUi && selection.has(n.id);
    const label = `${n.title}${n.sub ? ": " + n.sub : ""}${n.tag ? ", " + n.tag : ""}${n.loose ? ", not connected" : ""}`;
    const three = n.tag || n.meta;
    const fill = n.isNote ? "color-mix(in srgb, var(--warn) 55%, var(--panel))" : n.kind === "wifi" ? "var(--soft)" : "var(--panel)";
    out += `<g class="node${isSel ? " sel" : ""}" data-node="${t(n.id)}" transform="translate(${n.x},${n.y})"${withUi ? ` tabindex="0" role="button" aria-pressed="${isSel}" aria-label="${t(label)}"` : ""} style="color:var(--ink)">
      <rect class="box" width="${n.w}" height="${n.h}" rx="${n.kind === "wifi" ? 22 : 2}" fill="${fill}" stroke="${n.loose ? "var(--muted)" : "var(--ink)"}" stroke-width="${sw}" ${dashed ? 'stroke-dasharray="6 4"' : ""}/>
      ${n.vlan != null && (n.kind === "device" || n.kind === "other") ? `<rect x="0" y="0" width="6" height="${n.h}" fill="${vlanColor(n.vlan)}"/>` : ""}
      ${n.icon ? iconSvg(n.icon, 18, 10, 8) : ""}
      <text x="${n.w / 2 + 8}" y="${three ? 22 : 28}" text-anchor="middle" font-size="14" font-weight="700" fill="var(--ink)">${t(cut(n.title, 20))}</text>
      <text x="${n.w / 2}" y="${three ? 40 : 48}" text-anchor="middle" font-size="12" fill="var(--muted)">${t(cut(n.sub, 26))}</text>
      ${n.tag ? `<text x="${n.w / 2}" y="58" text-anchor="middle" font-size="11" font-weight="700" fill="var(--warnInk)">${t(n.tag)}</text>` : n.meta ? `<text x="${n.w / 2}" y="58" text-anchor="middle" font-size="11" fill="var(--muted)">${t(cut(n.meta, 28))}</text>` : ""}
      ${isSel ? `<rect x="-5" y="-5" width="${n.w + 10}" height="${n.h + 10}" rx="4" fill="none" stroke="var(--focus)" stroke-width="2.5" pointer-events="none"/>` : ""}
    </g>`;
    if (isSel && n.kind !== "modem") out += `<g class="chandle" data-handle="${t(n.id)}"><title>Drag to another box to connect</title><circle cx="${n.x + n.w + 14}" cy="${n.y + n.h / 2}" r="12" fill="transparent"/><circle cx="${n.x + n.w + 14}" cy="${n.y + n.h / 2}" r="7" fill="var(--focus)" stroke="var(--paper)" stroke-width="2"/></g>`;
  }
  for (const p of m.planned) if (p.label) out += lab(p.lx, p.ly, cut(p.label, 40), "var(--focus)");   // on top: planned lines cross anything
  if (withUi){
    // bend handles on the one selected line
    const one = selection.size === 1 ? [...selection][0] : "";
    const line = one.startsWith("e:") ? m.edges.find(e => e.id === one) : one.startsWith("p:") ? m.planned.find(p => p.id === one) : null;
    if (line){
      const pts = line.pts;
      for (let k = 0; k < pts.length - 1; k++){
        const mx = (pts[k][0] + pts[k + 1][0]) / 2, my = (pts[k][1] + pts[k + 1][1]) / 2;
        out += `<rect class="mhandle" data-ref="${t(line.id)}" data-idx="${k}" x="${mx - 6}" y="${my - 6}" width="12" height="12" fill="var(--paper)" stroke="var(--focus)" stroke-width="2"><title>Drag to add a bend</title></rect>`;
      }
      for (let k = 1; k < pts.length - 1; k++){
        if (line.id.startsWith("e:") && !line.custom) continue;
        out += `<circle class="vhandle" data-ref="${t(line.id)}" data-idx="${k - 1}" cx="${pts[k][0]}" cy="${pts[k][1]}" r="7" fill="var(--focus)" stroke="var(--paper)" stroke-width="2"><title>Drag to move; double-click to remove</title></circle>`;
      }
    }
    out += `<line id="tempLine" x1="0" y1="0" x2="0" y2="0" stroke="var(--focus)" stroke-width="2.5" stroke-dasharray="6 4" visibility="hidden" pointer-events="none"/>`;
  }
  return out;
}

function drawMap(){
  const host = $("mapView");
  if (!host) return;
  lastModel = mapModel();
  for (const id of [...selection]) if (!exists(id)) selection.delete(id);
  const keep = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.node : null;
  host.innerHTML = `<svg id="mapSvg" width="100%" height="100%" font-family="Segoe UI, system-ui, sans-serif" role="group" aria-label="Network map. Drag empty space to pan; Ctrl and scroll to zoom.">
    <defs><pattern id="pgrid" width="24" height="24" patternUnits="userSpaceOnUse"><path d="M24 0H0V24" fill="none" stroke="var(--grid)" stroke-width="1"/></pattern></defs>
    <g id="mapVp" transform="translate(${view.tx},${view.ty}) scale(${view.s})"><rect class="bg" x="-20000" y="-20000" width="40000" height="40000" fill="url(#pgrid)"/>${mapLayers(lastModel, true)}</g></svg>`;
  if (keep){ const g = host.querySelector(`[data-node="${CSS.escape(keep)}"]`); if (g) g.focus({ preventScroll: true }); }
  if (!view.init && host.clientWidth){ view.init = true; fitView(1); }
  const z = $("zoomPct"); if (z) z.textContent = Math.round(view.s * 100) + "%";
  const cb = $("btnConnect"); if (cb) cb.disabled = [...selection].filter(id => !id.includes(":") || /^(sw|ap|dev|oth|note):/.test(id)).length !== 2;
  const lg = $("mapLegend");
  if (lg) lg.innerHTML = `<span><i style="border-color:var(--ink)"></i>Trunk: all networks</span>` +
    spec.vlans.map(v => `<span><i style="border-color:${vlanColor(v.id)}"></i>VLAN ${v.id} · ${esc(v.name)}</span>`).join("") +
    `<span><i class="dot" style="border-color:var(--muted)"></i>Wi-Fi</span><span><i class="dash" style="border-color:var(--muted)"></i>Mesh, or not known yet</span><span><i class="dash" style="border-color:var(--red)"></i>Unused port</span><span><i class="dash" style="border-color:var(--focus)"></i>Planned</span>`;
}
function applyView(){
  const vp = $("mapVp"); if (vp) vp.setAttribute("transform", `translate(${view.tx},${view.ty}) scale(${view.s})`);
  const z = $("zoomPct"); if (z) z.textContent = Math.round(view.s * 100) + "%";
}
function fitView(maxS){
  const host = $("mapView"), m = lastModel; if (!host || !m) return;
  const w = host.clientWidth, h = host.clientHeight, bw = m.maxX - m.minX, bh = m.maxY - m.minY;
  view.s = Math.max(0.25, Math.min(maxS || 1.5, w / bw, h / bh));
  view.tx = Math.round((w - bw * view.s) / 2 - m.minX * view.s);
  view.ty = Math.round(Math.max(0, (h - bh * view.s) / 2) - m.minY * view.s);
  applyView();
}
function zoomAt(cx, cy, f){
  const svg = $("mapSvg"); if (!svg) return;
  const r = svg.getBoundingClientRect(), px = cx - r.left, py = cy - r.top;
  const s2 = Math.max(0.25, Math.min(3, view.s * f));
  const mx = (px - view.tx) / view.s, my = (py - view.ty) / view.s;
  view.s = s2; view.tx = px - mx * s2; view.ty = py - my * s2;
  applyView();
}
function zoomCenter(f){ const svg = $("mapSvg"); if (!svg) return; const r = svg.getBoundingClientRect(); zoomAt(r.left + r.width / 2, r.top + r.height / 2, f); }
function toMap(cx, cy){ const r = $("mapSvg").getBoundingClientRect(); return [(cx - r.left - view.tx) / view.s, (cy - r.top - view.ty) / view.s]; }
const snap = v => Math.round(v / 8) * 8;

/* ---------- connecting ---------- */
const canParent = k => k === "router" || k === "sw";
const canChild = k => k === "sw" || k === "ap" || k === "dev" || k === "oth";
function toRouter(swName){ let cur = spec.switches.find(s => s.name === swName), n = 0; while (cur && n++ < 64){ if (cur.link.to === "router") return true; cur = spec.switches.find(s => s.name === cur.link.to); } return false; }
function linkOfId(id){ const o = objOf(id); return o && o.obj.link ? o.obj.link : null; }
function applyPortForChild(to, port, childId){
  if (!port) return;
  const sw = spec.switches.find(s => s.name === to);
  const p = to === "router" ? spec.ports.find(x => x.name === port) : sw && isManaged(sw) ? sw.ports.find(x => x.name === port) : null;
  if (!p) return;
  if (whoIsOn(to, port).filter(n => n !== nameOf(childId)).length) return;
  const k = kindOf(childId), o = objOf(childId);
  if (k === "ap" || (k === "sw" && isManaged(o.obj))){ p.mode = "trunk"; p.vlan = spec.mgmtVlan; }
  else if (k === "sw"){ if (p.mode !== "access"){ p.mode = "access"; p.vlan = lanVlanId(); } }
  else if (k === "dev"){ p.mode = "access"; p.vlan = o.obj.vlan; }
  else if (k === "oth" && o.obj.vlan){ p.mode = "access"; p.vlan = o.obj.vlan; }
}
function addPlanned(a, b){
  const ex = spec.map.planned.find(p => (p.from === a && p.to === b) || (p.from === b && p.to === a));
  if (ex){ selection = new Set(["p:" + ex.id]); renderSidePanel(); drawMap(); toast("There's already a planned line between those two."); return; }
  const id = randId();
  spec.map.planned.push({ id, from: a, to: b, bends: [], label: "" });
  selection = new Set(["p:" + id]);
  commit(`planned line ${nameOf(a)} – ${nameOf(b)}`);
  renderSidePanel(); drawMap();
}
function doConnect(a, b, mode){
  if (a === b) return;
  const A = kindOf(a), B = kindOf(b);
  const plannedOnly = [A, B].some(k => k === "note" || k === "modem");
  if (mode === "planned" || plannedOnly){
    if (mode !== "planned") toast("Note boxes and the modem take planned lines only, so that's drawn as a planned line.");
    addPlanned(a, b); return;
  }
  let parent = null, child = null, to = null;
  const isEnd = k => k === "dev" || k === "oth";
  if ((A === "wifi" && isEnd(B)) || (B === "wifi" && isEnd(A))){ child = A === "wifi" ? b : a; parent = "wifi"; to = WIFI_ROAM; }
  else if ((A === "ap" && isEnd(B)) || (B === "ap" && isEnd(A))){ child = A === "ap" ? b : a; parent = A === "ap" ? a : b; to = WIFI_AP + nameOf(parent); }
  else if (canParent(A) && canParent(B)){
    if (A === "router"){ parent = a; child = b; } else if (B === "router"){ parent = b; child = a; }
    else { const ra = toRouter(nameOf(a)), rb = toRouter(nameOf(b)); if (rb && !ra){ parent = b; child = a; } else { parent = a; child = b; } }
  }
  else if (canParent(A) && canChild(B)){ parent = a; child = b; }
  else if (canParent(B) && canChild(A)){ parent = b; child = a; }
  if (!parent){ toast("Connect devices to the router, a switch, or an access point (for Wi-Fi). Use a planned line for anything else."); return; }
  if (!to) to = parent === "router" ? "router" : nameOf(parent);
  // a switch can't plug into something downstream of itself
  if (kindOf(child) === "sw" && kindOf(parent) === "sw"){
    let cur = spec.switches.find(s => s.name === nameOf(parent)), n = 0;
    while (cur && n++ < 64){ if (cur.name === nameOf(child)){ toast(`That would make a loop: ${nameOf(parent)} already connects through ${nameOf(child)}.`); return; } cur = spec.switches.find(s => s.name === cur.link.to); }
  }
  const co = objOf(child), link = co.obj.link;
  if (kindOf(child) === "ap" && isMesh(co.obj)){ co.obj.uplink = "wired"; toast(`${co.obj.name} switched from Mesh to Wired.`); }
  else if (link && link.to && link.to !== to){
    const where = isWifiLink(link.to) ? wifiLabel(link.to) : link.to + (link.port ? " " + link.port : "");
    if (!confirm(`${co.obj.name} is already connected to ${where}. Move it to ${nameOf(parent)}?`)) return;
  }
  let port = "";
  if (!isWifiLink(to)){
    const pc = portChoices(to);
    const free = pc.find(([n]) => !whoIsOn(to, n).filter(w => w !== co.obj.name).length);
    port = pc.length ? (free || pc[0])[0] : "";
    if (pc.length && !free) toast(`No free port on ${nameOf(parent)}. Pick one in the connection box.`);
  }
  co.obj.link = { to, port, note: (link && link.to === to && link.note) || "" };
  applyPortForChild(to, port, child);
  delete spec.map.bends[child];
  selection = new Set(["e:" + child]);
  commit(`connected ${co.obj.name} to ${nameOf(parent)}`);
  renderAll();
}
function disconnect(childId){
  const o = objOf(childId); if (!o || !o.obj.link) return;
  o.obj.link = { to: "", port: "" };
  delete spec.map.bends[childId];
  selection = new Set([childId]);
}
function deleteSelection(){
  const ids = [...selection]; if (!ids.length) return;
  const fixed = ids.filter(id => id === "router" || id === "modem" || id === "wifi");
  const nodes = ids.filter(id => !fixed.includes(id) && !id.startsWith("e:") && !id.startsWith("p:"));
  const real = nodes.filter(id => kindOf(id) !== "note");
  if (real.length && !confirm(`Delete ${real.map(nameOf).join(", ")} from the plan?`)) return;
  let did = [];
  for (const id of ids){
    if (id.startsWith("p:")){ spec.map.planned = spec.map.planned.filter(p => "p:" + p.id !== id); did.push("a planned line"); continue; }
    if (id.startsWith("e:")){ disconnect(id.slice(2)); did.push("cable to " + nameOf(id.slice(2))); continue; }
    if (fixed.includes(id)) continue;
    const o = objOf(id); if (!o) continue;
    const name = o.obj.name || "note box";
    if (o.coll === "leases") dropForwards(o.obj);
    const arr = getPath(spec, o.coll); arr.splice(arr.indexOf(o.obj), 1);
    if (o.coll === "switches" || o.coll === "aps") renameEverywhere(name, "");
    forgetNode(id); did.push(name);
  }
  if (fixed.length && !did.length){ toast("The modem, the router and the Wi-Fi cloud can't be deleted."); return; }
  selection = new Set();
  if (did.length) commit("deleted " + did.join(", "));
  renderAll();
}

/* ---------- side panel: add, or edit what's selected ---------- */
const PF = (label, html, info) => F(label, html, info);
function openCard(secId){ const s = $(secId); if (s){ s.scrollIntoView({ behavior: "smooth", block: "start" }); } }
function nodeEditor(id){
  const k = kindOf(id), o = objOf(id);
  const apOpts = PRESETS.filter(p => p.role === "ap").map(p => [p.id, p.name]).concat([["read", "Read from device"], ["custom", "Custom"]]);
  const routerOpts = PRESETS.filter(p => p.role === "router").map(p => [p.id, p.name]).concat([["read", "Read from device"], ["custom", "Custom"]]);
  const del = `<button type="button" class="small del" data-act="mapDelete">Delete</button>`;
  const edgeBtn = o && o.obj.link && o.obj.link.to ? `<button type="button" class="small" data-act="mapSelect" data-id="e:${esc(id)}">Edit its connection</button>` : "";
  const hint = isWide() ? "" : `<p class="note">Drag the round handle on the right of the box to another box to connect it.</p>`;
  if (k === "modem") return `<h3>${iconHtml("modem")} Modem</h3><p class="note">Your internet connection. The planner doesn't configure it; if it's a modem and router in one, turn on its bridge mode on cutover day.</p>`;
  if (k === "wifi") return `<h3>${iconHtml("cloud")} Wi-Fi</h3><p class="note">Devices set to "Wi-Fi" or "Wi-Fi (roams between APs)" hang off this cloud, which every access point serves. To show which AP a device usually uses, connect it to that AP instead.</p>`;
  if (k === "router") return `<h3>${iconHtml("router")} Router</h3>${PF("Hostname", inp("hostname", "text", 'data-rerender="1"'), "hostname")}${PF("Model", sel("router.model", routerOpts, "text", 'data-rerender="1"'), "routerModel")}${hint}<div class="pbtns"><button type="button" class="small" data-act="mapOpen" data-sec="secHardware">Full settings</button></div>`;
  if (!o) return "";
  const p = o.path;
  if (k === "sw"){
    const sw = o.obj;
    return `<h3>${iconHtml(isManaged(sw) ? "switch" : "unmanaged")} ${esc(sw.name)}</h3>
      ${PF("Name", inp(p + ".name", "text", 'data-rerender="1"'), "apName")}
      ${PF("Type", sel(p + ".type", Object.entries(SWITCH_TYPES), "text", 'data-rerender="1"'), "swType")}
      ${isManaged(sw) ? PF("Address (host)", inp(p + ".host", "int", 'min="2" max="254" data-rerender="1"'), "swHost") : ""}
      ${PF("Plugged into", linkFields(p + ".link", sw.name), "link")}
      ${isManaged(sw) ? PF("Uplink port", sel(p + ".uplinkPort", sw.ports.map(x => [x.name, x.name]), "text", 'data-rerender="1"'), "swUplink") : ""}
      ${hint}<div class="pbtns">${edgeBtn}<button type="button" class="small" data-act="mapOpen" data-sec="secHardware">Full settings</button>${del}</div>`;
  }
  if (k === "ap"){
    const a = o.obj;
    return `<h3>${iconHtml("ap")} ${esc(a.name)}</h3>
      ${PF("Name", inp(p + ".name", "text", 'data-rerender="1"'), "apName")}
      ${PF("Model", sel(p + ".model", apOpts, "text", 'data-rerender="1"'), "apModel")}
      ${PF("Host number", inp(p + ".host", "int", 'min="2" max="254" data-rerender="1"'), "apHost")}
      ${PF("Uplink", sel(p + ".uplink", [["wired", "Wired"], ["mesh", "Mesh (no cable yet)"]], "text", 'data-rerender="1"'), "apUplink")}
      ${isMesh(a) ? PF("Mesh carries", sel(p + ".meshVlan", vlanOpts(), "int", 'data-rerender="1"'), "apMeshVlan") : PF("Plugged into", linkFields(p + ".link", a.name), "link")}
      ${hint}<div class="pbtns">${isMesh(a) ? "" : edgeBtn}<button type="button" class="small" data-act="mapOpen" data-sec="secHardware">Full settings</button>${del}</div>`;
  }
  if (k === "dev"){
    const l = o.obj;
    return `<h3>${iconHtml("device")} ${esc(l.name)}</h3>
      ${PF("Name", inp(p + ".name", "text", 'data-rerender="1"'), "leaseName")}
      ${PF("MAC address", inp(p + ".mac", "text", 'class="mono" placeholder="aa:bb:cc:dd:ee:ff"'), "leaseMac")}
      ${PF("VLAN", sel(p + ".vlan", vlanOpts(), "int", 'data-rerender="1"'), "leaseVlan")}
      ${PF("Host number", inp(p + ".host", "int", 'min="2" max="254" data-rerender="1"'), "leaseHost")}
      ${PF("Plugged into", linkFields(p + ".link", "", true), "link")}
      <div class="pbtns">${edgeBtn}<button type="button" class="small" data-act="mapOpen" data-sec="secLeases">Full list</button>${del}</div>`;
  }
  if (k === "oth"){
    const d = o.obj;
    return `<h3>${iconHtml(d.type === "other" ? "other" : d.type)} ${esc(d.name)} <span class="muted" style="font:13px var(--body)">visual only</span></h3>
      ${PF("Name", inp(p + ".name", "text", 'data-rerender="1"'))}
      ${PF("Type", sel(p + ".type", OTHER_TYPES, "text", 'data-rerender="1"'), "otherType")}
      ${d.type === "other" ? PF("Your type name", inp(p + ".custom", "text", 'data-rerender="1"')) : ""}
      ${PF("Network", sel(p + ".vlan", [["", "Not set"]].concat(vlanOpts()), "intOrNull", 'data-rerender="1"'))}
      ${PF("Plugged into", linkFields(p + ".link", "", true), "link")}
      ${PF("Note", inp(p + ".note", "text", 'data-rerender="1"'))}
      <div class="pbtns">${edgeBtn}<button type="button" class="small" data-act="reserveOther" data-i="${o.i}">Reserve an address</button>${del}</div>`;
  }
  if (k === "note"){
    const nb = o.obj;
    return `<h3>${iconHtml(nb.icon || "note")} Note box</h3>
      <label class="f"><span class="lab">Text ${ib("noteBox")}</span><textarea data-k="${p}.text" data-t="text" rows="3" style="min-height:70px;font-family:var(--body)">${esc(nb.text)}</textarea></label>
      <div><span class="muted" style="font-size:12px;font-weight:600">Icon</span><div class="iconpick" role="radiogroup" aria-label="Icon">${NOTE_ICONS.map(([v, l]) => `<button type="button" role="radio" aria-checked="${(nb.icon || "") === v}" data-act="mapNoteIcon" data-icon="${v}" title="${l}" aria-label="${l}">${v ? iconHtml(v, 20) : "—"}</button>`).join("")}</div></div>
      <div class="checks" style="margin:4px 0">${chk(p + ".inList", "Show in the Other devices list", "", 'data-rerender="1"')}</div>
      <p class="note">Note boxes take planned lines: drag the round handle to another box.</p>
      <div class="pbtns">${del}</div>`;
  }
  return "";
}
function edgeEditor(id){
  const childId = id.slice(2), o = objOf(childId); if (!o) return "";
  const c = o.obj, link = c.link || {};
  const k = kindOf(childId);
  const lp = o.path + ".link";
  let body = "";
  if (k === "ap" && isMesh(c)){
    body = `<p class="note">${esc(c.name)} reaches the router over a wireless mesh link, carrying VLAN ${esc(c.meshVlan)}.</p>${PF("Uplink", sel(o.path + ".uplink", [["wired", "Wired"], ["mesh", "Mesh (no cable yet)"]], "text", 'data-rerender="1"'), "apUplink")}`;
  } else {
    body += PF("Plugged into", linkFields(lp, k === "sw" ? c.name : "", k === "dev" || k === "oth"), "link");
    if (!isWifiLink(link.to) && link.to){
      const sw = spec.switches.find(s => s.name === link.to);
      let portPath = null;
      if (link.to === "router"){ const i = spec.ports.findIndex(p => p.name === link.port); if (i >= 0) portPath = `ports.${i}`; }
      else if (sw && isManaged(sw)){ const si = spec.switches.indexOf(sw), pi = sw.ports.findIndex(p => p.name === link.port); if (pi >= 0) portPath = `switches.${si}.ports.${pi}`; }
      if (portPath) body += `<div class="grid" style="grid-template-columns:1fr 1fr">${PF("Port mode", sel(portPath + ".mode", [["access", "Access"], ["trunk", "Trunk"], ["unused", "Unused"]], "text", 'data-rerender="1"'), "portMode")}${PF("VLAN (untagged)", sel(portPath + ".vlan", vlanOpts(), "int", 'data-rerender="1"'), "portVlan")}</div>`;
      else if (sw) { const f = portCarries(spec, link.to, link.port); body += `<p class="note">${esc(sw.name)} is unmanaged: ${f && f.vlan ? `this lands on VLAN ${f.vlan}` : "its network isn't known until it's connected"}.</p>`; }
      if (k === "sw" && isManaged(c)) body += PF(`Port on ${esc(c.name)}`, sel(o.path + ".uplinkPort", c.ports.map(x => [x.name, x.name]), "text", 'data-rerender="1"'), "swUplink");
    }
    body += PF("Cable note (shown on the map)", inp(lp + ".note", "text", 'placeholder="e.g. Cat6, wall jack 3" data-rerender="1"'), "cableNote");
  }
  const parentName = link.to ? (isWifiLink(link.to) ? wifiLabel(link.to) : link.to) : "nothing";
  return `<h3>Connection</h3><p class="note" style="margin-top:-4px"><b>${esc(c.name)}</b> ← ${esc(parentName)}</p>${body}
    <p class="note">Drag a square on the line to add a bend. Double-click a bend to remove it.</p>
    <div class="pbtns"><button type="button" class="small" data-act="mapStraighten">Straighten</button>${k === "ap" && isMesh(c) ? "" : `<button type="button" class="small del" data-act="mapDisconnect">Disconnect</button>`}</div>`;
}
function plannedEditor(id){
  const i = spec.map.planned.findIndex(p => "p:" + p.id === id); if (i < 0) return "";
  const pl = spec.map.planned[i];
  return `<h3>Planned line ${ib("plannedLine")}</h3><p class="note" style="margin-top:-4px">${esc(nameOf(pl.from))} – ${esc(nameOf(pl.to))}. For your notes only: scripts and checks ignore it.</p>
    ${PF("Label", inp(`map.planned.${i}.label`, "text", 'placeholder="e.g. future run to the shop" data-rerender="1"'))}
    <p class="note">Drag a square on the line to add a bend. Double-click a bend to remove it.</p>
    <div class="pbtns"><button type="button" class="small" data-act="mapStraighten">Straighten</button><button type="button" class="small del" data-act="mapDelete">Delete</button></div>`;
}
function addTargets(wifi){
  const t = [["router", "router"]].concat(spec.switches.map(s => [s.name, s.name + (isManaged(s) ? "" : " (unmanaged)")]));
  if (wifi) t.push([WIFI, "Wi-Fi"], [WIFI_ROAM, "Wi-Fi (roams between APs)"], ...spec.aps.filter(a => a.enabled).map(a => [WIFI_AP + a.name, "Wi-Fi via " + a.name]));
  return [["", "Not connected"]].concat(t);
}
function addPlan(){
  const st = addState;
  if (st.type === "note") return { targets: [], unmanagedParent: false, wireless: false, pc: [], vlan: null, note: "A text box for the map, for things that don't exist yet. Join it to other boxes with planned lines.", warn: false, needsNet: false };
  const wifiOk = st.type === "device" || st.type === "other";
  const targets = addTargets(wifiOk);
  if (!targets.some(([v]) => v === st.to)) st.to = "router";
  const sw = spec.switches.find(s => s.name === st.to);
  const unmanagedParent = !!(sw && !isManaged(sw));
  const wireless = isWifiLink(st.to);
  const pc = st.to && !wireless ? portChoices(st.to) : [];
  if (pc.length && !pc.some(([n]) => n === st.port)){ const free = pc.find(([n]) => !whoIsOn(st.to, n).length); st.port = (free || pc[0])[0]; }
  if (!pc.length) st.port = "";
  const feed = st.to && !wireless ? portCarries(spec, st.to, st.port) : null;
  const taken = pc.length && st.port ? whoIsOn(st.to, st.port) : [];
  if (st.vlan == null || !vlanById(st.vlan)) st.vlan = st.type === "other" ? null : lanVlanId();
  const needsNet = st.type === "unmanaged" || st.type === "device" || st.type === "other";
  const where = st.to === "router" ? `router ${st.port}` : unmanagedParent ? st.to : wireless ? wifiLabel(st.to) : `${st.to} port ${st.port}`;
  let note = "", vlan = st.vlan;
  if (st.type === "note") note = "A text box for the map, for things that don't exist yet. Join it to other boxes with planned lines.";
  else if (!st.to) note = "It's added without a connection. Drag its round handle to another box later.";
  else if (wireless) note = st.type === "device" ? "Make sure the device's network has Wi-Fi turned on." : "";
  else if (unmanagedParent){ vlan = feed && feed.vlan ? feed.vlan : st.vlan; note = feed && feed.vlan ? `${st.to} is unmanaged, so this lands on VLAN ${feed.vlan}.` : `${st.to} isn't connected yet, so its network isn't known.`; }
  else if (taken.length) note = `${where} already has ${taken.join(", ")}. Pick another port, or add a switch on that port first.`;
  else if (st.type === "ap" || st.type === "managed") note = `${where} will be set to a trunk with VLAN ${spec.mgmtVlan} untagged, so ${st.type === "ap" ? "the AP" : "the switch"} gets every network.`;
  else if (st.type === "other") note = st.vlan ? `${where} will be set to VLAN ${st.vlan}.` : `${where} keeps its current setting.`;
  else note = st.type === "unmanaged" ? `An unmanaged switch passes one network, so ${where} will be set to VLAN ${st.vlan} only.` : `${where} will be set to VLAN ${st.vlan}, matching the device's reservation.`;
  if (st.type === "device") note += " It's added to DHCP reservations; fill in its MAC there.";
  else if (st.type === "other") note += " Visual only: no reserved address, never in the scripts.";
  else if (st.type !== "note") note += " It's added to Hardware too, so the scripts and runbook pick it up.";
  return { targets, unmanagedParent, wireless, pc, vlan, note: note.trim(), warn: taken.length > 0, needsNet };
}
function addForm(){
  const plan = addPlan(), st = addState;
  const types = [["managed", "Managed switch"], ["unmanaged", "Unmanaged switch"], ["ap", "Access point"], ["device", "Device (reserved)"], ["other", "Other device"], ["note", "Note box"]];
  const opt = (list, v) => list.map(([a, b]) => `<option value="${esc(a)}" ${String(a) === String(v ?? "") ? "selected" : ""}>${esc(b)}</option>`).join("");
  const base = st.type === "unmanaged" ? "switch" : st.type === "managed" ? "sw" : st.type === "ap" ? "ap" : "device";
  let fields = "";
  if (st.type === "note"){
    fields = `<label class="f"><span class="lab">Text</span><textarea data-add="noteText" rows="3" style="min-height:70px;font-family:var(--body)" placeholder="Future switch">${esc(st.noteText)}</textarea></label>
      <div><span class="muted" style="font-size:12px;font-weight:600">Icon</span><div class="iconpick" role="radiogroup" aria-label="Icon">${NOTE_ICONS.map(([v, l]) => `<button type="button" role="radio" aria-checked="${st.noteIcon === v}" data-act="mapAddIcon" data-icon="${v}" title="${l}" aria-label="${l}">${v ? iconHtml(v, 20) : "—"}</button>`).join("")}</div></div>`;
  } else {
    fields = `<label class="f"><span class="lab">Name</span><input type="text" data-add="name" value="${esc(st.name)}" placeholder="${esc(uniqueName(base))}"></label>`;
    if (st.type === "other") fields += `<div class="grid" style="grid-template-columns:1fr 1fr"><label class="f"><span class="lab">Type</span><select data-add="otherType">${opt(OTHER_TYPES, st.otherType)}</select></label>${st.otherType === "other" ? `<label class="f"><span class="lab">Your type name</span><input type="text" data-add="custom" value="${esc(st.custom)}"></label>` : ""}</div>`;
    fields += `<div class="grid" style="grid-template-columns:1fr 1fr">
      <label class="f"><span class="lab">Connect to</span><select data-add="to">${opt(plan.targets, st.to)}</select></label>
      <label class="f"><span class="lab">Port</span>${plan.pc.length ? `<select data-add="port">${opt(plan.pc, st.port)}</select>` : `<select disabled><option>${plan.wireless ? "wireless" : st.to ? "any port" : "—"}</option></select>`}</label></div>`;
    if (plan.needsNet) fields += `<label class="f"><span class="lab">Network ${st.type === "other" ? "(optional)" : "it carries"}</span><select data-add="vlan" ${plan.unmanagedParent && st.type !== "other" ? "disabled" : ""}>${opt((st.type === "other" ? [["", "Not set"]] : []).concat(vlanOpts()), plan.vlan)}</select></label>`;
  }
  return `<div class="row-head"><h3>Add to map ${ib("mapAdd")}</h3><button type="button" class="small" data-act="mapClose" aria-label="Close the add panel">×</button></div>
    <div class="typegrid" role="radiogroup" aria-label="What are you adding?">${types.map(([k, l]) => `<button type="button" role="radio" aria-checked="${st.type === k}" data-act="mapType" data-type="${k}">${l}</button>`).join("")}</div>
    ${fields}
    <p class="note ${plan.warn ? "warn" : ""}" aria-live="polite">${esc(plan.note)}</p>
    <div style="display:flex;gap:8px"><button type="button" class="primary" data-act="mapAdd" style="flex:1;justify-content:center" ${plan.warn ? "disabled" : ""}>Add to map</button><button type="button" data-act="mapClose">Cancel</button></div>`;
}
function renderSidePanel(){
  const el = $("sidePanel"); if (!el) return;
  const ids = [...selection];
  let html = "";
  if (ids.length === 1){ const id = ids[0]; html = id.startsWith("e:") ? edgeEditor(id) : id.startsWith("p:") ? plannedEditor(id) : nodeEditor(id); }
  else if (ids.length > 1){
    const nodesSel = ids.filter(id => !id.startsWith("e:") && !id.startsWith("p:"));
    html = `<h3>${ids.length} selected</h3><p class="note">${esc(ids.map(id => id.startsWith("e:") ? "cable to " + nameOf(id.slice(2)) : id.startsWith("p:") ? "planned line" : nameOf(id)).join(", "))}</p>
      ${nodesSel.length === 2 ? `<button type="button" class="primary" data-act="mapConnect">Connect these two (${drawMode === "planned" ? "planned line" : "network cable"})</button>` : `<p class="note">Select exactly two boxes to connect them.</p>`}
      <div class="pbtns"><button type="button" class="small" data-act="mapClear">Clear selection</button><button type="button" class="small del" data-act="mapDelete">Delete selected</button></div>`;
  }
  else if (addState.open) html = addForm();
  if (!html && isWide()) html = `<p class="note">Click a box or cable on the map to edit it here. Drag a selected box's round handle to another box to connect them. Drag empty space to pan; Ctrl+scroll to zoom.</p>`;
  el.hidden = !html;
  el.innerHTML = html;
}
function renderMapCard(){
  const wide = isWide();
  const title = `<h2>Network map ${ib("map")}</h2>`;
  const add = `<button type="button" class="${addState.open ? "primary" : ""}" data-act="mapToggle" aria-expanded="${addState.open}">+ Add switch or device</button><button type="button" data-act="mapTidy">Tidy layout</button>${ib("mapTidy")}`;
  const zoom = `<div class="seg" role="group" aria-label="Zoom"><button type="button" data-act="mapZoomOut" aria-label="Zoom out">−</button><span id="zoomPct" class="zpct" aria-live="polite">100%</span><button type="button" data-act="mapZoomIn" aria-label="Zoom in">+</button><button type="button" data-act="mapFit">Fit</button></div>`;
  const wheel = `<label class="c"><input type="checkbox" id="wheelZoom" ${wheelZoom ? "checked" : ""}> Scroll wheel zooms map</label>${ib("wheelZoom")}`;
  const draw = `<span class="muted" style="font-size:13px">Draw</span><div class="seg" role="group" aria-label="What connecting draws">${[["network", "Network cable"], ["planned", "Planned line"]].map(([v, l]) => `<button type="button" data-act="mapDraw" data-mode="${v}" aria-pressed="${drawMode === v}">${l}</button>`).join("")}</div>${ib("drawMode")}
      <button type="button" id="btnConnect" data-act="mapConnect" disabled>Connect</button>${ib("connect")}`;
  const view = `<div class="mapwrap"><div class="mapview" id="mapView" tabindex="-1"></div><div class="addpanel" id="sidePanel" hidden></div></div>`;
  const exp = `<b>Export</b> ${ib("mapExport")}<button type="button" class="small" data-act="mapPng">PNG</button><button type="button" class="small" data-act="mapSvg">SVG</button><button type="button" class="small primary" data-act="mapDxf">DXF for CAD</button>`;
  $("secMap").innerHTML = wide
    // widescreen: one slim row above and below, so the map gets the height
    ? `<div class="maptools" role="toolbar" aria-label="Map tools">${title}${zoom}<span class="sp"></span>${draw}<span class="sp"></span>${add}</div>
      ${view}
      <div class="mapfoot"><div class="legend" id="mapLegend"></div><div class="exportbar">${wheel}${exp}</div></div>`
    : `<div class="row-head">${title}<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">${add}</div></div>
      <p class="help">Click a box or line to edit it. Drag a selected box's round handle to another box to connect them. Drag empty space to pan; Ctrl+scroll or the buttons to zoom.</p>
      <div class="maptools" role="toolbar" aria-label="Map tools">${zoom}${wheel}<span class="sp"></span>${draw}</div>
      ${view}
      <div class="legend" id="mapLegend"></div>
      <div class="exportbar">${exp}
        <span class="muted" style="font-size:13px">Exports show the whole map. SVG and DXF keep exact coordinates on separate layers; DXF is in inches, 1 inch per 100 map pixels.</span></div>`;
  renderSidePanel();
}

/* ---------- events ---------- */
function selectOnly(id){ selection = new Set(id ? [id] : []); renderSidePanel(); drawMap(); }
document.addEventListener("click", e => {
  const b = e.target.closest("button"); if (!b) return;
  const act = b.dataset.act; if (!act || !act.startsWith("map")) return;
  e.preventDefault();
  const one = selection.size === 1 ? [...selection][0] : "";
  switch (act){
    case "mapToggle": addState.open = !(addState.open && !selection.size); if (addState.open) selection = new Set(); renderMapCard(); drawMap(); if (addState.open){ const f = $("sidePanel").querySelector("[data-add]"); if (f) f.focus(); } return;
    case "mapClose": addState.open = false; renderMapCard(); drawMap(); return;
    case "mapType": addState.type = b.dataset.type; renderSidePanel(); return;
    case "mapAddIcon": addState.noteIcon = b.dataset.icon; renderSidePanel(); return;
    case "mapTidy": if ((Object.keys(spec.map.pos).length || Object.keys(spec.map.bends).length) && !confirm("Put every box back in its automatic position and straighten every cable?")) return; spec.map.pos = {}; spec.map.bends = {}; for (const p of spec.map.planned) p.bends = []; commit("tidied the map layout"); drawMap(); fitView(1); return;
    case "mapAdd": doAdd(); return;
    case "mapZoomIn": zoomCenter(1.25); return;
    case "mapZoomOut": zoomCenter(0.8); return;
    case "mapFit": fitView(1.5); return;
    case "mapDraw": drawMode = b.dataset.mode; document.querySelectorAll('[data-act="mapDraw"]').forEach(x => x.setAttribute("aria-pressed", String(x.dataset.mode === drawMode))); renderSidePanel(); return;
    case "mapConnect": { const ns = [...selection].filter(id => !id.startsWith("e:") && !id.startsWith("p:")); if (ns.length === 2) doConnect(ns[0], ns[1], drawMode); return; }
    case "mapClear": selectOnly(null); return;
    case "mapSelect": selectOnly(b.dataset.id); return;
    case "mapOpen": openCard(b.dataset.sec); return;
    case "mapDelete": deleteSelection(); return;
    case "mapDisconnect": if (one.startsWith("e:")){ const n = nameOf(one.slice(2)); disconnect(one.slice(2)); commit("disconnected " + n); renderAll(); } return;
    case "mapStraighten":
      if (one.startsWith("e:")) delete spec.map.bends[one.slice(2)];
      if (one.startsWith("p:")){ const pl = spec.map.planned.find(p => "p:" + p.id === one); if (pl) pl.bends = []; }
      commit("straightened a line"); drawMap(); renderSidePanel(); return;
    case "mapNoteIcon": { const o = objOf(one); if (o){ o.obj.icon = b.dataset.icon; commit("note box: icon"); renderSidePanel(); drawMap(); } return; }
    case "mapSvg": download("network-map.svg", exportSvg(), "image/svg+xml"); return;
    case "mapPng": exportPng(); return;
    case "mapDxf": download("network-map.dxf", exportDxf(), "application/dxf"); return;
  }
});
document.addEventListener("input", e => {
  const k = e.target.dataset && e.target.dataset.add;
  if (k === "name") addState.name = e.target.value;
  if (k === "custom") addState.custom = e.target.value;
  if (k === "noteText") addState.noteText = e.target.value;
});
document.addEventListener("change", e => {
  if (e.target.id === "wheelZoom"){ wheelZoom = e.target.checked; try { localStorage.setItem("pt-wheelzoom", wheelZoom ? "1" : "0"); } catch (err) {} return; }
  const k = e.target.dataset && e.target.dataset.add; if (!k || k === "name" || k === "custom" || k === "noteText") return;
  if (k === "to"){ addState.to = e.target.value; addState.port = ""; }
  if (k === "port") addState.port = e.target.value;
  if (k === "vlan") addState.vlan = e.target.value === "" ? null : parseInt(e.target.value, 10);
  if (k === "otherType") addState.otherType = e.target.value;
  renderSidePanel();
  const again = $("sidePanel").querySelector(`[data-add="${k}"]`); if (again) again.focus();
});

function doAdd(){
  const plan = addPlan(), st = addState;
  if (st.type === "note"){
    const id = randId(), host = $("mapView");
    const [cx, cy] = host ? toMap(host.getBoundingClientRect().left + host.clientWidth / 2, host.getBoundingClientRect().top + host.clientHeight / 2) : [PAD, PAD];
    spec.map.notes.push({ id, text: st.noteText.trim() || "Note", icon: st.noteIcon, inList: false });
    spec.map.pos["note:" + id] = { x: snap(cx - NODE_W / 2), y: snap(cy - NODE_H / 2) };
    st.noteText = "";
    selection = new Set(["note:" + id]);
    commit("added a note box");
    renderAll(); return;
  }
  const link = { to: st.to, port: plan.unmanagedParent || plan.wireless ? "" : st.port };
  let name = (st.name || "").trim();
  const base = st.type === "unmanaged" ? "switch" : st.type === "managed" ? "sw" : st.type === "ap" ? "ap" : "device";
  if (!name) name = uniqueName(base);
  if (!/^[A-Za-z0-9-]{1,63}$/.test(name)){ alert("Names can use letters, digits and dashes only."); return; }
  if (allNames().has(name)){ alert(`${name} is already in the plan. Pick another name.`); return; }
  let id;
  if (st.type === "managed" || st.type === "unmanaged"){ const sw = newSwitch(st.type === "managed" ? "managed-web" : "unmanaged", link); sw.name = name; spec.switches.push(sw); id = "sw:" + name; }
  else if (st.type === "ap"){ const ap = newAp(link); ap.name = name; spec.aps.push(ap); id = "ap:" + name; }
  else if (st.type === "device"){ const vid = plan.vlan; spec.leases.push({ name, mac: "", vlan: vid, host: nextHost(vid, 20), link }); id = "dev:" + name; }
  else {
    if (!spec.others.on){ spec.others.on = true; toast("Other devices turned on."); }
    const o = newOther(name, link); o.type = st.otherType; o.custom = st.otherType === "other" ? st.custom.trim() : ""; o.vlan = st.vlan;
    spec.others.items.push(o); id = "oth:" + name;
  }
  if (!plan.warn && st.to && !plan.wireless) applyPortForChild(st.to, link.port, id);
  if (st.type === "unmanaged" && link.port && !plan.warn){ const p = st.to === "router" ? spec.ports.find(x => x.name === link.port) : null; if (p && p.mode === "access") p.vlan = st.vlan; const sw2 = spec.switches.find(s => s.name === st.to); if (sw2 && isManaged(sw2)){ const q = sw2.ports.find(x => x.name === link.port); if (q && q.mode === "access") q.vlan = st.vlan; } }
  st.name = ""; st.custom = "";
  selection = new Set([id]);
  commit("added " + name);
  renderAll();
}

/* pointer handling: select, move, connect, bend, pan, pinch */
function lineById(ref){ return ref.startsWith("e:") ? (lastModel.edges.find(e => e.id === ref)) : lastModel.planned.find(p => p.id === ref); }
function bendsArray(ref, create){
  if (ref.startsWith("e:")){ const c = ref.slice(2); if (!spec.map.bends[c] && create) spec.map.bends[c] = []; return spec.map.bends[c]; }
  const pl = spec.map.planned.find(p => "p:" + p.id === ref); if (!pl) return null; if (!pl.bends) pl.bends = []; return pl.bends;
}
document.addEventListener("pointerdown", e => {
  const host = e.target.closest && e.target.closest("#mapView"); if (!host || e.button > 0) return;
  pointers.set(e.pointerId, [e.clientX, e.clientY]);
  host.setPointerCapture(e.pointerId);
  if (pointers.size === 2){
    const [p1, p2] = [...pointers.values()];
    drag = { type: "pinch", d0: Math.hypot(p1[0] - p2[0], p1[1] - p2[1]), s0: view.s };
    return;
  }
  const t = e.target;
  const h = t.closest(".chandle"), v = t.closest(".vhandle"), mh = t.closest(".mhandle"), node = t.closest(".node"), hit = t.closest(".ehit");
  if (h){ const n = lastModel.byId[h.dataset.handle]; drag = { type: "connect", from: n.id, x0: n.x + n.w + 14, y0: n.y + n.h / 2 }; e.preventDefault(); return; }
  if (v){
    const now = Date.now(), key = v.dataset.ref + "#" + v.dataset.idx;
    if (lastVertexTap && lastVertexTap.key === key && now - lastVertexTap.t < 400){ lastVertexTap = null; removeBend(v.dataset.ref, +v.dataset.idx); e.preventDefault(); return; }
    lastVertexTap = { key, t: now };
    drag = { type: "vertex", ref: v.dataset.ref, idx: +v.dataset.idx, moved: false }; e.preventDefault(); return;
  }
  if (mh){
    const ref = mh.dataset.ref, k = +mh.dataset.idx, line = lineById(ref);
    const arr = bendsArray(ref, true);
    if (ref.startsWith("e:") && !line.custom){ arr.length = 0; for (const q of line.pts.slice(1, -1)) arr.push([q[0], q[1]]); }
    const a = line.pts[k], b = line.pts[k + 1];
    arr.splice(k, 0, [snap((a[0] + b[0]) / 2), snap((a[1] + b[1]) / 2)]);
    drag = { type: "vertex", ref, idx: k, moved: true };
    drawMap(); e.preventDefault(); return;
  }
  if (node){
    const id = node.dataset.node;
    if (e.shiftKey){ selection.has(id) ? selection.delete(id) : selection.add(id); }
    else if (!selection.has(id)) selection = new Set([id]);
    const [mx, my] = toMap(e.clientX, e.clientY);
    const group = [...selection].filter(s => lastModel.byId[s]);
    drag = { type: "node", id, mx, my, orig: group.map(s => [s, lastModel.byId[s].x, lastModel.byId[s].y]), moved: false };
    renderSidePanel(); drawMap();
    const g = $("mapView").querySelector(`[data-node="${CSS.escape(id)}"]`); if (g) g.focus({ preventScroll: true });
    return;
  }
  if (hit){
    const id = hit.dataset.sel;
    if (e.shiftKey){ selection.has(id) ? selection.delete(id) : selection.add(id); } else selection = new Set([id]);
    renderSidePanel(); drawMap(); return;
  }
  drag = { type: "pan", sx: e.clientX, sy: e.clientY, tx0: view.tx, ty0: view.ty, moved: false };
});
document.addEventListener("pointermove", e => {
  if (!drag) return;
  if (pointers.has(e.pointerId)) pointers.set(e.pointerId, [e.clientX, e.clientY]);
  if (drag.type === "pinch"){
    if (pointers.size < 2) return;
    const [p1, p2] = [...pointers.values()];
    const d = Math.hypot(p1[0] - p2[0], p1[1] - p2[1]);
    zoomAt((p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2, (drag.s0 * d / drag.d0) / view.s);
    return;
  }
  if (drag.type === "pan"){
    const dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
    if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
    view.tx = drag.tx0 + dx; view.ty = drag.ty0 + dy; applyView(); return;
  }
  const [mx, my] = toMap(e.clientX, e.clientY);
  if (drag.type === "connect"){
    const l = $("tempLine"); if (!l) return;
    l.setAttribute("x1", drag.x0); l.setAttribute("y1", drag.y0); l.setAttribute("x2", mx); l.setAttribute("y2", my); l.setAttribute("visibility", "visible");
    return;
  }
  if (drag.type === "vertex"){
    const arr = bendsArray(drag.ref, true); if (!arr || !arr[drag.idx]) return;
    arr[drag.idx] = [snap(mx), snap(my)]; drag.moved = true; drawMap(); return;
  }
  if (drag.type === "node"){
    const dx = mx - drag.mx, dy = my - drag.my;
    if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 4) return;
    drag.moved = true;
    for (const [id, x0, y0] of drag.orig) spec.map.pos[id] = { x: snap(x0 + dx), y: snap(y0 + dy) };
    drawMap();
  }
});
document.addEventListener("pointerup", e => {
  pointers.delete(e.pointerId);
  if (!drag) return;
  const d = drag;
  if (d.type === "pinch"){ if (pointers.size < 2) drag = null; return; }
  drag = null;
  if (d.type === "connect"){
    const l = $("tempLine"); if (l) l.setAttribute("visibility", "hidden");
    const under = document.elementFromPoint(e.clientX, e.clientY);
    const target = under && under.closest && under.closest("#mapView .node");
    if (target && target.dataset.node !== d.from) doConnect(d.from, target.dataset.node, drawMode);
    return;
  }
  if (d.type === "vertex" && d.moved){ commit("bent a line"); renderSidePanel(); return; }
  if (d.type === "node" && d.moved){ commit("moved " + d.orig.map(o => nameOf(o[0])).join(", ")); return; }
  if (d.type === "pan" && !d.moved && selection.size){ selection = new Set(); renderSidePanel(); drawMap(); }
});
document.addEventListener("pointercancel", e => { pointers.delete(e.pointerId); drag = null; const l = $("tempLine"); if (l) l.setAttribute("visibility", "hidden"); });
/* double-click (or double-tap) a bend point to remove it; detected here because the map captures the pointer */
let lastVertexTap = null;
function removeBend(ref, idx){
  const arr = bendsArray(ref, false); if (!arr) return;
  arr.splice(idx, 1);
  if (ref.startsWith("e:") && !arr.length) delete spec.map.bends[ref.slice(2)];
  drag = null;
  commit("removed a bend"); drawMap();
}
document.addEventListener("wheel", e => {
  const host = e.target.closest && e.target.closest("#mapView"); if (!host) return;
  if (!(e.ctrlKey || wheelZoom)) return;
  e.preventDefault();
  zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * (e.ctrlKey && Math.abs(e.deltaY) < 20 ? 0.01 : 0.0015)));
}, { passive: false });
document.addEventListener("keydown", e => {
  const inMap = e.target.closest && e.target.closest("#mapView"); if (!inMap) return;
  const g = e.target.closest(".node");
  if (e.key === "Escape"){ selectOnly(null); return; }
  if (e.key === "Delete" || e.key === "Backspace"){ e.preventDefault(); deleteSelection(); return; }
  if (e.key === "+" || e.key === "="){ zoomCenter(1.25); return; }
  if (e.key === "-"){ zoomCenter(0.8); return; }
  if (!g) return;
  if (e.key === "Enter" || e.key === " "){
    e.preventDefault();
    const id = g.dataset.node;
    if (e.shiftKey){ selection.has(id) ? selection.delete(id) : selection.add(id); } else selection = new Set([id]);
    renderSidePanel(); drawMap(); return;
  }
  const dd = { ArrowLeft: [-8, 0], ArrowRight: [8, 0], ArrowUp: [0, -8], ArrowDown: [0, 8] }[e.key]; if (!dd) return;
  e.preventDefault();
  const id = g.dataset.node, ids = selection.has(id) ? [...selection].filter(s => lastModel.byId[s]) : [id];
  for (const s of ids){ const n = lastModel.byId[s]; spec.map.pos[s] = { x: Math.max(-4000, n.x + dd[0] * (e.shiftKey ? 4 : 1)), y: Math.max(-4000, n.y + dd[1] * (e.shiftKey ? 4 : 1)) }; }
  drawMap();
  window.__moveCommit && clearTimeout(window.__moveCommit);
  window.__moveCommit = setTimeout(() => commit("moved " + ids.map(nameOf).join(", ")), 600);
});

/* ---------- export (the whole map, without selection or handles) ---------- */
function resolvedSvg(){
  const cs = getComputedStyle(document.documentElement);
  const m = lastModel || mapModel();
  const w = Math.round(m.maxX - m.minX), h = Math.round(m.maxY - m.minY);
  const bg = cs.getPropertyValue("--paper").trim();
  let s = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="${m.minX} ${m.minY} ${w} ${h}" font-family="Segoe UI, system-ui, sans-serif"><rect x="${m.minX}" y="${m.minY}" width="${w}" height="${h}" fill="${bg}"/>${mapLayers(m, false)}</svg>`;
  s = s.replace(/color-mix\(in srgb, var\(--warn\) 55%, var\(--panel\)\)/g, cs.getPropertyValue("--warn").trim());
  s = s.replace(/var\(--([a-zA-Z]+)\)/g, (_, n) => cs.getPropertyValue("--" + n).trim() || "#000");
  s = s.replace(/ style="color:[^"]*"/g, ` style="color:${cs.getPropertyValue("--ink").trim()}"`);
  return s;
}
function exportSvg(){ return `<?xml version="1.0" encoding="UTF-8"?>\n<!-- Network map from Potato Tornado Home Network Planner v${PT_VERSION} -->\n` + resolvedSvg(); }
function exportPng(){
  const m = lastModel || mapModel();
  const w = Math.round(m.maxX - m.minX), h = Math.round(m.maxY - m.minY);
  const img = new Image();
  const url = URL.createObjectURL(new Blob([resolvedSvg()], { type: "image/svg+xml" }));
  img.onload = () => {
    const c = document.createElement("canvas"); c.width = w * 2; c.height = h * 2;
    const ctx = c.getContext("2d"); ctx.scale(2, 2); ctx.drawImage(img, 0, 0, w, h);
    URL.revokeObjectURL(url);
    c.toBlob(b => download("network-map.png", b), "image/png");
  };
  img.onerror = () => { URL.revokeObjectURL(url); alert("This browser couldn't draw the PNG. Try SVG instead."); };
  img.src = url;
}
/* DXF R12 (AC1009), which nearly every CAD program reads. Inches: 100 map pixels = 1 inch. Y is flipped so up is up. */
function exportDxf(){
  const m = lastModel || mapModel();
  const S = 100, X = x => ((x - m.minX) / S).toFixed(4), Y = y => ((m.maxY - y) / S).toFixed(4);
  const ascii = s => String(s).replace(/[·–—]/g, "-").replace(/←/g, "<-").replace(/…/g, "...").replace(/[^\x20-\x7E]/g, "?");
  const out = [];
  const g = (code, val) => out.push(String(code), String(val));
  const layers = [["PT_BOXES", 7], ["PT_NOTES", 2], ["PT_LINKS_TRUNK", 7], ["PT_LINKS_ACCESS", 5], ["PT_LINKS_MESH", 8], ["PT_WIRELESS", 8], ["PT_LINKS_OTHER", 1], ["PT_PLANNED", 4], ["PT_LABELS", 7]];
  g(0, "SECTION"); g(2, "HEADER"); g(9, "$ACADVER"); g(1, "AC1009");
  g(9, "$EXTMIN"); g(10, 0); g(20, 0); g(30, 0); g(9, "$EXTMAX"); g(10, ((m.maxX - m.minX) / S).toFixed(4)); g(20, ((m.maxY - m.minY) / S).toFixed(4)); g(30, 0); g(0, "ENDSEC");
  g(0, "SECTION"); g(2, "TABLES");
  g(0, "TABLE"); g(2, "LTYPE"); g(70, 1); g(0, "LTYPE"); g(2, "CONTINUOUS"); g(70, 0); g(3, "Solid line"); g(72, 65); g(73, 0); g(40, 0.0); g(0, "ENDTAB");
  g(0, "TABLE"); g(2, "LAYER"); g(70, layers.length);
  for (const [n, c] of layers){ g(0, "LAYER"); g(2, n); g(70, 0); g(62, c); g(6, "CONTINUOUS"); }
  g(0, "ENDTAB"); g(0, "ENDSEC");
  g(0, "SECTION"); g(2, "ENTITIES");
  const line = (layer, x1, y1, x2, y2) => { g(0, "LINE"); g(8, layer); g(10, X(x1)); g(20, Y(y1)); g(30, 0); g(11, X(x2)); g(21, Y(y2)); g(31, 0); };
  const poly = (layer, pts) => { for (let k = 0; k < pts.length - 1; k++) if (pts[k][0] !== pts[k + 1][0] || pts[k][1] !== pts[k + 1][1]) line(layer, pts[k][0], pts[k][1], pts[k + 1][0], pts[k + 1][1]); };
  const text = (layer, x, y, h, s, center) => {
    g(0, "TEXT"); g(8, layer); g(10, X(x)); g(20, Y(y)); g(30, 0); g(40, (h / S).toFixed(4)); g(1, ascii(s));
    if (center){ g(72, 1); g(11, X(x)); g(21, Y(y)); g(31, 0); }
  };
  for (const n of m.nodes){
    const L = n.isNote ? "PT_NOTES" : "PT_BOXES";
    poly(L, [[n.x, n.y], [n.x + n.w, n.y], [n.x + n.w, n.y + n.h], [n.x, n.y + n.h], [n.x, n.y]]);
    const three = n.tag || n.meta;
    text(n.isNote ? "PT_NOTES" : "PT_LABELS", n.x + n.w / 2, n.y + (three ? 22 : 28), 14, n.title, true);
    if (n.sub) text(n.isNote ? "PT_NOTES" : "PT_LABELS", n.x + n.w / 2, n.y + (three ? 40 : 48), 11, n.sub, true);
    if (three) text(n.isNote ? "PT_NOTES" : "PT_LABELS", n.x + n.w / 2, n.y + 58, 10, n.tag || n.meta, true);
  }
  for (const e of m.edges){
    const layer = e.style === "trunk" || e.style === "wan" ? "PT_LINKS_TRUNK" : e.style === "access" ? "PT_LINKS_ACCESS" : e.style === "mesh" ? "PT_LINKS_MESH" : e.style === "wifi" ? "PT_WIRELESS" : "PT_LINKS_OTHER";
    poly(layer, e.pts);
    if (e.label) text("PT_LABELS", e.lx, e.ly, 11, e.label, false);
  }
  for (const c of m.cloudLinks) poly("PT_WIRELESS", c);
  for (const p of m.planned){ poly("PT_PLANNED", p.pts); if (p.label) text("PT_PLANNED", p.lx, p.ly, 11, p.label, false); }
  g(0, "ENDSEC"); g(0, "EOF");
  return out.join("\r\n") + "\r\n";
}

histReset();
renderAll();
route();
