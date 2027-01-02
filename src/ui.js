"use strict";
let spec = normalize(defaultSpec());
let activeTab = "summary";
let lastOut = null;
let baseline = null;   // { name, spec }: the plan "What changed" compares with. Memory only: it holds passwords.
const expanded = new Set();   // lists the user opened with their bar: "ports", "leases", "sw:<name>"
const touched = new Set();    // rows changed or added since the page opened: they stay visible even if nothing is plugged in
const reads = {};   // pasted device output and parse results, per target ("router", "ap:0", "sw:1"); never saved

const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

/* bring an older or hand-edited plan up to the current shape */
function normalize(s){
  const d = defaultSpec();
  s.router = Object.assign({ model: "glinet,gl-mt6000", read: null, customLan: "", customWan: "wan" }, s.router || {});
  s.switches = Array.isArray(s.switches) ? s.switches : [];
  s.map = s.map && typeof s.map === "object" ? s.map : {};
  s.map.pos = s.map.pos || {}; s.map.bends = s.map.bends || {};
  s.map.planned = Array.isArray(s.map.planned) ? s.map.planned : [];
  s.map.notes = Array.isArray(s.map.notes) ? s.map.notes : [];
  s.others = s.others && Array.isArray(s.others.items) ? s.others : { on: false, items: [] };
  for (const o of s.others.items){ if (!o.link) o.link = { to: "", port: "" }; if (!("vlan" in o)) o.vlan = null; }
  for (const ap of s.aps || []){
    if (!ap.uplink) ap.uplink = "wired";
    if (!ap.meshVlan) ap.meshVlan = 20;
    if (!ap.model) ap.model = "zyxel,nwa50ax-pro";
    if (!("read" in ap)) ap.read = null;
    if (!ap.link) ap.link = { to: "", port: "" };
  }
  for (const l of s.leases || []) if (!l.link) l.link = { to: "", port: "" };
  for (const sw of s.switches){
    if (!sw.link) sw.link = { to: "", port: "" };
    if (!Array.isArray(sw.ports)) sw.ports = [];
    if (!("read" in sw)) sw.read = null;
  }
  s.forwards = (Array.isArray(s.forwards) ? s.forwards : []).map(f => Object.assign({ on: false, name: "", proto: "tcp", port: "", to: "", ip: "", toPort: "", from: "" }, f));
  const vpnOn = vpnOf(s).on || (!("on" in (s.proton || {})) && (s.vlans || []).some(v => v.internet === "proton"));
  s.proton = Object.assign({ conf: "", bypass: "" }, s.proton || {}, { on: vpnOn });
  if (!REVERT_CHOICES.some(([v]) => v === String(s.revert))) s.revert = "default";
  if (!s.meshKey) s.meshKey = d.meshKey;
  if (!s.meshId) s.meshId = d.meshId;
  s.version = 4;
  return s;
}

/* ---------- small form helpers ---------- */
function getPath(o, path){ return path.split(".").reduce((x, k) => x == null ? x : x[k], o); }
function setPath(o, path, val){
  const ks = path.split("."); let x = o;
  for (let i = 0; i < ks.length - 1; i++) x = x[ks[i]];
  x[ks[ks.length - 1]] = val;
}
function inp(path, type = "text", attrs = ""){
  const v = getPath(spec, path);
  return `<input type="${type === "int" ? "number" : type}" data-k="${path}" data-t="${type}" value="${esc(v)}" ${attrs}>`;
}
function chk(path, label, info, attrs = ""){
  return `<label class="c"><input type="checkbox" data-k="${path}" data-t="bool" ${getPath(spec, path) ? "checked" : ""} ${attrs}>${label}</label>${info ? " " + ib(info) : ""}`;
}
function sel(path, opts, type = "text", attrs = ""){
  const v = getPath(spec, path);
  return `<select data-k="${path}" data-t="${type}" ${attrs}>` + opts.map(o => {
    const [val, lab] = Array.isArray(o) ? o : [o, o];
    return `<option value="${esc(val)}" ${String(val) === String(v) ? "selected" : ""}>${esc(lab)}</option>`;
  }).join("") + "</select>";
}
const F = (label, html, info, cls = "") => `<label class="f ${cls}"><span class="lab">${label}${info ? " " + ib(info, label) : ""}</span>${html}</label>`;
const vlanOpts = () => spec.vlans.map(v => [v.id, `${v.id} · ${v.name}`]);
const vlanNameOpts = () => spec.vlans.map(v => [v.name, `${v.name} (${v.id})`]);
const vlanById = id => spec.vlans.find(v => v.id === id);
const lanVlanId = () => (spec.vlans.find(v => v.name === "lan") || spec.vlans[0] || { id: 20 }).id;
const CH5 = [36,40,44,48,52,56,60,64,100,104,108,112,116,120,124,128,132,136,140,144,149,153,157,161,165];

function usedHosts(vlanId){
  const u = new Set([1]);
  for (const a of spec.aps) if (apVlanId(spec, a) === vlanId) u.add(a.host);
  if (vlanId === spec.mgmtVlan) for (const s of spec.switches) if (isManaged(s)) u.add(s.host);
  for (const l of spec.leases) if (l.vlan === vlanId) u.add(l.host);
  for (const p of splitList(spec.piholes)) if (p.startsWith(`${spec.prefix}.${vlanId}.`)) u.add(+p.split(".")[3]);
  return u;
}
function nextHost(vlanId, from = 2){
  const v = vlanById(vlanId), u = usedHosts(vlanId);
  for (let h = from; h < 255; h++){
    if (u.has(h)) continue;
    if (v && v.dhcp && h >= v.poolStart && h <= v.poolEnd) continue;
    return h;
  }
  return 254;
}
function allNames(){ return new Set(["router", "modem", ...spec.aps.map(a => a.name), ...spec.switches.map(s => s.name), ...spec.leases.map(l => l.name), ...spec.others.items.map(o => o.name)]); }
function uniqueName(base){
  const names = allNames();
  let n = 1; while (names.has(`${base}-${n}`)) n++;
  return `${base}-${n}`;
}
/* ports a thing can plug into, for the "Plugged into" pickers */
function portChoices(to){
  if (to === "router") return spec.ports.map(p => [p.name, `${p.name} · ${p.mode === "trunk" ? "trunk" : p.mode === "unused" ? "unused" : "VLAN " + p.vlan}`]);
  const sw = spec.switches.find(s => s.name === to);
  if (sw && isManaged(sw)) return sw.ports.map(p => [p.name, `port ${p.name} · ${p.mode === "trunk" ? "trunk" : p.mode === "unused" ? "unused" : "VLAN " + p.vlan}`]);
  return [];
}
function linkTargets(selfName, wifi){
  const t = [["", "Not set"], ["router", "router"]].concat(spec.switches.filter(s => s.name !== selfName).map(s => [s.name, s.name + (isManaged(s) ? "" : " (unmanaged)")]));
  if (wifi) t.push([WIFI, "Wi-Fi"], [WIFI_ROAM, "Wi-Fi (roams between APs)"], ...spec.aps.filter(a => a.enabled).map(a => [WIFI_AP + a.name, "Wi-Fi via " + a.name]));
  return t;
}
function linkFields(path, selfName, wifi){
  const link = getPath(spec, path);
  const targets = linkTargets(selfName, wifi);
  if (link.to && !targets.some(([v]) => v === link.to)) targets.push([link.to, link.to + " (missing)"]);
  const pc = portChoices(link.to);
  const portHtml = link.to && pc.length ? sel(path + ".port", pc, "text", 'data-rerender="1"')
    : `<select disabled><option>${isWifiLink(link.to) ? "wireless" : link.to ? "any port" : "—"}</option></select>`;
  return `<div class="pw">${sel(path + ".to", targets, "text", 'data-rerender="1" aria-label="Plugged into device"')}${portHtml.replace("<select ", '<select aria-label="Port" ')}</div>`;
}
function whoIsOn(to, port){
  const out = [];
  for (const a of spec.aps) if (a.enabled && !isMesh(a) && a.link && a.link.to === to && a.link.port === port) out.push(a.name);
  for (const s of spec.switches) if (s.link && s.link.to === to && s.link.port === port) out.push(s.name);
  for (const l of spec.leases) if (l.link && l.link.to === to && l.link.port === port) out.push(l.name);
  if (spec.others.on) for (const o of spec.others.items) if (o.link && o.link.to === to && o.link.port === port) out.push(o.name);
  return out;
}

/* ---------- short lists ----------
   Long lists show what's in use; the rest waits behind a bar. Hidden rows are part of the plan like any other. */
function moreBar(key, text){
  const on = expanded.has(key);
  return text || on ? `<button type="button" class="more" data-act="expand" data-key="${esc(key)}" aria-expanded="${on}"><span aria-hidden="true">${on ? "▴" : "▾"}</span> ${on ? "Show fewer" : text}</button>` : "";
}
const isQuietPort = (p, dev, uplink) => p.name !== uplink && !whoIsOn(dev, p.name).length && !touched.has(`port:${dev}:${p.name}`) && (p.mode === "unused" || (p.mode === "access" && p.vlan === lanVlanId()));
function quietText(list){
  const off = list.filter(p => p.mode === "unused").length, on = list.length - off;
  if (!list.length) return "";
  const where = on ? `on your primary network (VLAN ${lanVlanId()})` : "";
  return `${list.length} more port${list.length > 1 ? "s" : ""}: ${!off ? (list.length > 1 ? "all " : "") + where : !on ? "unused" : `${on} ${where}, ${off} unused`}`;
}
/* reservations worth suggesting in a new plan. Not part of the plan until something is filled in. */
function leaseSuggestions(){
  const srv = (spec.vlans.find(v => v.name === "servers") || {}).id || lanVlanId(), names = allNames();
  const ph = splitList(spec.piholes)[0] || "", phV = spec.vlans.find(v => ph.startsWith(`${spec.prefix}.${v.id}.`));
  return [["pihole", phV ? phV.id : srv, phV ? +ph.split(".")[3] : 53], ["nas", srv, 20], ["server", srv, 10], ["printer", lanVlanId(), 30]]
    .filter(([n]) => !names.has(n))
    .map(([name, vlan, host]) => ({ name, vlan, host: name !== "pihole" && usedHosts(vlan).has(host) ? nextHost(vlan, host) : host }));
}
const isSetUpLease = l => !!(l.mac || (l.link && l.link.to) || touched.has("lease:" + l.name) || spec.forwards.some(f => f.to === l.name) || splitList(spec.piholes).includes(`${spec.prefix}.${l.vlan}.${l.host}`));

/* ---------- sections ---------- */
function renderStart(){
  $("secStart").innerHTML = `<h2>Start here ${ib("start")}</h2>
    <p class="help" style="margin-bottom:10px">Plan your network from top to bottom: hardware, the map, then networks and ports. The checks at the bottom catch mistakes as you type. When there are no errors, download one script per device and the runbook, and follow the runbook in order.</p>
    <p class="help" style="margin:0">Everything stays on this computer. The exported plan and the scripts contain your Wi-Fi passwords and any VPN key, so keep them in a password manager or an encrypted folder. <a href="#guide-start">New here? Read the guide</a>.</p>`;
}

function readBox(target, title){
  const r = reads[target] || {};
  const res = r.result;
  let found = "";
  if (res){
    found = res.ok
      ? `<div class="found" role="status"><b>Found: ${esc(res.model || res.board)}${res.release ? " on OpenWrt " + esc(res.release) : ""}</b><br>
          Board <span class="mono">${esc(res.board)}</span> · LAN <span class="mono">${esc(res.lan.join(" "))}</span>${res.wan ? ` · WAN <span class="mono">${esc(res.wan)}</span>` : ""}${res.bands.length ? " · radios " + esc(res.bands.join(", ")) : ""}<br>
          ${res.preset ? `Matches the preset ${esc(res.preset.name)}${res.preset.tested ? " (tested on hardware)" : ""}.` : "No preset matches. That's fine: the ports above are all the planner needs."}</div>
          <div><button type="button" class="primary small" data-act="useRead" data-target="${target}">Use these ports</button></div>`
      : `<div class="found bad" role="status">Couldn't find a board name and LAN ports in that text. Paste everything the command printed, both blocks.</div>`;
  }
  return `<div class="readbox">
    <b>${title} ${ib("readDevice")}</b>
    <span class="muted" style="font-size:13px">1. Connect to the device (fresh OpenWrt is at 192.168.1.1). 2. Run this read-only command. 3. Paste everything it prints.</span>
    <div class="cmd"><code>ssh root@192.168.1.1 "ubus call system board; cat /etc/board.json"</code><button type="button" class="small" data-copytext='ssh root@192.168.1.1 "ubus call system board; cat /etc/board.json"'>Copy</button></div>
    <textarea data-read="${target}" aria-label="Paste the device output here" placeholder='{ "board_name": "...", ... }'>${esc(r.text || "")}</textarea>
    <div><button type="button" class="small" data-act="readDevice" data-target="${target}">Read it</button></div>
    ${found}</div>`;
}

function modelPanel(dev, path, role){
  const d = deviceInfo(dev, role);
  const p = presetById(dev.model);
  const chips = (d.wan ? `<span class="tag wan">WAN ${esc(d.wan)}</span>` : "") + d.lan.map(x => `<span class="tag">${esc(x)}</span>`).join("");
  const bands = p ? p.bands : (dev.read && dev.read.bands) || [];
  return `<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:8px">
      ${d.tested ? `<span class="badge ok">Tested on hardware</span>` : `<span class="badge warn">Not yet tested</span>`} ${ib("tested")}
      ${chips}${bands.map(b => `<span class="tag">${esc(b)}</span>`).join("")}
      ${p && p.wiki ? `<a href="${esc(p.wiki)}" target="_blank" rel="noopener noreferrer">OpenWrt wiki page</a>` : ""}
    </div>
    ${p && p.note ? `<p class="help" style="margin:6px 0 0">${esc(p.note)}</p>` : ""}
    ${dev.model === "read" && dev.read ? `<p class="help" style="margin:6px 0 0">Using the ports read from <span class="mono">${esc(dev.read.board)}</span>. Paste again below to update.</p>` : ""}`;
}

function renderHardware(){
  const r = spec.router;
  const routerOpts = PRESETS.filter(p => p.role === "router").map(p => [p.id, p.name + (p.tested ? " · tested" : "")]).concat([["read", "Read from device"], ["custom", "Custom: type the ports"]]);
  const apOpts = PRESETS.filter(p => p.role === "ap").map(p => [p.id, p.name + (p.tested ? " · tested" : "")]).concat([["read", "Read from device"], ["custom", "Custom: type the port"]]);
  const mg = vlanById(spec.mgmtVlan);

  const routerHtml = `<div class="sub"><h3>Router ${ib("routerModel")}</h3>
    <div class="grid">${F("Model", sel("router.model", routerOpts, "text", 'data-rerender="1"'), "routerModel", "span2")}
    ${r.model === "custom" ? F("LAN ports", inp("router.customLan", "text", 'data-rerender="1" class="mono"'), "customLan", "span2") + F("WAN port", inp("router.customWan", "text", 'data-rerender="1" class="mono"'), "customWan") : ""}</div>
    ${modelPanel(r, "router", "router")}
    ${r.model === "read" ? readBox("router", "Read the router's ports") : ""}</div>`;

  const swHtml = spec.switches.map((sw, i) => {
    const p = `switches.${i}`;
    const feed = sw.link && sw.link.to ? portCarries(spec, sw.link.to, sw.link.port) : null;
    let body = `<div class="grid">
      ${F("Name", inp(p + ".name", "text", 'data-rerender="1"'), "apName")}
      ${F("Type", sel(p + ".type", Object.entries(SWITCH_TYPES), "text", 'data-rerender="1"'), "swType", "span2")}
      ${isManaged(sw) ? F("Address", `<div class="pw">${inp(p + ".host", "int", 'min="2" max="254" data-rerender="1"')}<span class="mono muted" style="align-self:center;white-space:nowrap">${esc(spec.prefix)}.${esc(spec.mgmtVlan)}.${esc(sw.host)}</span></div>`, "swHost") : ""}
      ${F("Plugged into", linkFields(p + ".link", sw.name), "link", "span2")}
      ${isManaged(sw) ? F("Uplink port", sel(p + ".uplinkPort", sw.ports.map(x => [x.name, x.name]), "text", 'data-rerender="1"'), "swUplink") : ""}
      ${sw.type === "managed-web" ? F("Number of ports", `<input type="number" min="1" max="52" value="${sw.ports.length}" data-swcount="${i}">`, "swCount") : ""}
      ${sw.type === "managed-openwrt" ? F("Model", sel(p + ".model", [["custom", "Custom: type the ports"], ["read", "Read from device"]], "text", 'data-rerender="1"'), "apModel") : ""}
      ${sw.type === "managed-openwrt" && sw.model !== "read" ? F("Port names", inp(p + ".customLan", "text", `data-rerender="1" data-swports="${i}" class="mono"`), "customLan", "span2") : ""}
    </div>`;
    if (!isManaged(sw)){
      body += `<p class="help" style="margin:10px 0 0">${feed && feed.vlan ? `Everything plugged into ${esc(sw.name)} lands on VLAN ${feed.vlan} (${esc((vlanById(feed.vlan) || {}).name || "?")})${feed.mode === "trunk" ? ", and the tagged networks from the trunk pass through to every port" : ""}.` : "Connect it to a port to see which network it carries."} An unmanaged switch can't give its ports different networks.</p>`;
    } else {
      if (sw.type === "managed-openwrt"){
        body += modelPanel(sw, p, "switch");
        if (sw.model === "read") body += readBox("sw:" + i, `Read ${esc(sw.name)}'s ports`);
      }
      body += `<div class="tw" style="margin-top:10px"><table class="t"><thead><tr><th scope="col" style="width:22%">Port ${ib("swPorts")}</th><th scope="col" style="width:26%">Mode</th><th scope="col" style="width:26%">VLAN (untagged)</th><th scope="col" style="width:26%">Plugged in</th></tr></thead><tbody>
        ${sw.ports.map((x, j) => !expanded.has("sw:" + sw.name) && isQuietPort(x, sw.name, sw.uplinkPort) ? "" : `<tr><th scope="row">${sw.type === "managed-web" ? inp(`${p}.ports.${j}.name`, "text", 'data-rerender="1" class="mono" aria-label="Port name"') : `<span class="mono">${esc(x.name)}</span>`}${x.name === sw.uplinkPort ? ' <span class="badge ok">uplink</span>' : ""}</th>
          <td>${sel(`${p}.ports.${j}.mode`, [["access", "Access"], ["trunk", "Trunk"], ["unused", "Unused"]], "text", 'data-rerender="1" aria-label="Mode"')}</td>
          <td>${sel(`${p}.ports.${j}.vlan`, vlanOpts(), "int", 'data-rerender="1" aria-label="VLAN"')}</td>
          <td class="ip">${esc(whoIsOn(sw.name, x.name).join(", ")) || "—"}</td></tr>`).join("")}
        </tbody></table></div>${moreBar("sw:" + sw.name, quietText(sw.ports.filter(x => isQuietPort(x, sw.name, sw.uplinkPort))))}`;
    }
    return `<div class="item" style="border-left-style:${isManaged(sw) ? "solid" : "dashed"}"><div class="top"><b>${esc(sw.name)}</b><span class="muted">${esc(SWITCH_TYPES[sw.type] || "")}</span><span class="sp"></span><button type="button" class="small del" data-act="delSwitch" data-i="${i}">Remove</button></div>${body}</div>`;
  }).join("");

  const apHtml = spec.aps.map((a, i) => {
    const p = `aps.${i}`;
    const d = deviceInfo(a, "ap");
    const portField = a.model === "custom" || !d.lan.length ? inp(p + ".port", "text", 'class="mono"') : sel(p + ".port", d.lan.map(x => [x, x]));
    return `<div class="item"><div class="top"><b>${esc(a.name)}</b>
        ${d.tested ? `<span class="badge ok">Tested</span>` : `<span class="badge warn">Not yet tested</span>`}
        <span class="mono muted">${esc(spec.prefix)}.${esc(apVlanId(spec, a))}.${esc(a.host)}${isMesh(a) ? " (mesh)" : ""}</span>
        <span class="sp"></span>${chk(p + ".enabled", "On", "apOn", 'data-rerender="1"')}<button type="button" class="small del" data-act="delAp" data-i="${i}" aria-label="Remove ${esc(a.name)}">Remove</button></div>
      <div class="grid">
        ${F("Name", inp(p + ".name", "text", 'data-rerender="1"'), "apName")}
        ${F("Model", sel(p + ".model", apOpts, "text", 'data-rerender="1"'), "apModel", "span2")}
        ${F("Host number", inp(p + ".host", "int", 'min="2" max="254" data-rerender="1"'), "apHost")}
        ${F("Port", portField, "apPort")}
        ${F("Uplink", sel(p + ".uplink", [["wired", "Wired"], ["mesh", "Mesh (no cable yet)"]], "text", 'data-rerender="1"'), "apUplink")}
        ${isMesh(a) ? F("Mesh carries", sel(p + ".meshVlan", vlanOpts(), "int", 'data-rerender="1"'), "apMeshVlan") : F("Plugged into", linkFields(p + ".link", a.name), "link", "span2")}
        ${F("2.4 GHz channel", sel(p + ".ch2", [1, 6, 11], "int"), "apCh")}
        ${F("5 GHz channel", isMesh(a) ? `<select disabled><option>${esc(spec.routerRadio.ch5)} (follows router)</option></select>` : sel(p + ".ch5", CH5, "int"), "apCh")}
      </div>
      ${isMesh(a) ? "" : `<div class="checks">${chk(p + ".mgmtTagged", "Mgmt tagged", "apMgmtTagged")}</div>`}
      ${a.model === "read" ? readBox("ap:" + i, `Read ${esc(a.name)}'s ports`) : ""}
    </div>`;
  }).join("");

  $("secHardware").innerHTML = `<div class="row-head"><h2>Hardware ${ib("hardware")}</h2><div style="display:flex;gap:6px;align-items:center"><button type="button" class="small" data-act="openReport">Report a tested device</button>${ib("report")}</div></div>
    <p class="help">Pick each device from the list, or read it straight from the device. The ports, the map, the checks and the runbook all follow what you set here.</p>
    ${routerHtml}
    <div class="sub"><div class="row-head"><h3>Switches ${ib("switches")}</h3><div style="display:flex;gap:8px;flex-wrap:wrap"><button type="button" class="small" data-act="addSwitch" data-type="managed-web">+ Managed switch</button><button type="button" class="small" data-act="addSwitch" data-type="unmanaged">+ Unmanaged switch</button></div></div>
      ${swHtml || `<p class="help" style="margin:0">No switches yet. Add one here or from the map.</p>`}</div>
    <div class="sub"><div class="row-head"><h3>Access points ${ib("aps")}</h3><button type="button" class="primary small" data-act="addAp">+ Add access point</button></div>
      <p class="help" style="margin-top:0">Management addresses are on VLAN ${esc(spec.mgmtVlan)}${mg && mg.dhcp ? ` (pool .${mg.poolStart}–.${mg.poolEnd}: keep APs outside it)` : ""}. Turned-off APs get no script.</p>
      ${apHtml || `<p class="help">No access points. The router's own Wi-Fi serves everything.</p>`}</div>`;
}

function renderGeneral(){
  $("secGeneral").innerHTML = `<h2>General ${ib("general")}</h2>
    <p class="help">Addresses are <span class="mono">${esc(spec.prefix)}.&lt;VLAN&gt;.&lt;host&gt;</span>. The router is .1 on every VLAN. Write VLAN 5 as <span class="mono">${esc(spec.prefix)}.5.x</span>, not <span class="mono">.05</span>.</p>
    <div class="grid">
      ${F("Router hostname", inp("hostname"), "hostname")}
      ${F("Address prefix", inp("prefix", "text", 'data-rerender="1"'), "prefix")}
      ${F("Local domain", inp("domain"), "domain")}
      ${F("Wi-Fi country", inp("country"), "country")}
      ${F("Time zone name", inp("zonename"), "zonename")}
      ${F("Time zone rule", inp("tz"), "tz")}
      ${F("Pi-hole addresses", inp("piholes"), "piholes")}
      ${F("Router's upstream DNS", inp("wanDns"), "wanDns")}
      ${F("Router admin also from", inp("adminFrom"), "adminFrom")}
      ${F("AP management VLAN", sel("mgmtVlan", vlanOpts(), "int", 'data-rerender="1"'), "mgmtVlan")}
      ${F("802.11r mobility domain", `<div class="pw">${inp("mobilityDomain")}<button type="button" class="small" data-act="regenMd">New</button></div>`, "mobilityDomain")}
      ${F("Mesh password", `<div class="pw">${inp("meshKey", "password")}<button type="button" class="small" data-act="showPw">Show</button></div>`, "meshKey")}
    </div>
    <div class="checks">
      ${chk("benchMode", "<b>Bench mode</b>: hand out the router as DNS until the Pi-holes move", "benchMode")}
      ${chk("disableIPv6", "IPv6 off", "disableIPv6")}
      ${chk("ntpServer", "Router serves time (NTP)", "ntpServer")}
      ${chk("piholeLookups", "Pi-holes may ask the router for local names", "piholeLookups")}
    </div>
    <div class="sub"><h3>Router's own Wi-Fi ${ib("routerRadio")}</h3>
      <div class="checks" style="margin-top:0">${chk("routerRadio.on", "Router's Wi-Fi on", "", 'data-rerender="1"')}</div>
      <div class="grid">
        ${F("2.4 GHz channel", sel("routerRadio.ch2", [1, 6, 11, 2, 3, 4, 5, 7, 8, 9, 10], "int"), "apCh")}
        ${F("5 GHz channel", sel("routerRadio.ch5", CH5, "int", 'data-rerender="1"'), "apCh")}
        ${F("2.4 GHz width (all radios)", sel("routerRadio.w2", ["HE20", "HE40"]), "width")}
        ${F("5 GHz width (all radios)", sel("routerRadio.w5", ["HE20", "HE40", "HE80", "HE160"]), "width")}
      </div></div>`;
}

/* a VLAN's name or description: empty with a grey suggestion until something is typed */
function sugInp(v, p, key, attrs = ""){
  const s = v.sug || {}, on = !!s[key + "On"];
  return `<input type="text" data-k="${p}.${key}" data-t="text" value="${on ? "" : esc(v[key])}" placeholder="${esc(s[key] || (key === "label" ? "What it's for" : ""))}" ${attrs}>`;
}
function renderVlans(){
  const next = nextVlanPreset(spec);
  const secOpts = [["sae-mixed", "WPA2/WPA3 transition"], ["psk2", "WPA2 only"], ["sae", "WPA3 only"]];
  const cards = spec.vlans.map((v, i) => {
    const p = `vlans.${i}`;
    const others = spec.vlans.filter(o => o !== v);
    return `<div class="item" style="border-left-color:${vlanColor(v.id)}">
      <div class="top"><span class="vsw" style="background:${vlanColor(v.id)}"></span><b>VLAN ${esc(v.id)} · ${esc(v.name)}</b>
        <span class="mono muted">${esc(spec.prefix)}.${esc(v.id)}.0/24 · gateway .1</span>
        <span class="sp"></span><button type="button" class="small del" data-act="delVlan" data-i="${i}">Remove</button></div>
      <div class="grid">
        ${F("VLAN ID", inp(p + ".id", "int", 'min="2" max="254" data-rerender="1"'), "vlanId")}
        ${F("Name (zone)", sugInp(v, p, "name", 'data-rerender="1"'), "vlanName")}
        ${F("Description", sugInp(v, p, "label"), "vlanLabel", "span2")}
        ${F("Internet", sel(p + ".internet", [["wan", "Direct"], ["proton", "Through VPN"], ["none", "None"]]), "internet")}
        ${F("DNS handed out", sel(p + ".dns", [["pihole", "Pi-holes"], ["none", "Router default"]]), "dns")}
      </div>
      <div class="checks">
        ${chk(p + ".admin", "Can open router admin", "admin")}
        ${chk(p + ".blockDns", "Block outside DNS (53/853)", "blockDns")}
        ${chk(p + ".dhcp", "DHCP", "dhcp")}
      </div>
      <div class="grid">
        ${F("Pool start", inp(p + ".poolStart", "int", 'min="2" max="254"'), "pool")}
        ${F("Pool end", inp(p + ".poolEnd", "int", 'min="2" max="254"'), "pool")}
        ${F("Lease time", inp(p + ".lease"), "lease")}
      </div>
      <div class="reach" style="margin-top:10px"><span class="muted">Can reach ${ib("reach")}</span>
        ${others.map(o => `<label class="c"><input type="checkbox" data-reach="${i}" value="${esc(o.name)}" ${v.reach.includes(o.name) ? "checked" : ""}>${esc(o.name)}</label>`).join("") || "<i>—</i>"}
      </div>
      <div class="grid" style="margin-top:10px">
        ${F("SSID (blank = no Wi-Fi)", inp(p + ".ssid"), "ssid")}
        ${F("Wi-Fi password", `<div class="pw">${inp(p + ".psk", "password")}<button type="button" class="small" data-act="showPw">Show</button><button type="button" class="small" data-act="genPw" data-i="${i}">New</button></div>`, "psk", "span2")}
        ${F("Security", sel(p + ".sec", secOpts), "sec")}
        ${F("Bands", sel(p + ".bands", [["both", "2.4 + 5 GHz"], ["2g", "2.4 GHz only"], ["5g", "5 GHz only"]]), "bands")}
      </div>
      <div class="checks">
        ${chk(p + ".wifiOn", "Wi-Fi on", "wifiOn")}
        ${chk(p + ".isolate", "Client isolation", "isolate")}
        ${chk(p + ".roaming", "Fast roaming (802.11r/k/v)", "roaming")}
      </div>
    </div>`;
  }).join("");
  $("secVlans").innerHTML = `<h2>VLANs and Wi-Fi ${ib("vlans")}</h2>
    <p class="help">One VLAN must be named <span class="mono">lan</span>: it becomes your primary network. Leave the SSID blank for wired-only networks. Grey names and descriptions are suggestions: leave them as they are to use them, or type your own. Each colour matches the network map.</p>
    ${cards}<button type="button" data-act="addVlan">+ Add VLAN${next ? ` <span class="muted">next: ${esc(next.title)}</span>` : ""}</button> ${ib("addVlan")}`;
}

function renderPorts(){
  const rI = deviceInfo(spec.router, "router"), all = expanded.has("ports");
  const quiet = spec.ports.filter(p => isQuietPort(p, "router"));
  $("secPorts").innerHTML = `<h2>Router ports ${ib("ports")}</h2>
    <p class="help">The ports come from the router in Hardware (${esc(rI.name)}${rI.wan ? `, WAN on <span class="mono">${esc(rI.wan)}</span>` : ""}). Make sure the port you'll plug your PC into after the reboot is an access port on a VLAN that can open router admin.</p>
    ${!all && quiet.length === spec.ports.length ? `<p class="help">Nothing is plugged in yet.</p>` : `<div class="tw"><table class="t"><thead><tr><th scope="col" style="width:16%">Port ${ib("portName")}</th><th scope="col" style="width:24%">Mode ${ib("portMode")}</th><th scope="col" style="width:26%">VLAN (untagged) ${ib("portVlan")}</th><th scope="col" style="width:34%">Plugged in ${ib("pluggedIn")}</th></tr></thead><tbody>
    ${spec.ports.map((p, i) => !all && quiet.includes(p) ? "" : `<tr><th scope="row" class="mono">${esc(p.name)}</th>
      <td>${sel(`ports.${i}.mode`, [["access", "Access"], ["trunk", "Trunk"], ["unused", "Unused"]], "text", 'data-rerender="1" aria-label="Mode"')}</td>
      <td>${sel(`ports.${i}.vlan`, vlanOpts(), "int", 'data-rerender="1" aria-label="VLAN"')}</td>
      <td class="ip">${esc(whoIsOn("router", p.name).join(", ")) || "—"}</td></tr>`).join("")}
    </tbody></table></div>`}${moreBar("ports", quietText(quiet))}`;
}

function renderLeases(){
  const all = expanded.has("leases");
  const waiting = spec.leases.filter(l => !isSetUpLease(l)), sugAll = spec.leases.length < 2 || all ? leaseSuggestions() : [];
  const sug = all ? sugAll : sugAll.slice(0, Math.max(0, 2 - spec.leases.length)), sugMore = sugAll.slice(sug.length);
  const bar = [waiting.length ? `${waiting.length} more without a MAC: ${waiting.map(l => esc(l.name)).join(", ")}` : "", sugMore.length ? `${sugMore.length} more suggestion${sugMore.length > 1 ? "s" : ""}: ${sugMore.map(x => x.name).join(", ")}` : ""].filter(Boolean).join(" · ");
  $("secLeases").innerHTML = `<h2>DHCP reservations ${ib("leases")}</h2>
    <p class="help">Matched by MAC, so the device doesn't need to be connected yet. Rows without a MAC are skipped until you fill one in. Devices with a "Plugged into" setting, wired or Wi-Fi, show on the map.${sug.length ? " Grey rows are suggestions: type a MAC or press Add to use one." : ""}</p>
    <div class="tw"><table class="t" style="min-width:900px"><thead><tr><th scope="col" style="width:16%">Name ${ib("leaseName")}</th><th scope="col" style="width:19%">MAC ${ib("leaseMac")}</th><th scope="col" style="width:15%">VLAN ${ib("leaseVlan")}</th><th scope="col" style="width:9%">Host ${ib("leaseHost")}</th><th scope="col" style="width:12%">Address</th><th scope="col" style="width:24%">Plugged into ${ib("link")}</th><th scope="col" style="width:5%"><span class="muted">Remove</span></th></tr></thead><tbody>
    ${spec.leases.map((l, i) => !all && waiting.includes(l) ? "" : `<tr>
      <td>${inp(`leases.${i}.name`, "text", 'data-rerender="1" aria-label="Name"')}</td>
      <td>${inp(`leases.${i}.mac`, "text", 'placeholder="aa:bb:cc:dd:ee:ff" class="mono" aria-label="MAC address"')}</td>
      <td>${sel(`leases.${i}.vlan`, vlanOpts(), "int", 'data-rerender="1" aria-label="VLAN"')}</td>
      <td>${inp(`leases.${i}.host`, "int", 'min="2" max="254" data-rerender="1" aria-label="Host number"')}</td>
      <td class="ip">${esc(spec.prefix)}.${esc(l.vlan)}.${esc(l.host)}</td>
      <td>${linkFields(`leases.${i}.link`, "", true)}</td>
      <td><button type="button" class="small del" data-act="delLease" data-i="${i}" aria-label="Remove ${esc(l.name)}">×</button></td></tr>`).join("")}${sug.map(x => `<tr class="ghost">
      <td><input type="text" data-sug="${x.name}" data-f="name" placeholder="${x.name}" aria-label="Name, suggested: ${x.name}"></td>
      <td><input type="text" data-sug="${x.name}" data-f="mac" class="mono" placeholder="aa:bb:cc:dd:ee:ff" aria-label="MAC address for ${x.name}"></td>
      <td>${esc(x.vlan)} · ${esc((vlanById(x.vlan) || {}).name)}</td><td>${esc(x.host)}</td><td class="ip">${esc(spec.prefix)}.${esc(x.vlan)}.${esc(x.host)}</td><td>Suggestion, not in your plan</td>
      <td><button type="button" class="small" data-act="useSug" data-name="${x.name}" aria-label="Add ${x.name}">Add</button></td></tr>`).join("")}
    </tbody></table></div>${moreBar("leases", bar)}<button type="button" class="small" data-act="addLease" style="margin-top:10px">+ Reservation</button>`;
}

function renderOthers(){
  const o = spec.others;
  const notes = spec.map.notes.filter(n => n.inList);
  let body = "";
  if (o.on){
    body = `<div class="tw"><table class="t" style="min-width:980px"><thead><tr><th scope="col" style="width:15%">Name</th><th scope="col" style="width:20%">Type ${ib("otherType")}</th><th scope="col" style="width:14%">Network</th><th scope="col" style="width:24%">Plugged into ${ib("link")}</th><th scope="col" style="width:15%">Note</th><th scope="col" style="width:8%"><span class="muted">Reserve</span> ${ib("reserveOther")}</th><th scope="col" style="width:4%"><span class="muted">Remove</span></th></tr></thead><tbody>
    ${o.items.map((d, i) => `<tr>
      <td>${inp(`others.items.${i}.name`, "text", 'data-rerender="1" aria-label="Name"')}</td>
      <td><div style="display:flex;flex-direction:column;gap:4px">${sel(`others.items.${i}.type`, OTHER_TYPES, "text", 'data-rerender="1" aria-label="Type"')}${d.type === "other" ? inp(`others.items.${i}.custom`, "text", 'placeholder="Your type name" aria-label="Your type name" data-rerender="1"') : ""}</div></td>
      <td>${sel(`others.items.${i}.vlan`, [["", "Not set"]].concat(vlanOpts()), "intOrNull", 'aria-label="Network" data-rerender="1"')}</td>
      <td>${linkFields(`others.items.${i}.link`, "", true)}</td>
      <td>${inp(`others.items.${i}.note`, "text", 'aria-label="Note"')}</td>
      <td><button type="button" class="small" data-act="reserveOther" data-i="${i}" aria-label="Give ${esc(d.name)} a reserved address">Reserve</button></td>
      <td><button type="button" class="small del" data-act="delOther" data-i="${i}" aria-label="Remove ${esc(d.name)}">×</button></td></tr>`).join("")}
    </tbody></table></div>${o.items.length ? "" : `<p class="help">No devices yet.</p>`}<button type="button" class="small" data-act="addOther" style="margin-top:10px">+ Device</button>`;
  }
  const noteList = notes.length ? `<div class="sub"><h3>Note boxes in this list ${ib("noteBox")}</h3><ul style="margin:0;padding-left:20px">${notes.map(n => `<li>${iconHtml(n.icon || "note", 16)} ${esc(n.text.split("\n")[0] || "(empty note)")} <button type="button" class="small" data-act="noteUnlist" data-id="${esc(n.id)}">Remove from list</button></li>`).join("")}</ul></div>` : "";
  $("secOthers").innerHTML = `<h2>Other devices ${ib("others")}</h2>
    <p class="help">PCs, phones, TVs and the like, for the map only. They don't get a reserved address and never go into the scripts. Press Reserve to turn one into a DHCP reservation.</p>
    <div class="checks" style="margin-top:0">${chk("others.on", "<b>Show other devices</b> here and on the map", "", 'data-rerender="1"')}</div>${body}${noteList}`;
}

function renderProton(){
  const pr = parseProton(spec.proton.conf);
  $("secProton").innerHTML = `<h2>VPN for the router ${ib("vpn")}</h2>
    <p class="help">Any WireGuard provider works. VLANs set to "Through VPN" use it, with a kill switch: if the tunnel drops, they get no internet instead of leaking.</p>
    <div class="checks" style="margin-top:0">${chk("proton.on", "<b>Use a VPN on the router</b>", "", 'data-rerender="1"')}</div>
    ${!spec.proton.on ? (spec.proton.conf ? `<p class="help" style="margin:0">Your config is kept while this page is open, in case you turn it back on. It's left out of the scripts and the exported plan.</p>` : "") : `${F("WireGuard config", `<textarea data-k="proton.conf" data-t="text" placeholder="[Interface]&#10;PrivateKey = ...&#10;Address = 10.2.0.2/32&#10;[Peer]&#10;PublicKey = ...&#10;Endpoint = 1.2.3.4:51820">${esc(spec.proton.conf)}</textarea>`, "protonConf")}
    <p class="help" id="protonParsed" style="margin:6px 0 12px">${pr.ok ? `Read: address ${esc(pr.address)} · endpoint ${esc(pr.endpointHost)}:${esc(pr.endpointPort)}` : (spec.proton.conf ? "Couldn't find PrivateKey, Address, PublicKey and Endpoint yet." : "No config pasted yet.")}</p>
    ${F("Devices that skip the VPN (addresses)", inp("proton.bypass", "text", 'placeholder="e.g. 10.10.30.40"'), "protonBypass")}`}`;
}

function renderForwards(){
  const devs = [["", "Type an address"]].concat(spec.leases.map(l => [l.name, l.name]));
  const fw = spec.forwards;
  $("secForwards").innerHTML = `<h2>Port forwards ${ib("forwards")}</h2>
    <p class="help">Let people on the internet reach a service on one of your devices. Each one is a hole in your firewall, so add only what you need. To reach your own things from outside, a VPN such as Tailscale is safer and needs no forward.</p>
    ${fw.length ? `<div class="tw"><table class="t" style="min-width:1060px"><thead><tr><th scope="col" style="width:5%">On</th><th scope="col" style="width:15%">Name ${ib("fwName")}</th><th scope="col" style="width:10%">Protocol ${ib("fwProto")}</th><th scope="col" style="width:13%">Outside port ${ib("fwPort")}</th><th scope="col" style="width:17%">To device ${ib("fwTo")}</th><th scope="col" style="width:13%">Address</th><th scope="col" style="width:10%">Inside port ${ib("fwToPort")}</th><th scope="col" style="width:13%">Only from ${ib("fwFrom")}</th><th scope="col" style="width:4%"><span class="muted">Remove</span></th></tr></thead><tbody>
    ${fw.map((f, i) => {
      const opts = f.to && !devs.some(([v]) => v === f.to) ? devs.concat([[f.to, f.to + " (missing)"]]) : devs;
      return `<tr>
      <td><input type="checkbox" data-k="forwards.${i}.on" data-t="bool" ${f.on ? "checked" : ""} aria-label="Port forward on"></td>
      <td>${inp(`forwards.${i}.name`, "text", 'aria-label="Port forward name" placeholder="e.g. Web server"')}</td>
      <td>${sel(`forwards.${i}.proto`, [["tcp", "TCP"], ["udp", "UDP"], ["both", "Both"]], "text", 'aria-label="Protocol"')}</td>
      <td>${inp(`forwards.${i}.port`, "text", 'class="mono" aria-label="Outside port" placeholder="e.g. 8443"')}</td>
      <td>${sel(`forwards.${i}.to`, opts, "text", 'data-rerender="1" aria-label="To device"')}</td>
      <td class="ip">${f.to ? esc(forwardTarget(spec, f).addr || "?") : inp(`forwards.${i}.ip`, "text", `class="mono" aria-label="Device address" placeholder="${esc(spec.prefix)}.10.20"`)}</td>
      <td>${inp(`forwards.${i}.toPort`, "text", 'class="mono" aria-label="Inside port" placeholder="same"')}</td>
      <td>${inp(`forwards.${i}.from`, "text", 'class="mono" aria-label="Only from" placeholder="anyone"')}</td>
      <td><button type="button" class="small del" data-act="delForward" data-i="${i}" aria-label="Remove port forward ${esc(f.name)}">×</button></td></tr>`; }).join("")}
    </tbody></table></div>` : `<p class="help">No port forwards. Nothing on the internet can start a connection into your network.</p>`}<button type="button" class="small" data-act="addForward" style="margin-top:10px">+ Port forward</button>`;
}
/* a reservation was deleted: switch its forwards off, so they can't end up at whatever gets the address next */
function dropForwards(lease){
  const hit = spec.forwards.filter(f => f.to === lease.name);
  for (const f of hit){ f.on = false; f.ip = `${spec.prefix}.${lease.vlan}.${lease.host}`; f.to = ""; }
  if (hit.length) toast(`Turned off ${hit.length === 1 ? `port forward "${hit[0].name}"` : hit.length + " port forwards"}: ${lease.name} was removed.`);
}

function renderRules(){
  $("secRules").innerHTML = `<h2>Extra allow rules ${ib("rules")}</h2>
    <p class="help">Holes between VLANs beyond the Can reach boxes. Leave the port blank to allow everything to that address.</p>
    ${!spec.rules.length ? `<p class="help">No extra rules.</p>` : `<div class="tw"><table class="t" style="min-width:820px"><thead><tr><th scope="col" style="width:7%">On ${ib("ruleOn")}</th><th scope="col" style="width:22%">Name ${ib("ruleName")}</th><th scope="col" style="width:14%">From ${ib("ruleFrom")}</th><th scope="col" style="width:14%">To</th><th scope="col" style="width:16%">Dest IP ${ib("ruleIp")}</th><th scope="col" style="width:10%">Port ${ib("rulePort")}</th><th scope="col" style="width:12%">Proto ${ib("ruleProto")}</th><th scope="col" style="width:5%"><span class="muted">Remove</span></th></tr></thead><tbody>
    ${spec.rules.map((r, i) => `<tr>
      <td><input type="checkbox" data-k="rules.${i}.on" data-t="bool" ${r.on ? "checked" : ""} aria-label="Rule on"></td>
      <td>${inp(`rules.${i}.name`, "text", 'aria-label="Rule name"')}</td>
      <td>${sel(`rules.${i}.src`, vlanNameOpts(), "text", 'aria-label="From"')}</td>
      <td>${sel(`rules.${i}.dest`, vlanNameOpts(), "text", 'aria-label="To"')}</td>
      <td>${inp(`rules.${i}.destIp`, "text", 'class="mono" aria-label="Destination IP"')}</td>
      <td>${inp(`rules.${i}.port`, "text", 'aria-label="Port"')}</td>
      <td>${sel(`rules.${i}.proto`, [["tcp", "TCP"], ["udp", "UDP"], ["both", "Both"]], "text", 'aria-label="Protocol"')}</td>
      <td><button type="button" class="small del" data-act="delRule" data-i="${i}" aria-label="Remove rule">×</button></td></tr>`).join("")}
    </tbody></table></div>`}<button type="button" class="small" data-act="addRule" style="margin-top:10px">+ Rule</button>`;
}

function renderSafe(){
  $("safeBox").innerHTML = `<h3>Revert timer <span class="badge new">NEW</span> ${ib("revert")}</h3>
    <div class="safe">${F("Go back to the old settings if I don't confirm within", sel("revert", REVERT_CHOICES, "text", 'data-rerender="1"'))}
    <p class="help" style="margin:0">${spec.revert === "none" ? "Devices keep new settings even if they lock you out." : "The time starts when the device powers back on. An AP's or switch's first setup has no timer."} Timer or not, every device keeps its previous settings as a backup. To go back: <code>potato-safe restore</code></p></div>`;
}

function fillInfoSlots(){ document.querySelectorAll("[data-info-slot]").forEach(el => { el.innerHTML = ib(el.dataset.infoSlot); }); }

function renderAll(){
  const y = window.scrollY;
  closePop();
  renderStart(); renderHardware(); renderMapCard(); renderGeneral(); renderVlans(); renderPorts(); renderLeases(); renderOthers(); renderProton(); renderForwards(); renderRules(); renderSafe();
  regen();
  window.scrollTo(0, y);
}

function regen(){
  let out;
  try { out = generateAll(spec); } catch (e) { out = { analysis: { errors: ["Generator crashed: " + e.message], warnings: [], infos: [] }, files: [] }; console.error(e); }
  lastOut = out;
  const a = out.analysis;
  $("msgs").innerHTML =
    a.errors.map(m => `<li class="err">${esc(m)}</li>`).join("") +
    a.warnings.map(m => `<li class="warn">${esc(m)}</li>`).join("") +
    a.infos.map(m => `<li class="info">${esc(m)}</li>`).join("") ||
    `<li class="info">No problems found.</li>`;
  const pill = $("statusPill");
  pill.className = "status " + (a.errors.length ? "bad" : "ok");
  pill.textContent = a.errors.length ? `${a.errors.length} error${a.errors.length > 1 ? "s" : ""}: no scripts` : "Ready";
  const pp = $("protonParsed");
  if (pp){ const pr = parseProton(spec.proton.conf); pp.textContent = pr.ok ? `Read: address ${pr.address} · endpoint ${pr.endpointHost}:${pr.endpointPort}` : (spec.proton.conf ? "Couldn't find PrivateKey, Address, PublicKey and Endpoint yet." : "No config pasted yet."); }
  renderTabs();
  drawMap();
}

function renderTabs(){
  const out = lastOut;
  const tabs = [["summary", "Address plan"], ["changed", "What changed"]];
  if (out.runbook) tabs.push(["runbook", "Runbook"]);
  for (const f of out.files) tabs.push(["file:" + f.name, f.name]);
  if (!tabs.some(t => t[0] === activeTab)) activeTab = "summary";
  $("tabs").innerHTML = tabs.map(([k, l]) => `<button type="button" role="tab" aria-selected="${k === activeTab}" class="${k === activeTab ? "on" : ""}" data-tab="${esc(k)}">${esc(l)}</button>`).join("");
  const body = $("tabBody");
  if (activeTab === "summary") body.innerHTML = summaryHtml();
  else if (activeTab === "changed") body.innerHTML = changedHtml();
  else if (activeTab === "runbook") body.innerHTML = `<div class="outbar"><button type="button" class="primary" data-dl="runbook">Download runbook.txt</button><button type="button" data-copy="runbook">Copy</button>${ib("runbook")}</div><pre class="out" tabindex="0">${esc(out.runbook)}</pre>`;
  else {
    const f = out.files.find(f => "file:" + f.name === activeTab);
    body.innerHTML = `<div class="outbar"><button type="button" class="primary" data-dl="${esc(f.name)}">Download ${esc(f.name)}</button><button type="button" data-copy="${esc(f.name)}">Copy</button>${ib("scripts")}<span class="muted mono" style="font-size:12px">${f.text.split("\n").length} lines</span></div><pre class="out" tabindex="0">${esc(f.text)}</pre>`;
  }
}

function summaryHtml(){
  const rows = spec.vlans.map(v => {
    const st = [];
    for (const l of spec.leases) if (l.vlan === v.id) st.push(`.${l.host} ${l.name}${l.mac ? "" : " (no MAC yet)"}`);
    for (const a of spec.aps) if (apVlanId(spec, a) === v.id) st.push(`.${a.host} ${a.name}${a.enabled ? "" : " (off)"}${isMesh(a) ? " (mesh)" : ""}`);
    if (v.id === spec.mgmtVlan) for (const s of spec.switches) if (isManaged(s)) st.push(`.${s.host} ${s.name}`);
    const net = v.internet === "wan" ? "Direct" : v.internet === "proton" ? "VPN" : "None";
    return `<tr><th scope="row"><span class="vsw" style="background:${vlanColor(v.id)}"></span> ${v.id}</th><td>${esc(v.name)}<br><span class="muted" style="font-size:12px">${esc(v.label)}</span></td>
      <td class="ip">${esc(spec.prefix)}.${v.id}.0/24<br>gw .1</td>
      <td class="ip">${v.dhcp ? `.${v.poolStart}–.${v.poolEnd}<br>${esc(v.lease)}` : "off"}</td>
      <td>${v.ssid ? esc(v.ssid) + (v.wifiOn ? "" : ' <span class="badge warn">off</span>') : '<span class="muted">wired only</span>'}</td>
      <td>${net}</td><td>${v.dns === "pihole" ? "Pi-hole" : "—"}</td>
      <td>${v.reach.length ? esc(v.reach.join(", ")) : "—"}</td>
      <td class="ip">${esc(st.join("\n")).replace(/\n/g, "<br>") || "—"}</td></tr>`;
  }).join("");
  return `<div class="outbar"><button type="button" data-dl="addresses">Download address list (CSV)</button>${ib("addressPlan")}<span class="muted" style="font-size:13px">for bookmarks and your password manager</span></div>
  <div class="tw"><table class="t" style="min-width:900px"><thead><tr><th scope="col" style="width:7%">VLAN</th><th scope="col" style="width:15%">Name</th><th scope="col" style="width:12%">Subnet</th><th scope="col" style="width:10%">DHCP</th><th scope="col" style="width:12%">SSID</th><th scope="col" style="width:8%">Internet</th><th scope="col" style="width:7%">DNS</th><th scope="col" style="width:13%">Can reach</th><th scope="col" style="width:16%">Fixed addresses</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

function changedHtml(){
  const bar = `<div class="outbar"><label class="btn" for="fileCompare">Compare with a plan file</label><input id="fileCompare" type="file" accept=".json,application/json" hidden><button type="button" data-act="baselineHere">Compare from here on</button>${ib("changed")}</div>`;
  if (!baseline) return bar + `<p class="help">See what's different from an earlier plan, and which devices need their script run again. Pick the plan file you last applied, or press <b>Compare from here on</b> before you start editing. Importing a plan does that for you.</p>`;
  let c;
  try { c = comparePlans(baseline.spec, spec); } catch (e) { console.error(e); return bar + `<p class="help">Couldn't compare with ${esc(baseline.name)}: ${esc(e.message)}</p>`; }
  const groups = new Map();
  for (const x of c.changes) groups.set(x.area, (groups.get(x.area) || []).concat(x.text));
  const head = `<p class="help">Compared with <b>${esc(baseline.name)}</b>. Passwords and keys are only marked as changed, never shown.</p>`;
  if (!c.changes.length) return bar + head + `<ul class="msgs"><li class="info">Nothing changed.</li></ul>`;
  const run = c.note ? `<ul class="msgs"><li class="warn">${esc(c.note)}</li></ul>`
    : c.rerun.length ? `<div class="tw"><table class="t" style="min-width:520px"><thead><tr><th scope="col" style="width:22%">Device</th><th scope="col" style="width:30%">File</th><th scope="col">What to do</th></tr></thead><tbody>${c.rerun.map(r => `<tr><th scope="row">${esc(r.device)}</th><td class="mono">${esc(r.file) || "—"}</td><td>${esc(r.how)}</td></tr>`).join("")}</tbody></table></div>
      <p class="help">${c.together && c.rerun.length > 1 ? "<b>These belong together.</b> The changes affect how an AP or switch reaches the router, so it can't be reached until both sides have changed. Run the AP and switch scripts first, with <code>--timer=60</code>, then the router's. When everything is back, confirm the router, then each of the others." : c.rerun.length > 1 ? "Do them one at a time, in this order, and confirm each one before the next." : "Confirm it after the reboot."}</p>`
    : `<ul class="msgs"><li class="info">No device needs its script run again: these changes don't reach any script.</li></ul>`;
  return bar + head + `<h3 style="margin-bottom:8px">Run again</h3>${run}<h3 style="margin:16px 0 8px">Changes</h3><div class="tw"><table class="t" style="min-width:520px"><tbody>${[...groups].map(([k, v]) => `<tr><th scope="row" style="width:30%">${esc(k)}</th><td>${v.map(esc).join("<br>")}</td></tr>`).join("")}</tbody></table></div>`;
}

function addressCsv(){
  const rows = [["name", "address", "vlan", "hostname", "url"]];
  for (const v of spec.vlans) rows.push([`${spec.hostname} (${v.name})`, `${spec.prefix}.${v.id}.1`, v.id, `${spec.hostname}.${spec.domain}`, `http://${spec.prefix}.${v.id}.1`]);
  for (const a of spec.aps){ const vid = apVlanId(spec, a); rows.push([a.name, `${spec.prefix}.${vid}.${a.host}`, vid, `${a.name}.${spec.domain}`, `http://${spec.prefix}.${vid}.${a.host}`]); }
  for (const s of spec.switches) if (isManaged(s)) rows.push([s.name, `${spec.prefix}.${spec.mgmtVlan}.${s.host}`, spec.mgmtVlan, `${s.name}.${spec.domain}`, `http://${spec.prefix}.${spec.mgmtVlan}.${s.host}`]);
  for (const l of spec.leases) rows.push([l.name, `${spec.prefix}.${l.vlan}.${l.host}`, l.vlan, `${l.name}.${spec.domain}`, `http://${spec.prefix}.${l.vlan}.${l.host}`]);
  return rows.map(r => r.map(c => /[",]/.test(String(c)) ? `"${String(c).replace(/"/g, '""')}"` : c).join(",")).join("\n") + "\n";
}

function download(name, data, type = "text/plain"){
  const blob = data instanceof Blob ? data : new Blob([String(data).replace(/\r\n/g, "\n")], { type });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function textFor(key){
  if (key === "runbook") return lastOut.runbook;
  if (key === "addresses") return addressCsv();
  const f = lastOut.files.find(f => f.name === key); return f ? f.text : "";
}
function flash(btn, text){ const t = btn.textContent; btn.textContent = text; setTimeout(() => { btn.textContent = t; }, 1200); }

/* ---------- keeping things in step ---------- */
function syncRouterPorts(){
  const d = deviceInfo(spec.router, "router");
  if (!d.lan.length) return;
  spec.ports = d.lan.map(n => spec.ports.find(p => p.name === n) || { name: n, mode: "access", vlan: lanVlanId() });
}
function syncSwitchPorts(sw){
  const names = sw.model === "read" && sw.read ? sw.read.lan : splitList(sw.customLan);
  sw.ports = names.map(n => sw.ports.find(p => p.name === n) || { name: n, mode: "access", vlan: lanVlanId() });
  if (!sw.ports.some(p => p.name === sw.uplinkPort) && sw.ports.length){ sw.uplinkPort = sw.ports[0].name; sw.ports[0].mode = "trunk"; sw.ports[0].vlan = spec.mgmtVlan; }
}
function setSwitchCount(sw, n){
  n = Math.max(1, Math.min(52, n | 0));
  const old = sw.ports;
  sw.ports = Array.from({ length: n }, (_, k) => old.find(p => p.name === String(k + 1)) || { name: String(k + 1), mode: "access", vlan: lanVlanId() });
  if (!sw.ports.some(p => p.name === sw.uplinkPort)){ sw.uplinkPort = String(n); sw.ports[n - 1].mode = "trunk"; sw.ports[n - 1].vlan = spec.mgmtVlan; }
}
function linkHolders(){ return [...spec.aps, ...spec.switches, ...spec.leases, ...spec.others.items]; }
function renameEverywhere(oldName, newName){
  for (const x of linkHolders()){
    if (!x.link) continue;
    if (x.link.to === oldName) x.link.to = newName;
    else if (x.link.to === WIFI_AP + oldName) x.link.to = newName ? WIFI_AP + newName : "";
    if (!x.link.to) x.link.port = "";
  }
}
const PREFIX = { aps: "ap:", switches: "sw:", leases: "dev:", others: "oth:" };
function newSwitch(type, link){
  const sw = { name: uniqueName(type === "unmanaged" ? "switch" : "sw"), type, host: nextHost(spec.mgmtVlan, 10), model: "custom", read: null, customLan: "", uplinkPort: "", link: link || { to: "", port: "" }, ports: [] };
  if (type === "managed-web") setSwitchCount(sw, 8);
  if (type === "managed-openwrt"){ sw.customLan = "lan1 lan2 lan3 lan4"; syncSwitchPorts(sw); }
  return sw;
}
/* the channel fewest radios already use (router counts too) */
function leastUsed(list, key){
  const used = list.map(c => (spec.routerRadio.on && spec.routerRadio[key] === c ? 1 : 0) + spec.aps.filter(a => a.enabled && a[key] === c).length);
  return list[used.indexOf(Math.min(...used))];
}
function newAp(link){
  return { name: uniqueName("ap"), host: nextHost(spec.mgmtVlan, 2), model: "zyxel,nwa50ax-pro", read: null, port: "eth0", uplink: "wired", meshVlan: lanVlanId(), mgmtTagged: false, ch2: leastUsed([1, 6, 11], "ch2"), ch5: leastUsed([36, 149, 44, 157, 100, 52], "ch5"), enabled: true, link: link || { to: "", port: "" } };
}

/* ---------- events ---------- */
document.addEventListener("input", e => {
  const el = e.target;
  if (el.dataset.read !== undefined){ reads[el.dataset.read] = Object.assign(reads[el.dataset.read] || {}, { text: el.value }); return; }
  if (el.dataset.add !== undefined) return; // map panel, handled in map.js
  if (el.dataset.k){
    let v = el.dataset.t === "bool" ? el.checked : el.value;
    if (el.dataset.t === "int") v = el.value === "" ? NaN : parseInt(el.value, 10);
    if (el.dataset.t === "intOrNull") v = el.value === "" ? null : parseInt(el.value, 10);
    const k = el.dataset.k;
    const prev = getPath(spec, k);
    const sm = k.match(/^vlans\.(\d+)\.(name|label)$/), sg = sm && spec.vlans[+sm[1]].sug;
    if (sg){ sg[sm[2] + "On"] = v === ""; if (v === "") v = sg[sm[2]]; }   // emptied: back to the suggestion
    setPath(spec, k, v);
    if (/^vlans\.\d+\.name$/.test(k) && prev !== v){
      for (const o of spec.vlans) o.reach = o.reach.map(r => r === prev ? v : r);
      for (const r of spec.rules){ if (r.src === prev) r.src = v; if (r.dest === prev) r.dest = v; }
    }
    let mm;
    if ((mm = k.match(/^(aps|switches|leases)\.\d+\.name$/)) && prev !== v){ renameEverywhere(prev, v); renameNode(PREFIX[mm[1]], prev, v); }
    if (/^others\.items\.\d+\.name$/.test(k) && prev !== v) renameNode("oth:", prev, v);
    if (/^switches\.\d+\.ports\.\d+\.name$/.test(k)){
      const sw = spec.switches[+k.split(".")[1]];
      if (sw.uplinkPort === prev) sw.uplinkPort = v;
      for (const x of linkHolders()) if (x.link && x.link.to === sw.name && x.link.port === prev) x.link.port = v;
    }
    regen();
  } else if (el.dataset.reach !== undefined){
    const v = spec.vlans[+el.dataset.reach];
    v.reach = v.reach.filter(r => r !== el.value);
    if (el.checked) v.reach.push(el.value);
    regen();
  }
});
document.addEventListener("change", e => {
  const el = e.target;
  if (el.dataset.add !== undefined) return;
  if (el.dataset.sug !== undefined){ if (el.value.trim()) useSuggestion(el.dataset.sug, { [el.dataset.f]: el.value.trim() }); return; }
  if (el.dataset.swcount !== undefined){ const sw = spec.switches[+el.dataset.swcount]; setSwitchCount(sw, parseInt(el.value, 10)); commit(`${sw.name}: number of ports`); renderAll(); return; }
  if (el.dataset.reach !== undefined){ commit(labelFor(el)); return; }
  if (!el.dataset.k) return;
  const k = el.dataset.k;
  if (/^vlans\.\d+\.id$/.test(k)){
    const i = +k.split(".")[1];
    const old = +el.defaultValue, nv = spec.vlans[i].id;
    if (old !== nv && Number.isInteger(nv)){
      for (const p of spec.ports) if (p.vlan === old) p.vlan = nv;
      for (const l of spec.leases) if (l.vlan === old) l.vlan = nv;
      for (const s of spec.switches) for (const p of s.ports) if (p.vlan === old) p.vlan = nv;
      for (const a of spec.aps) if (a.meshVlan === old) a.meshVlan = nv;
      if (spec.mgmtVlan === old) spec.mgmtVlan = nv;
    }
  }
  let again = false, t;
  if ((t = k.match(/^ports\.(\d+)\./))) touched.add("port:router:" + spec.ports[+t[1]].name);
  if ((t = k.match(/^switches\.(\d+)\.ports\.(\d+)\./))) touched.add(`port:${spec.switches[+t[1]].name}:${spec.switches[+t[1]].ports[+t[2]].name}`);
  if ((t = k.match(/^leases\.(\d+)\./))) touched.add("lease:" + spec.leases[+t[1]].name);
  if (/^vlans\.\d+\.internet$/.test(k) && el.value === "proton" && !spec.proton.on){ spec.proton.on = again = true; if (!spec.proton.conf) toast("VPN for the router is on now. Paste its config there."); }
  if (k === "router.model" || k === "router.customLan") syncRouterPorts();
  if (/^leases\.\d+\.name$/.test(k) && el.defaultValue && el.value && el.defaultValue !== el.value)
    for (const f of spec.forwards) if (f.to === el.defaultValue) f.to = el.value;
  let m;
  if ((m = k.match(/^aps\.(\d+)\.model$/))){
    const ap = spec.aps[+m[1]], d = deviceInfo(ap, "ap");
    if (d.lan.length) ap.port = d.lan[0];
  }
  if ((m = k.match(/^switches\.(\d+)\.(customLan|model)$/))) syncSwitchPorts(spec.switches[+m[1]]);
  if ((m = k.match(/^switches\.(\d+)\.type$/))){
    const sw = spec.switches[+m[1]];
    if (sw.type === "managed-web" && !sw.ports.length) setSwitchCount(sw, 8);
    if (sw.type === "managed-openwrt"){ if (!sw.customLan) sw.customLan = sw.ports.map(p => p.name).join(" ") || "lan1 lan2 lan3 lan4"; syncSwitchPorts(sw); }
    if (isManaged(sw) && !(sw.host >= 2)) sw.host = nextHost(spec.mgmtVlan, 10);
  }
  if ((m = k.match(/^(aps|switches|leases|others\.items)\.(\d+)\.link\.to$/))){
    const x = getPath(spec, `${m[1]}.${m[2]}`), pc = portChoices(x.link.to);
    const id = (m[1] === "others.items" ? "oth:" : PREFIX[m[1]]) + x.name;
    if (spec.map.bends[id]) delete spec.map.bends[id];
    const free = pc.find(([n]) => !whoIsOn(x.link.to, n).filter(w => w !== x.name).length);
    x.link.port = pc.length ? (free || pc[0])[0] : "";
  }
  commit(labelFor(el));
  if (el.dataset.rerender || again) renderAll();
});
function useSuggestion(name, given){
  const x = leaseSuggestions().find(s => s.name === name); if (!x) return;
  const l = Object.assign({ name: x.name, mac: "", vlan: x.vlan, host: x.host, link: { to: "", port: "" } }, given);
  spec.leases.push(l); touched.add("lease:" + l.name);
  commit("added reservation " + l.name); renderAll();
}
document.addEventListener("click", e => {
  const b = e.target.closest("button"); if (!b || b.classList.contains("ib")) return;
  if (b.dataset.themeSet){ setTheme(b.dataset.themeSet); return; }
  if (b.dataset.layoutSet){ setLayout(b.dataset.layoutSet); return; }
  if (b.dataset.tab){ activeTab = b.dataset.tab; renderTabs(); return; }
  if (b.dataset.dl){ download(b.dataset.dl === "runbook" ? "runbook.txt" : b.dataset.dl === "addresses" ? "network-addresses.csv" : b.dataset.dl, textFor(b.dataset.dl)); return; }
  if (b.dataset.copy){ navigator.clipboard.writeText(textFor(b.dataset.copy)).then(() => flash(b, "Copied")); return; }
  if (b.dataset.copytext){ navigator.clipboard.writeText(b.dataset.copytext).then(() => flash(b, "Copied")); return; }
  const act = b.dataset.act; if (!act) return;
  if (act === "expand"){ const k = b.dataset.key; expanded.has(k) ? expanded.delete(k) : expanded.add(k); renderAll(); const n = document.querySelector(`[data-act="expand"][data-key="${CSS.escape(k)}"]`); if (n) n.focus({ preventScroll: true }); return; }
  if (act === "useSug"){ useSuggestion(b.dataset.name, {}); return; }
  if (act === "undo"){ undo(); return; }
  if (act === "redo"){ redo(); return; }
  if (act === "openReport"){ openReport(); return; }
  const i = +b.dataset.i;
  let label = "";
  switch (act){
    case "regenMd": spec.mobilityDomain = randHex(4); label = "new mobility domain"; break;
    case "showPw": { const x = b.parentElement.querySelector("input"); x.type = x.type === "password" ? "text" : "password"; b.textContent = x.type === "password" ? "Show" : "Hide"; return; }
    case "genPw": spec.vlans[i].psk = randPass(20); label = `VLAN ${spec.vlans[i].id}: new Wi-Fi password`; break;
    case "readDevice": { const t = b.dataset.target; const r = reads[t] || {}; r.result = parseBoard(r.text || ""); reads[t] = r; break; }
    case "useRead": {
      const t = b.dataset.target, res = (reads[t] || {}).result;
      if (!res || !res.ok) return;
      const keep = { board: res.board, model: res.model, release: res.release, kernel: res.kernel || "", lan: res.lan, wan: res.wan, bands: res.bands, preset: res.preset ? { id: res.preset.id, tested: res.preset.tested } : null };
      label = "used ports read from " + (res.model || res.board);
      if (t === "router"){ spec.router.read = keep; spec.router.model = "read"; syncRouterPorts(); }
      else if (t.startsWith("ap:")){ const ap = spec.aps[+t.slice(3)]; ap.read = keep; ap.model = "read"; ap.port = res.lan[0]; }
      else if (t.startsWith("sw:")){ const sw = spec.switches[+t.slice(3)]; sw.read = keep; sw.model = "read"; syncSwitchPorts(sw); }
      delete reads[t];
      break;
    }
    case "addVlan": {
      const n = addVlan(spec); label = `added VLAN ${n.vlan.id} (${n.vlan.name})`;
      if (n.vlan.name === "mgmt" && spec.mgmtVlan !== n.vlan.id) toast(`Network gear added. To move your APs and switches there, set AP management VLAN to ${n.vlan.id} under General, and their router ports to VLAN ${n.vlan.id}.`);
      break;
    }
    case "delVlan": { const n = spec.vlans[i].name; if (!confirm(`Remove VLAN ${spec.vlans[i].id} (${n})?`)) return; spec.vlans.splice(i, 1); for (const o of spec.vlans) o.reach = o.reach.filter(r => r !== n); label = `removed VLAN ${n}`; break; }
    case "addAp": { const ap = newAp(); spec.aps.push(ap); label = "added " + ap.name; break; }
    case "delAp": { const n = spec.aps[i].name; spec.aps.splice(i, 1); renameEverywhere(n, ""); forgetNode("ap:" + n); label = "removed " + n; break; }
    case "addSwitch": { const sw = newSwitch(b.dataset.type); spec.switches.push(sw); label = "added " + sw.name; break; }
    case "delSwitch": { const n = spec.switches[i].name; if (!confirm(`Remove ${n}? Anything plugged into it becomes unconnected.`)) return; spec.switches.splice(i, 1); renameEverywhere(n, ""); forgetNode("sw:" + n); label = "removed " + n; break; }
    case "addLease": { const vid = lanVlanId(); const n = uniqueName("device"); spec.leases.push({ name: n, mac: "", vlan: vid, host: nextHost(vid, 20), link: { to: "", port: "" } }); touched.add("lease:" + n); label = "added reservation " + n; break; }
    case "delLease": { const n = spec.leases[i].name; dropForwards(spec.leases[i]); spec.leases.splice(i, 1); forgetNode("dev:" + n); label = "removed " + n; break; }
    case "addOther": { const n = uniqueName("device"); spec.others.items.push(newOther(n)); label = "added " + n; break; }
    case "delOther": { const n = spec.others.items[i].name; spec.others.items.splice(i, 1); forgetNode("oth:" + n); label = "removed " + n; break; }
    case "reserveOther": { const n = spec.others.items[i].name; reserveOther(i); label = n + ": gave it a reserved address"; toast(`${n} moved to DHCP reservations. Add its MAC there.`); break; }
    case "noteUnlist": { const nb = spec.map.notes.find(x => x.id === b.dataset.id); if (nb) nb.inList = false; label = "note box: removed from list"; break; }
    case "addForward": spec.forwards.push({ on: true, name: "New forward", proto: "tcp", port: "", to: (spec.leases[0] || {}).name || "", ip: "", toPort: "", from: "" }); label = "added a port forward"; break;
    case "delForward": label = "removed port forward " + spec.forwards[i].name; spec.forwards.splice(i, 1); break;
    case "baselineHere": baseline = { name: "this plan at " + new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }), spec: JSON.parse(JSON.stringify(spec)) }; renderTabs(); toast("Changes from here on will show in this tab."); return;
    case "addRule": spec.rules.push({ on: true, name: "New rule", src: "lan", dest: (spec.vlans.find(v => v.name !== "lan") || spec.vlans[0]).name, destIp: "", port: "", proto: "tcp" }); label = "added a rule"; break;
    case "delRule": label = "removed rule " + spec.rules[i].name; spec.rules.splice(i, 1); break;
    case "backToPlanner": location.hash = ""; return;
    default: return; // map actions are handled in map.js
  }
  e.preventDefault();
  if (label) commit(label);
  renderAll();
});
function newOther(name, link){ return { name, type: "pc", custom: "", vlan: null, link: link || { to: "", port: "" }, note: "" }; }
function reserveOther(i){
  const o = spec.others.items[i];
  const feed = o.link && o.link.to && !isWifiLink(o.link.to) ? portCarries(spec, o.link.to, o.link.port) : null;
  const vid = o.vlan || (feed && feed.vlan) || lanVlanId();
  spec.leases.push({ name: o.name, mac: "", vlan: vid, host: nextHost(vid, 20), link: Object.assign({}, o.link) });
  spec.others.items.splice(i, 1);
  renameNode("oth:", o.name, o.name, "dev:");
}

/* ---------- plan file ---------- */
$("btnExport").onclick = () => {
  if (!confirm("The plan file contains your Wi-Fi passwords" + (vpnOf(spec).conf ? " and VPN private key" : "") + ". Save it somewhere encrypted. Continue?")) return;
  download("potato-tornado-plan.json", planFile(), "application/json");
};
/* the plan as it's saved: a VPN config that's switched off stays out, so its key doesn't end up in a file by accident */
function planFile(){ return JSON.stringify(Object.assign({}, spec, { proton: Object.assign({}, spec.proton, { conf: vpnOf(spec).conf }) }), null, 2); }
function planFromText(text){
  const s = JSON.parse(text);
  if (!s || !s.vlans || !s.ports) throw new Error("this isn't a network plan file");
  return s;
}
/* "What changed": compare with a plan file, without loading it */
document.addEventListener("change", async e => {
  if (e.target.id !== "fileCompare") return;
  const f = e.target.files[0]; if (!f) return;
  try {
    const s = planFromText(await f.text());
    const fill = {};   // keys older plans don't have would otherwise get new random values and look changed
    for (const k of ["mobilityDomain", "meshId", "meshKey"]) fill[k] = spec[k];
    baseline = { name: f.name, spec: normalize(Object.assign(defaultSpec(), fill, s)) };
    renderTabs();
  } catch (err) { alert("Couldn't compare with that file: " + err.message); e.target.value = ""; }
});
$("fileImport").onchange = async e => {
  const f = e.target.files[0]; if (!f) return;
  try {
    const s = planFromText(await f.text());
    spec = normalize(Object.assign(defaultSpec(), s));
    baseline = { name: f.name, spec: JSON.parse(JSON.stringify(spec)) };
    for (const k of Object.keys(reads)) delete reads[k];
    expanded.clear(); touched.clear();
    if (typeof mapAfterRestore === "function") mapAfterRestore();
    commit("imported " + f.name);
    renderAll();
  } catch (err) { alert("Couldn't load that file: " + err.message); }
  e.target.value = "";
};
$("btnReset").onclick = () => { if (confirm("Start over from the defaults? (New random Wi-Fi passwords. You can undo this.)")) { spec = normalize(defaultSpec()); expanded.clear(); touched.clear(); if (typeof mapAfterRestore === "function") mapAfterRestore(); commit("reset the plan"); renderAll(); } };
window.addEventListener("beforeunload", e => { e.preventDefault(); e.returnValue = ""; });

/* ---------- theme ---------- */
function setTheme(t){
  document.documentElement.dataset.theme = t;
  try { localStorage.setItem("pt-theme", t); } catch (e) {}
  document.querySelectorAll("[data-theme-set]").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.themeSet === t)));
  renderAll();
}

/* ---------- layout ----------
   Widescreen: forms on the left, the map fixed on the right. It needs room, so narrower windows keep the standard layout. */
const wideMq = matchMedia("(min-width:1600px)");
const isWide = () => document.documentElement.dataset.layout === "wide" && wideMq.matches;
function setLayout(l){
  document.documentElement.dataset.layout = l;
  try { localStorage.setItem("pt-layout", l); } catch (e) {}
  showLayout();
  if (l === "wide" && !wideMq.matches) toast("Widescreen needs a window at least 1,600 pixels wide. It switches over when there's room.");
}
function showLayout(){
  document.querySelectorAll("[data-layout-set]").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.layoutSet === (document.documentElement.dataset.layout || "standard"))));
  view.init = false;   // the map changed size: fit it again
  renderAll();
}
wideMq.addEventListener("change", showLayout);
new ResizeObserver(() => document.documentElement.style.setProperty("--bar", document.querySelector(".topbar").offsetHeight + "px")).observe(document.querySelector(".topbar"));

/* ---------- guide view ---------- */
let plannerScroll = 0;
function route(){
  const h = decodeURIComponent(location.hash || "");
  const inGuide = h.startsWith("#guide");
  const g = $("guide"), p = $("planner");
  closePop();
  if (inGuide){
    if (!p.hidden) plannerScroll = window.scrollY;
    p.hidden = true; g.hidden = false;
    $("btnGuide").textContent = "Planner"; $("btnGuide").setAttribute("href", "#");
    const target = h.length > 6 ? document.getElementById(h.slice(1)) : null;
    requestAnimationFrame(() => { if (target){ target.scrollIntoView(); target.focus({ preventScroll: true }); } else window.scrollTo(0, 0); });
  } else if (p.hidden){
    g.hidden = true; p.hidden = false;
    $("btnGuide").textContent = "Guide"; $("btnGuide").setAttribute("href", "#guide");
    requestAnimationFrame(() => window.scrollTo(0, plannerScroll));
  }
}
window.addEventListener("hashchange", route);

document.querySelectorAll("[data-theme-set]").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.themeSet === document.documentElement.dataset.theme)));
document.querySelectorAll("[data-layout-set]").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.layoutSet === (document.documentElement.dataset.layout || "standard"))));
fillInfoSlots();
