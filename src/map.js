"use strict";
/* ---------- network map: drawn from the plan, boxes can be dragged ---------- */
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
let addState = { type: "unmanaged", name: "", to: "router", port: "", vlan: null, open: true };
let dragging = null;

/* Everything needed to draw the map, as plain geometry (also used for the DXF). */
function mapModel(){
  const rI = deviceInfo(spec.router, "router");
  const mg = vlanById(spec.mgmtVlan);
  const nodes = [], byId = {};
  const add = n => { nodes.push(n); byId[n.id] = n; return n; };
  add({ id: "modem", kind: "modem", title: "Modem", sub: "or ISP box in bridge mode", parent: null });
  add({ id: "router", kind: "router", title: spec.hostname, sub: rI.name.replace(/\s*\(.*\)$/, ""), tag: rI.tested ? "" : "Not yet tested", parent: "modem", link: { label: rI.wan ? "WAN " + rI.wan : "WAN", style: "wan" } });
  const pid = to => to === "router" ? "router" : to ? "sw:" + to : null;
  for (const s of spec.switches)
    add({ id: "sw:" + s.name, kind: isManaged(s) ? "switch" : "unmanaged", title: s.name, sub: isManaged(s) ? `managed · ${spec.prefix}.${spec.mgmtVlan}.${s.host}` : "unmanaged", tag: isManaged(s) ? "" : "No per-port networks", parent: pid(s.link && s.link.to), lk: s.link });
  for (const a of spec.aps){
    if (!a.enabled) continue;
    const d = deviceInfo(a, "ap");
    add({ id: "ap:" + a.name, kind: "ap", title: a.name, sub: `${spec.prefix}.${apVlanId(spec, a)}.${a.host}${isMesh(a) ? " (mesh)" : ""}`, meta: d.name.replace(/\s*\(.*\)$/, ""), tag: d.tested ? "" : "Not yet tested", parent: isMesh(a) ? "router" : pid(a.link && a.link.to), lk: isMesh(a) ? null : a.link, mesh: isMesh(a) ? a.meshVlan : null });
  }
  for (const l of spec.leases)
    add({ id: "dev:" + l.name, kind: "device", title: l.name, sub: `${spec.prefix}.${l.vlan}.${l.host}`, parent: pid(l.link && l.link.to), lk: l.link, vlan: l.vlan });

  // links: how each child is fed
  for (const n of nodes){
    if (n.kind === "modem") continue;
    if (!n.parent || !byId[n.parent]){ n.parent = null; n.loose = true; continue; }
    if (n.kind === "router") continue;
    if (n.mesh != null){ n.link = { label: `mesh · VLAN ${n.mesh}`, style: "mesh" }; continue; }
    const feed = n.lk && n.lk.to ? portCarries(spec, n.lk.to, n.lk.port) : null;
    const parentIsUnmanaged = byId[n.parent].kind === "unmanaged";
    const portTxt = parentIsUnmanaged ? "" : (n.lk.port ? (n.lk.to === "router" ? n.lk.port : "port " + n.lk.port) : "");
    if (!feed || feed.mode === "any") n.link = { label: portTxt, style: "unknown" };
    else if (feed.mode === "unused") n.link = { label: `${portTxt} · unused`, style: "bad" };
    else if (feed.mode === "trunk") n.link = { label: `${portTxt}${portTxt ? " · " : ""}trunk`, style: "trunk" };
    else n.link = { label: `${portTxt}${portTxt ? " · " : ""}VLAN ${feed.vlan}`, style: "access", vlan: feed.vlan };
  }
  // tree layout
  const kids = {};
  for (const n of nodes) if (n.parent && !n.loose) (kids[n.parent] = kids[n.parent] || []).push(n);
  const width = id => { const k = kids[id] || []; return k.length ? k.reduce((s, c) => s + width(c.id), 0) + GAP_X * (k.length - 1) : NODE_W; };
  const place = (n, left, depth) => {
    const w = width(n.id);
    n.ax = Math.round(left + (w - NODE_W) / 2); n.ay = PAD + depth * (NODE_H + GAP_Y);
    let x = left;
    for (const c of (kids[n.id] || [])){ place(c, x, depth + 1); x += width(c.id) + GAP_X; }
  };
  const treeW = width("modem");
  place(byId.modem, PAD, 0);
  let maxY = Math.max(...nodes.filter(n => !n.loose).map(n => n.ay));
  const loose = nodes.filter(n => n.loose);
  let looseLabelY = null;
  if (loose.length){
    looseLabelY = maxY + NODE_H + 56;
    const perRow = Math.max(1, Math.floor((Math.max(treeW, 4 * (NODE_W + GAP_X))) / (NODE_W + GAP_X)));
    loose.forEach((n, k) => { n.ax = PAD + (k % perRow) * (NODE_W + GAP_X); n.ay = looseLabelY + 20 + Math.floor(k / perRow) * (NODE_H + 28); });
  }
  for (const n of nodes){
    const p = spec.map.pos[n.id];
    n.x = p ? p.x : n.ax; n.y = p ? p.y : n.ay;
  }
  // link geometry: each child gets its own start point along the parent's bottom edge and its own lane,
  // so lines never run on top of each other. Farther children use higher lanes, which keeps lines from crossing.
  const edges = [];
  for (const p of nodes){
    const ch = nodes.filter(n => n.parent === p.id && !n.loose).sort((a, b) => a.x - b.x);
    if (!ch.length) continue;
    const y1 = p.y + NODE_H;
    const items = ch.map((n, i) => ({ n, sx: Math.round(p.x + NODE_W * (i + 1) / (ch.length + 1)), cx: n.x + NODE_W / 2, y2: n.y }));
    const left = items.filter(it => it.cx < it.sx - 1).sort((a, b) => a.cx - b.cx);
    const right = items.filter(it => it.cx > it.sx + 1).sort((a, b) => b.cx - a.cx);
    const lanes = Math.max(left.length, right.length, 1);
    left.forEach((it, j) => { it.lane = j; }); right.forEach((it, j) => { it.lane = j; });
    for (const it of items){
      const n = it.n;
      const gap = it.y2 - y1;
      const ly = Math.round(y1 + Math.max(12, gap * ((it.lane ?? 0) + 1) / (lanes + 1) * 0.8));
      const pts = it.lane == null ? [[it.sx, y1], [it.sx, it.y2]] : [[it.sx, y1], [it.sx, ly], [it.cx, ly], [it.cx, it.y2]];
      if (it.lane == null) it.cx = it.sx;
      edges.push({ from: p, to: n, pts, style: n.link.style, vlan: n.link.vlan, label: n.link.label, lx: it.cx + 8, ly: it.y2 - 8 });
    }
  }
  const W = Math.max(...nodes.map(n => n.x + NODE_W)) + PAD;
  const H = Math.max(...nodes.map(n => n.y + NODE_H)) + PAD;
  return { nodes, edges, W, H, looseLabelY, mg };
}

function edgeStyle(e){
  switch (e.style){
    case "trunk": return { stroke: "var(--ink)", width: 3, dash: "" };
    case "wan": return { stroke: "var(--ink)", width: 3, dash: "" };
    case "access": return { stroke: vlanColor(e.vlan), width: 3, dash: "" };
    case "mesh": return { stroke: "var(--muted)", width: 2.5, dash: "6 6" };
    case "bad": return { stroke: "var(--red)", width: 2.5, dash: "2 5" };
    default: return { stroke: "var(--muted)", width: 2, dash: "2 5" };
  }
}

const cut = (s, n) => String(s).length > n ? String(s).slice(0, n - 1) + "…" : String(s);
function mapSvg(m){
  const t = s => esc(s);
  let out = `<svg xmlns="http://www.w3.org/2000/svg" id="mapSvg" width="${m.W}" height="${m.H}" viewBox="0 0 ${m.W} ${m.H}" role="group" aria-label="Network map" font-family="Segoe UI, system-ui, sans-serif">`;
  for (const e of m.edges){
    const s = edgeStyle(e);
    out += `<polyline points="${e.pts.map(p => p.join(",")).join(" ")}" fill="none" stroke="${s.stroke}" stroke-width="${s.width}" ${s.dash ? `stroke-dasharray="${s.dash}"` : ""} stroke-linejoin="round" stroke-linecap="round"/>`;
  }
  for (const e of m.edges) if (e.label)
    out += `<text x="${e.lx}" y="${e.ly}" font-size="12" font-weight="600" fill="var(--ink)" stroke="var(--paper)" stroke-width="4" paint-order="stroke">${t(e.label)}</text>`;
  if (m.looseLabelY != null) out += `<text x="${PAD}" y="${m.looseLabelY}" font-size="13" font-weight="700" fill="var(--muted)">Not connected yet: set "Plugged into", or drag them where you like</text>`;
  for (const n of m.nodes){
    const dashed = n.kind === "unmanaged" || n.loose;
    const sw = n.kind === "router" ? 3 : 1.5;
    const tagColor = n.kind === "unmanaged" ? "var(--warnInk)" : "var(--warnInk)";
    const label = `${n.title}: ${n.sub}${n.tag ? ", " + n.tag : ""}${n.loose ? ", not connected" : ""}`;
    out += `<g class="node" data-node="${t(n.id)}" transform="translate(${n.x},${n.y})" tabindex="0" role="img" aria-label="${t(label)}. Drag, or use the arrow keys, to move it.">
      <rect class="box" width="${NODE_W}" height="${NODE_H}" rx="2" fill="var(--panel)" stroke="${n.loose ? "var(--muted)" : "var(--ink)"}" stroke-width="${sw}" ${dashed ? 'stroke-dasharray="6 4"' : ""}/>
      ${n.kind === "device" && n.vlan != null ? `<rect x="0" y="0" width="6" height="${NODE_H}" fill="${vlanColor(n.vlan)}"/>` : ""}
      <text x="${NODE_W / 2}" y="${n.tag || n.meta ? 22 : 28}" text-anchor="middle" font-size="14" font-weight="700" fill="var(--ink)">${t(cut(n.title, 22))}</text>
      <text x="${NODE_W / 2}" y="${n.tag || n.meta ? 40 : 48}" text-anchor="middle" font-size="12" fill="var(--muted)">${t(cut(n.sub, 26))}</text>
      ${n.tag ? `<text x="${NODE_W / 2}" y="58" text-anchor="middle" font-size="11" font-weight="700" fill="${tagColor}">${t(n.tag)}</text>` : n.meta ? `<text x="${NODE_W / 2}" y="58" text-anchor="middle" font-size="11" fill="var(--muted)">${t(cut(n.meta, 28))}</text>` : ""}
    </g>`;
  }
  return out + "</svg>";
}

let lastModel = null;
function drawMap(){
  const host = $("mapView");
  if (!host) return;
  lastModel = mapModel();
  const keep = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.node : null;
  host.innerHTML = mapSvg(lastModel);
  if (keep){ const g = host.querySelector(`[data-node="${CSS.escape(keep)}"]`); if (g) g.focus({ preventScroll: true }); }
  const lg = $("mapLegend");
  if (lg) lg.innerHTML = `<span><i style="border-color:var(--ink)"></i>Trunk: all networks</span>` +
    spec.vlans.map(v => `<span><i style="border-color:${vlanColor(v.id)}"></i>VLAN ${v.id} · ${esc(v.name)}</span>`).join("") +
    `<span><i class="dash" style="border-color:var(--muted)"></i>Mesh, or not known yet</span><span><i class="dash" style="border-color:var(--red)"></i>Unused port</span>`;
}

/* ---------- add panel ---------- */
function addTargets(){ return [["router", "router"]].concat(spec.switches.map(s => [s.name, s.name + (isManaged(s) ? "" : " (unmanaged)")])); }
function addPlan(){
  const st = addState;
  if (!addTargets().some(([v]) => v === st.to)) st.to = "router";
  const sw = spec.switches.find(s => s.name === st.to);
  const unmanagedParent = sw && !isManaged(sw);
  const pc = portChoices(st.to);
  if (!unmanagedParent && pc.length && !pc.some(([n]) => n === st.port)){
    const free = pc.find(([n]) => !whoIsOn(st.to, n).length);
    st.port = (free || pc[0])[0];
  }
  if (unmanagedParent) st.port = "";
  const feed = portCarries(spec, st.to, st.port);
  const taken = !unmanagedParent && st.port ? whoIsOn(st.to, st.port) : [];
  if (st.vlan == null || !vlanById(st.vlan)) st.vlan = lanVlanId();
  const needsNet = st.type === "unmanaged" || st.type === "device";
  let vlan = st.vlan, change = null, note = "";
  const where = st.to === "router" ? `router ${st.port}` : unmanagedParent ? st.to : `${st.to} port ${st.port}`;
  if (unmanagedParent){
    vlan = feed && feed.vlan ? feed.vlan : st.vlan;
    note = feed && feed.vlan ? `${st.to} is unmanaged, so this lands on VLAN ${feed.vlan}.` : `${st.to} isn't connected yet, so its network isn't known.`;
    if ((st.type === "ap" || st.type === "managed") && feed && feed.mode === "access") note += " An AP or managed switch here only gets that one network: feed the unmanaged switch from a trunk instead.";
  } else if (taken.length){
    note = `${where} already has ${taken.join(", ")}. Pick another port, or add a switch on that port first.`;
  } else if (st.type === "ap" || st.type === "managed"){
    change = { mode: "trunk", vlan: spec.mgmtVlan };
    note = `${where} will be set to a trunk with VLAN ${spec.mgmtVlan} untagged, so ${st.type === "ap" ? "the AP" : "the switch"} gets every network.`;
  } else {
    change = { mode: "access", vlan: st.vlan };
    note = st.type === "unmanaged" ? `An unmanaged switch passes one network, so ${where} will be set to VLAN ${st.vlan} only.` : `${where} will be set to VLAN ${st.vlan}, matching the device's reservation.`;
  }
  note += st.type === "device" ? " It's added to DHCP reservations; fill in its MAC there." : " It's added to Hardware too, so the scripts and runbook pick it up.";
  return { unmanagedParent, pc, vlan, change, note, warn: taken.length > 0, needsNet };
}
function renderAddPanel(){
  const el = $("addPanel");
  if (!el) return;
  if (!addState.open){ el.hidden = true; return; }
  el.hidden = false;
  const plan = addPlan(), st = addState;
  const types = [["managed", "Managed switch"], ["unmanaged", "Unmanaged switch"], ["ap", "Access point"], ["device", "Device"]];
  const opt = (list, v) => list.map(([a, b]) => `<option value="${esc(a)}" ${String(a) === String(v) ? "selected" : ""}>${esc(b)}</option>`).join("");
  el.innerHTML = `<div class="row-head"><h3>Add to map ${ib("mapAdd")}</h3><button type="button" class="small" data-act="mapClose" aria-label="Close the add panel">×</button></div>
    <div class="typegrid" role="radiogroup" aria-label="What are you adding?">${types.map(([k, l]) => `<button type="button" role="radio" aria-checked="${st.type === k}" data-act="mapType" data-type="${k}">${l}</button>`).join("")}</div>
    <label class="f"><span class="lab">Name</span><input type="text" data-add="name" value="${esc(st.name)}" placeholder="${esc(uniqueName(st.type === "unmanaged" ? "switch" : st.type === "managed" ? "sw" : st.type === "ap" ? "ap" : "device"))}"></label>
    <div class="grid" style="grid-template-columns:1fr 1fr">
      <label class="f"><span class="lab">Connect to</span><select data-add="to">${opt(addTargets(), st.to)}</select></label>
      <label class="f"><span class="lab">Port</span>${plan.unmanagedParent ? `<select disabled><option>any port</option></select>` : `<select data-add="port">${opt(plan.pc, st.port)}</select>`}</label>
    </div>
    ${plan.needsNet ? `<label class="f"><span class="lab">Network it carries</span><select data-add="vlan" ${plan.unmanagedParent ? "disabled" : ""}>${opt(vlanOpts(), plan.vlan)}</select></label>` : ""}
    <p class="note ${plan.warn ? "warn" : ""}" aria-live="polite">${esc(plan.note)}</p>
    <div style="display:flex;gap:8px"><button type="button" class="primary" data-act="mapAdd" style="flex:1;justify-content:center" ${plan.warn ? "disabled" : ""}>Add to map</button><button type="button" data-act="mapClose">Cancel</button></div>`;
}
function renderMapCard(){
  $("secMap").innerHTML = `<div class="row-head"><h2>Network map <span class="badge new">NEW</span> ${ib("map")}</h2>
      <div style="display:flex;gap:8px;flex-wrap:wrap"><button type="button" class="${addState.open ? "primary" : ""}" data-act="mapToggle" aria-expanded="${addState.open}">+ Add switch or device</button><button type="button" data-act="mapTidy">Tidy layout</button>${ib("mapTidy")}</div></div>
    <p class="help">Drawn from your plan: each line shows the port it uses and the networks it carries. Drag boxes to tidy it up; positions are saved with your plan. Unmanaged switches have a dashed border.</p>
    <div class="mapwrap"><div class="mapview" id="mapView"></div><div class="addpanel" id="addPanel"></div></div>
    <div class="legend" id="mapLegend"></div>
    <div class="exportbar"><b>Export</b> ${ib("mapExport")}<button type="button" class="small" data-act="mapPng">PNG</button><button type="button" class="small" data-act="mapSvg">SVG</button><button type="button" class="small primary" data-act="mapDxf">DXF for CAD</button>
      <span class="muted" style="font-size:13px">SVG and DXF keep exact coordinates on separate layers. DXF is in inches, 1 inch per 100 map pixels.</span></div>`;
  renderAddPanel();
}

document.addEventListener("click", e => {
  const b = e.target.closest("button"); if (!b) return;
  const act = b.dataset.act; if (!act || !act.startsWith("map")) return;
  e.preventDefault();
  switch (act){
    case "mapToggle": addState.open = !addState.open; renderMapCard(); drawMap(); if (addState.open) $("addPanel").querySelector("[data-add=name]").focus(); return;
    case "mapClose": addState.open = false; renderMapCard(); drawMap(); return;
    case "mapType": addState.type = b.dataset.type; renderAddPanel(); return;
    case "mapTidy": if (Object.keys(spec.map.pos).length && !confirm("Put every box back in its automatic position?")) return; spec.map.pos = {}; drawMap(); return;
    case "mapAdd": doAdd(); return;
    case "mapSvg": download("network-map.svg", exportSvg(), "image/svg+xml"); return;
    case "mapPng": exportPng(); return;
    case "mapDxf": download("network-map.dxf", exportDxf(), "application/dxf"); return;
  }
});
document.addEventListener("input", e => { const k = e.target.dataset && e.target.dataset.add; if (k === "name") addState.name = e.target.value; });
document.addEventListener("change", e => {
  const k = e.target.dataset && e.target.dataset.add; if (!k || k === "name") return;
  if (k === "to"){ addState.to = e.target.value; addState.port = ""; }
  if (k === "port") addState.port = e.target.value;
  if (k === "vlan") addState.vlan = parseInt(e.target.value, 10);
  renderAddPanel();
  const again = $("addPanel").querySelector(`[data-add="${k}"]`); if (again) again.focus();
});

function doAdd(){
  const plan = addPlan(), st = addState;
  const link = { to: st.to, port: plan.unmanagedParent ? "" : st.port };
  let name = (st.name || "").trim();
  const base = st.type === "unmanaged" ? "switch" : st.type === "managed" ? "sw" : st.type === "ap" ? "ap" : "device";
  if (!name) name = uniqueName(base);
  if (!/^[A-Za-z0-9-]{1,63}$/.test(name)){ alert("Names can use letters, digits and dashes only."); return; }
  const taken = new Set(["router", ...spec.aps.map(a => a.name), ...spec.switches.map(s => s.name), ...spec.leases.map(l => l.name)]);
  if (taken.has(name)){ alert(`${name} is already in the plan. Pick another name.`); return; }
  if (plan.change){
    const p = st.to === "router" ? spec.ports.find(x => x.name === st.port) : (spec.switches.find(s => s.name === st.to) || { ports: [] }).ports.find(x => x.name === st.port);
    if (p){ p.mode = plan.change.mode; p.vlan = plan.change.vlan; }
  }
  if (st.type === "managed" || st.type === "unmanaged"){ const sw = newSwitch(st.type === "managed" ? "managed-web" : "unmanaged", link); sw.name = name; spec.switches.push(sw); }
  else if (st.type === "ap"){ const ap = newAp(link); ap.name = name; spec.aps.push(ap); }
  else { const vid = plan.vlan; spec.leases.push({ name, mac: "", vlan: vid, host: nextHost(vid, 20), link }); }
  addState.name = "";
  renderAll();
  const g = $("mapView").querySelector(`[data-node$=":${CSS.escape(name)}"]`);
  if (g) g.focus();
}

/* ---------- dragging (mouse, touch, pen) and arrow keys ---------- */
document.addEventListener("pointerdown", e => {
  const g = e.target.closest && e.target.closest("#mapView .node"); if (!g || e.button > 0) return;
  const n = lastModel.nodes.find(x => x.id === g.dataset.node); if (!n) return;
  const svg = $("mapSvg"), pt = svg.getBoundingClientRect();
  dragging = { id: n.id, dx: e.clientX - pt.left - n.x, dy: e.clientY - pt.top - n.y, moved: false };
  g.classList.add("drag"); g.setPointerCapture && g.setPointerCapture(e.pointerId);
  e.preventDefault();
});
document.addEventListener("pointermove", e => {
  if (!dragging) return;
  const svg = $("mapSvg"); if (!svg) return;
  const pt = svg.getBoundingClientRect();
  const x = Math.max(0, Math.round((e.clientX - pt.left - dragging.dx) / 8) * 8), y = Math.max(0, Math.round((e.clientY - pt.top - dragging.dy) / 8) * 8);
  spec.map.pos[dragging.id] = { x, y }; dragging.moved = true;
  drawMap();
  const g = $("mapView").querySelector(`[data-node="${CSS.escape(dragging.id)}"]`); if (g) g.classList.add("drag");
});
document.addEventListener("pointerup", () => { if (dragging){ dragging = null; drawMap(); } });
document.addEventListener("keydown", e => {
  const g = e.target.closest && e.target.closest("#mapView .node"); if (!g) return;
  const d = { ArrowLeft: [-8, 0], ArrowRight: [8, 0], ArrowUp: [0, -8], ArrowDown: [0, 8] }[e.key]; if (!d) return;
  e.preventDefault();
  const n = lastModel.nodes.find(x => x.id === g.dataset.node);
  spec.map.pos[n.id] = { x: Math.max(0, n.x + d[0] * (e.shiftKey ? 4 : 1)), y: Math.max(0, n.y + d[1] * (e.shiftKey ? 4 : 1)) };
  drawMap();
});

/* ---------- export ---------- */
function resolvedSvg(){
  const cs = getComputedStyle(document.documentElement);
  let s = mapSvg(lastModel || mapModel());
  s = s.replace(/var\(--([a-zA-Z]+)\)/g, (_, n) => cs.getPropertyValue("--" + n).trim() || "#000");
  s = s.replace(/<g class="node"[^>]*?transform/g, m => m.replace(/ tabindex="0"| role="img"/g, "")).replace(/ aria-label="[^"]*"/g, "");
  s = s.replace('role="group" ', "");
  const bg = cs.getPropertyValue("--paper").trim();
  return s.replace(/(<svg[^>]*>)/, `$1<rect width="100%" height="100%" fill="${bg}"/>`);
}
function exportSvg(){ return `<?xml version="1.0" encoding="UTF-8"?>\n<!-- Network map from Potato Tornado Home Network Planner -->\n` + resolvedSvg(); }
function exportPng(){
  const m = lastModel || mapModel();
  const img = new Image();
  const url = URL.createObjectURL(new Blob([resolvedSvg()], { type: "image/svg+xml" }));
  img.onload = () => {
    const c = document.createElement("canvas"); c.width = m.W * 2; c.height = m.H * 2;
    const ctx = c.getContext("2d"); ctx.scale(2, 2); ctx.drawImage(img, 0, 0);
    URL.revokeObjectURL(url);
    c.toBlob(b => download("network-map.png", b), "image/png");
  };
  img.onerror = () => { URL.revokeObjectURL(url); alert("This browser couldn't draw the PNG. Try SVG instead."); };
  img.src = url;
}
/* DXF R12 (AC1009), the version nearly every CAD program reads. Inches: 100 map pixels = 1 inch. Y is flipped so up is up. */
function exportDxf(){
  const m = lastModel || mapModel();
  const S = 100, X = x => (x / S).toFixed(4), Y = y => ((m.H - y) / S).toFixed(4);
  const ascii = s => String(s).replace(/[·–—]/g, "-").replace(/…/g, "...").replace(/[^\x20-\x7E]/g, "?");
  const out = [];
  const g = (code, val) => out.push(String(code), String(val));
  const layers = [["PT_BOXES", 7], ["PT_LINKS_TRUNK", 7], ["PT_LINKS_ACCESS", 5], ["PT_LINKS_MESH", 8], ["PT_LINKS_OTHER", 1], ["PT_LABELS", 7]];
  g(0, "SECTION"); g(2, "HEADER"); g(9, "$ACADVER"); g(1, "AC1009");
  g(9, "$EXTMIN"); g(10, 0); g(20, 0); g(30, 0); g(9, "$EXTMAX"); g(10, X(m.W)); g(20, (m.H / S).toFixed(4)); g(30, 0); g(0, "ENDSEC");
  g(0, "SECTION"); g(2, "TABLES");
  g(0, "TABLE"); g(2, "LTYPE"); g(70, 1); g(0, "LTYPE"); g(2, "CONTINUOUS"); g(70, 0); g(3, "Solid line"); g(72, 65); g(73, 0); g(40, 0.0); g(0, "ENDTAB");
  g(0, "TABLE"); g(2, "LAYER"); g(70, layers.length);
  for (const [n, c] of layers){ g(0, "LAYER"); g(2, n); g(70, 0); g(62, c); g(6, "CONTINUOUS"); }
  g(0, "ENDTAB"); g(0, "ENDSEC");
  g(0, "SECTION"); g(2, "ENTITIES");
  const line = (layer, x1, y1, x2, y2) => { g(0, "LINE"); g(8, layer); g(10, X(x1)); g(20, Y(y1)); g(30, 0); g(11, X(x2)); g(21, Y(y2)); g(31, 0); };
  const text = (layer, x, y, h, s, center) => {
    g(0, "TEXT"); g(8, layer); g(10, X(x)); g(20, Y(y)); g(30, 0); g(40, (h / S).toFixed(4)); g(1, ascii(s));
    if (center){ g(72, 1); g(11, X(x)); g(21, Y(y)); g(31, 0); }
  };
  for (const n of m.nodes){
    const x0 = n.x, y0 = n.y, x1 = n.x + NODE_W, y1 = n.y + NODE_H;
    line("PT_BOXES", x0, y0, x1, y0); line("PT_BOXES", x1, y0, x1, y1); line("PT_BOXES", x1, y1, x0, y1); line("PT_BOXES", x0, y1, x0, y0);
    const three = n.tag || n.meta;
    text("PT_LABELS", n.x + NODE_W / 2, n.y + (three ? 22 : 28), 14, n.title, true);
    text("PT_LABELS", n.x + NODE_W / 2, n.y + (three ? 40 : 48), 11, n.sub, true);
    if (three) text("PT_LABELS", n.x + NODE_W / 2, n.y + 58, 10, n.tag || n.meta, true);
  }
  for (const e of m.edges){
    const layer = e.style === "trunk" || e.style === "wan" ? "PT_LINKS_TRUNK" : e.style === "access" ? "PT_LINKS_ACCESS" : e.style === "mesh" ? "PT_LINKS_MESH" : "PT_LINKS_OTHER";
    for (let k = 0; k < e.pts.length - 1; k++) if (e.pts[k][0] !== e.pts[k + 1][0] || e.pts[k][1] !== e.pts[k + 1][1]) line(layer, e.pts[k][0], e.pts[k][1], e.pts[k + 1][0], e.pts[k + 1][1]);
    if (e.label) text("PT_LABELS", e.lx, e.ly, 11, e.label, false);
  }
  g(0, "ENDSEC"); g(0, "EOF");
  return out.join("\r\n") + "\r\n";
}

renderAll();
route();
