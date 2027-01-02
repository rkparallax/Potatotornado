"use strict";

function randHex(n){
  const a = new Uint8Array(n);
  (globalThis.crypto || require("crypto").webcrypto).getRandomValues(a);
  return Array.from(a, b => b.toString(16).padStart(2,"0")).join("").slice(0,n);
}
function randPass(len){
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  const a = new Uint32Array(len);
  (globalThis.crypto || require("crypto").webcrypto).getRandomValues(a);
  let s = ""; for (const v of a) s += chars[v % chars.length];
  return s.replace(/(.{5})(?=.)/g, "$1-");
}

const PT_VERSION = "0.4.0";
const REPO_URL = "https://github.com/rkparallax/Potatotornado";

/* Wi-Fi "Plugged into" targets. "~" can't appear in a device name, so these never clash with one. */
const WIFI = "~wifi", WIFI_ROAM = "~roam", WIFI_AP = "~ap:";
const isWifiLink = to => typeof to === "string" && to.startsWith("~");
const wifiApOf = to => typeof to === "string" && to.startsWith(WIFI_AP) ? to.slice(WIFI_AP.length) : "";
const wifiLabel = to => to === WIFI ? "Wi-Fi" : to === WIFI_ROAM ? "Wi-Fi (roams between APs)" : wifiApOf(to) ? `Wi-Fi via ${wifiApOf(to)}` : to;

/* ---------- hardware presets ----------
   Only devices someone has run these scripts on are marked tested. To add one, copy a row and fill in
   the values from the device's own /etc/board.json (the "Read from device" box shows them).
   flash: optional runbook steps for getting OpenWrt onto it, one array of lines per step. Models without one get general steps. */
const PRESETS = [
  { id: "glinet,gl-mt6000", name: "GL.iNet Flint 2 (GL-MT6000)", short: "Flint 2", role: "router", tested: true,
    wan: "eth1", lan: ["lan1","lan2","lan3","lan4","lan5"], bands: ["2.4 GHz","5 GHz"],
    wiki: "https://openwrt.org/toh/gl.inet/gl-mt6000", note: "Reference router for this tool. lan1 is the 2.5G port." },
  { id: "zyxel,nwa50ax-pro", name: "Zyxel NWA50AX Pro", short: "NWA50AX Pro", role: "ap", tested: true,
    wan: "", lan: ["eth0"], bands: ["2.4 GHz","5 GHz"],
    wiki: "https://openwrt.org/toh/zyxel/nwa50ax_pro", note: "Wired and mesh uplinks both tested. Flash steps are in the runbook.",
    flash: c => [
      [`Still on Zyxel firmware: plug it into ${c.port} and power it.`,
       `It gets an address from the ${c.netName} pool (${c.pool}). Find it in LuCI > Status > Overview > Active DHCP Leases`,
       "and open it from your PC (the primary VLAN can reach management)."],
      ["Log in (admin / password on the label), cancel the wizard. Check Current Image num = 1: Maintenance > Diagnostics >",
       "Collect Now > Download, extract it and search for \"Current Image\" (debug/diag_zysh_system/diag_zysh_system.dbg).",
       "If it isn't 1, flash the same Zyxel firmware once and check again. Then Maintenance > File Manager > Firmware Package:",
       "upload the factory image for the NWA50AX Pro from the OpenWrt firmware selector, renamed to something short such as",
       "openwrt.bin (long names fail with \"errno -25000\"). The upload page never finishes; give it 10 minutes."]
    ] }
];
const presetById = id => PRESETS.find(p => p.id === id) || null;

/* Reads what `ubus call system board; cat /etc/board.json` prints. Pure text in, facts out: nothing is sent anywhere. */
function parseBoard(text){
  const t = String(text || "");
  const objs = [];
  let depth = 0, start = -1, inStr = false, escp = false;
  for (let i = 0; i < t.length; i++){
    const c = t[i];
    if (inStr){ if (escp) escp = false; else if (c === "\\") escp = true; else if (c === '"') inStr = false; continue; }
    if (c === '"'){ if (depth > 0) inStr = true; continue; }
    if (c === "{"){ if (depth === 0) start = i; depth++; }
    else if (c === "}" && depth > 0){ depth--; if (depth === 0){ try { objs.push(JSON.parse(t.slice(start, i + 1))); } catch (e) {} } }
  }
  const r = { ok: false, board: "", model: "", release: "", kernel: "", lan: [], wan: "", bands: [], preset: null };
  for (const o of objs){
    if (o.board_name) r.board = o.board_name;
    if (typeof o.model === "string") r.model = o.model;
    if (o.model && typeof o.model === "object"){ if (o.model.id && !r.board) r.board = o.model.id; if (o.model.name && !r.model) r.model = o.model.name; }
    if (o.release && o.release.version) r.release = o.release.version;
    if (typeof o.kernel === "string") r.kernel = o.kernel;
    const n = o.network || {};
    if (n.lan){ if (Array.isArray(n.lan.ports)) r.lan = n.lan.ports.slice(); else if (n.lan.device) r.lan = [n.lan.device]; }
    if (n.wan){ r.wan = n.wan.device || (Array.isArray(n.wan.ports) ? n.wan.ports[0] : "") || ""; }
    if (o.wlan && typeof o.wlan === "object"){
      for (const phy of Object.values(o.wlan)){
        const b = phy && phy.info && phy.info.bands ? Object.keys(phy.info.bands) : [];
        for (const k of b){ const lab = { "2G": "2.4 GHz", "5G": "5 GHz", "6G": "6 GHz", "60G": "60 GHz" }[k] || k; if (!r.bands.includes(lab)) r.bands.push(lab); }
      }
    }
  }
  r.ok = !!(r.board && r.lan.length);
  r.preset = presetById(r.board);
  return r;
}

/* ---------- standard VLANs ----------
   A new plan starts with the primary network only. Each "+ Add VLAN" adds the next of these, in this order. */
const VLAN_BASE = { internet: "wan", dns: "pihole", blockDns: false, admin: false, reach: [], dhcp: true, poolStart: 150, poolEnd: 230, lease: "24h", ssid: "", sec: "sae-mixed", bands: "both", wifiOn: false, isolate: false, roaming: true };
const VLAN_LAN = { id: 20, name: "lan", label: "Primary: your computers & phones", admin: true, ssid: "Home", wifiOn: true };
const VLAN_PRESETS = [
  { id: 30, name: "iot", title: "IoT", label: "IoT, smart TVs, TV sticks", blockDns: true, ssid: "Home-IoT", sec: "psk2", bands: "2g", wifiOn: true, roaming: false },
  { id: 40, name: "guest", title: "Guest", label: "Guest", lease: "12h", ssid: "Home-Guest", wifiOn: true },
  { id: 10, name: "servers", title: "Servers", label: "Servers (wired only)" },
  { id: 50, name: "cams", title: "Cameras", label: "Cameras (no internet)", internet: "none", dns: "none", ssid: "Home-Cams", sec: "psk2", bands: "2g", roaming: false },
  { id: 5, name: "mgmt", title: "Network gear", label: "Network gear (router, APs)", admin: true, poolEnd: 160, lease: "12h" }
];
/* sug holds the suggested name and description. While nameOn/labelOn is true the field is empty on the page and the suggestion is used. */
function vlanFrom(p){
  const { title, ...v } = p;
  return Object.assign({}, VLAN_BASE, { reach: [], psk: randPass(20) }, v, { sug: { name: p.name, label: p.label, nameOn: p.name !== "lan", labelOn: true } });
}
function nextVlanPreset(spec){
  return VLAN_PRESETS.find(p => !spec.vlans.some(v => v.id === p.id || v.name === p.name || (v.sug && v.sug.name === p.name))) || null;
}
function addVlan(spec){
  let p = nextVlanPreset(spec);
  if (!p){
    let id = 60; while (spec.vlans.some(v => v.id === id || v.name === "vlan" + id)) id += 10;
    p = { id, name: "vlan" + id, title: "VLAN " + id, label: "" };
  }
  const v = vlanFrom(p), lan = spec.vlans.find(x => x.name === "lan");
  spec.vlans.push(v);
  if (lan && !lan.reach.includes(v.name)) lan.reach.push(v.name);   // your own network can reach the new one, not the other way round
  return { vlan: v, title: p.title };
}

function defaultSpec(){
  return {
    version: 4,
    hostname: "core-router",
    router: { model: "glinet,gl-mt6000", read: null, customLan: "lan1 lan2 lan3 lan4", customWan: "wan" },
    prefix: "10.10",
    domain: "home.arpa",
    country: "US",
    zonename: "UTC",
    tz: "UTC0",
    wanDns: "9.9.9.9, 149.112.112.112",
    piholes: "10.10.20.53",
    benchMode: true,
    disableIPv6: true,
    ntpServer: true,
    piholeLookups: true,
    adminFrom: "",
    mgmtVlan: 20,
    mobilityDomain: randHex(4),
    meshId: "np-" + randHex(6),
    meshKey: randPass(20),
    revert: "default",
    routerRadio: { on: true, ch2: 11, ch5: 36, w2: "HE20", w5: "HE80" },
    vlans: [vlanFrom(VLAN_LAN)],
    ports: [
      { name: "lan1", mode: "trunk",  vlan: 20 },
      { name: "lan2", mode: "access", vlan: 20 },
      { name: "lan3", mode: "access", vlan: 20 },
      { name: "lan4", mode: "access", vlan: 20 },
      { name: "lan5", mode: "access", vlan: 20 }
    ],
    aps: [
      { name: "ap-1", host: 2, model: "zyxel,nwa50ax-pro", read: null, port: "eth0", uplink: "wired", meshVlan: 20, mgmtTagged: false, ch2: 1, ch5: 149, enabled: true, link: { to: "router", port: "lan1" } }
    ],
    switches: [],
    leases: [],
    others: { on: false, items: [] },
    map: { pos: {}, bends: {}, planned: [], notes: [] },
    proton: { on: false, conf: "", bypass: "" },
    forwards: [],
    rules: []
  };
}
/* the VPN settings that count: nothing while it's switched off. Plans from before v0.4.0 have no switch, so a config means on. */
function vpnOf(spec){
  const p = spec.proton || {}, on = "on" in p ? !!p.on : !!String(p.conf || "").trim();
  return { on, conf: on ? p.conf || "" : "", bypass: on ? p.bypass || "" : "" };
}

/* ---------- helpers ---------- */
const q = s => "'" + String(s).replace(/'/g, "'\\''") + "'";
const splitList = s => String(s || "").split(/[\s,;]+/).map(x => x.trim()).filter(Boolean);
const isIPv4 = s => /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/.test(s);
const normMac = s => String(s || "").trim().toLowerCase().replace(/-/g, ":");
const isMac = s => /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(s);
const ip = (spec, vlanId, host) => `${spec.prefix}.${vlanId}.${host}`;
const gw = (spec, v) => ip(spec, v.id, 1);
const oneLine = s => String(s == null ? "" : s).replace(/[\r\n]+/g, " ");   // text that goes into a script comment
const isMesh = ap => ap.uplink === "mesh";
const apVlanId = (spec, ap) => isMesh(ap) ? ap.meshVlan : spec.mgmtVlan;
const apCh5 = (spec, ap) => isMesh(ap) ? spec.routerRadio.ch5 : ap.ch5;

/* what the router / an AP / a switch really is: a preset, what was read from it, or what the user typed */
function deviceInfo(dev, role){
  if (dev.model === "read" && !dev.read) return { board: "", name: "device (not read yet)", lan: [], wan: "", tested: false, source: "read" };
  if (dev.model === "read" && dev.read) return { board: dev.read.board || "", name: dev.read.model || dev.read.board || "device read", lan: dev.read.lan || [], wan: dev.read.wan || "", tested: !!(dev.read.preset && dev.read.preset.tested), source: "read" };
  const p = presetById(dev.model);
  if (p) return { board: p.id, name: p.name, lan: p.lan.slice(), wan: p.wan, tested: p.tested, source: "preset" };
  if (role === "router") return { board: "", name: "custom router", lan: splitList(dev.customLan), wan: (dev.customWan || "").trim(), tested: false, source: "custom" };
  return { board: "", name: "custom device", lan: splitList(dev.customLan || dev.port), wan: "", tested: false, source: "custom" };
}
const SWITCH_TYPES = { "managed-web": "Managed (its own web page)", "managed-openwrt": "Managed (runs OpenWrt)", "unmanaged": "Unmanaged" };
const isManaged = sw => sw.type === "managed-web" || sw.type === "managed-openwrt";
/* The port a thing plugs into, and what that port carries: { mode: access|trunk|unused|any, vlan, via } */
function portCarries(spec, to, port, seen){
  seen = seen || new Set();
  if (isWifiLink(to)) return { mode: "wifi", vlan: null, via: wifiLabel(to) };
  if (to === "router"){
    const p = spec.ports.find(x => x.name === port);
    return p ? { mode: p.mode, vlan: p.vlan, via: `router ${port}` } : null;
  }
  const sw = (spec.switches || []).find(x => x.name === to);
  if (!sw || seen.has(sw.name)) return null;
  seen.add(sw.name);
  if (isManaged(sw)){
    const p = (sw.ports || []).find(x => x.name === port);
    return p ? { mode: p.mode, vlan: p.vlan, via: `${sw.name} port ${port}` } : null;
  }
  // unmanaged: every port carries whatever its own uplink port carries
  const up = sw.link && sw.link.to ? portCarries(spec, sw.link.to, sw.link.port, seen) : null;
  return up ? Object.assign({}, up, { via: `${sw.name} (unmanaged, fed by ${up.via})`, unmanaged: true }) : { mode: "any", vlan: null, via: `${sw.name} (unmanaged, not connected)`, unmanaged: true };
}

function parseProton(conf){
  const t = String(conf || "");
  const get = k => { const m = t.match(new RegExp("^\\s*" + k + "\\s*=\\s*(.+?)\\s*$", "mi")); return m ? m[1] : ""; };
  const r = { privateKey: get("PrivateKey"), publicKey: get("PublicKey"), address: "", endpointHost: "", endpointPort: "" };
  const addrs = splitList(get("Address"));
  r.address = addrs.find(a => /^\d+\.\d+\.\d+\.\d+(\/\d+)?$/.test(a)) || "";
  if (r.address && !r.address.includes("/")) r.address += "/32";
  const ep = get("Endpoint");
  const m = ep.match(/^\[?([^\]]+?)\]?:(\d+)$/);
  if (m) { r.endpointHost = m[1]; r.endpointPort = m[2]; }
  r.ok = !!(r.privateKey && r.publicKey && r.address && r.endpointHost && r.endpointPort);
  return r;
}

/* ---------- port forwards ----------
   { on, name, proto: tcp|udp|both, port: "8443" or "21115-21119", to: reservation name ("" = use ip), ip, toPort: "" = same, from: "" = anyone } */
function parsePorts(s){
  const m = String(s == null ? "" : s).trim().match(/^(\d{1,5})(?:-(\d{1,5}))?$/);
  if (!m) return null;
  const from = +m[1], to = m[2] ? +m[2] : from;
  return from >= 1 && to <= 65535 && from <= to ? { from, to, text: from === to ? String(from) : `${from}-${to}` } : null;
}
const isSource = s => { const m = String(s).match(/^([\d.]+)(?:\/(\d{1,2}))?$/); return !!m && isIPv4(m[1]) && (m[2] === undefined || (+m[2] >= 1 && +m[2] <= 32)); };
/* where a forward really goes: address, VLAN, reservation and ports */
function forwardTarget(spec, f){
  const lease = f.to ? (spec.leases || []).find(l => l.name === f.to) || null : null;
  const addr = f.to ? (lease ? ip(spec, lease.vlan, lease.host) : "") : String(f.ip || "").trim();
  const vlan = lease ? spec.vlans.find(v => v.id === lease.vlan) || null : spec.vlans.find(v => addr.startsWith(`${spec.prefix}.${v.id}.`)) || null;
  const out = parsePorts(f.port);
  const inside = String(f.toPort || "").trim() ? parsePorts(f.toPort) : out;
  return { lease, addr, vlan, out, inside };
}
const PROTO_TEXT = { tcp: "TCP", udp: "UDP", both: "TCP+UDP" };
const protoUci = p => p === "both" ? "tcp udp" : p === "udp" ? "udp" : "tcp";
/* services that get attacked within hours of being opened to the internet */
const RISKY_PORTS = { 21: "FTP", 22: "SSH", 23: "Telnet", 53: "DNS", 139: "Windows file sharing", 445: "Windows file sharing", 1433: "a database", 3306: "a database", 3389: "Remote Desktop", 5432: "a database", 5900: "VNC", 6379: "a database", 8006: "Proxmox" };

/* ---------- analysis ---------- */
function analyze(spec){
  const errors = [], warnings = [], infos = [];
  const V = spec.vlans;
  const byName = {}, byId = {};
  const nameRe = /^[a-z][a-z0-9_]{0,10}$/;

  if (!/^(25[0-5]|2[0-4]\d|1?\d?\d)\.(25[0-5]|2[0-4]\d|1?\d?\d)$/.test(spec.prefix)) errors.push("Address prefix must look like 10.10");
  if (/^10\.(0|1)$/.test(spec.prefix) || /^192\.168$/.test(spec.prefix)) warnings.push(`Prefix ${spec.prefix} is one of the common defaults that collide with hotels, VPNs and other networks.`);
  if (!/^[A-Za-z0-9-]{1,63}$/.test(spec.hostname)) errors.push("Router hostname: letters, digits and dashes only.");

  for (const v of V){
    const tag = `VLAN ${v.id} (${v.name})`;
    if (!Number.isInteger(v.id) || v.id < 2 || v.id > 254) errors.push(`${tag}: ID must be 2–254, because it is also the third number of the subnet.`);
    if (byId[v.id]) errors.push(`VLAN ID ${v.id} is used twice.`);
    byId[v.id] = v;
    if (!nameRe.test(v.name)) errors.push(`${tag}: name must be lowercase letters/digits, start with a letter, max 11 characters.`);
    if (byName[v.name]) errors.push(`VLAN name "${v.name}" is used twice.`);
    byName[v.name] = v;
    if (["wan","wan6","loopback","proton","vpn"].includes(v.name)) errors.push(`${tag}: "${v.name}" is reserved.`);
    if (v.dhcp){
      if (!(v.poolStart >= 2 && v.poolEnd <= 254 && v.poolStart <= v.poolEnd)) errors.push(`${tag}: DHCP pool must be within 2–254 and start ≤ end.`);
    }
    if (v.ssid){
      if (v.ssid.length > 32) errors.push(`${tag}: SSID is longer than 32 characters.`);
      if (v.psk.length < 8 || v.psk.length > 63) errors.push(`${tag}: Wi-Fi password must be 8–63 characters.`);
      if (/sae/.test(v.sec) && v.bands !== "5g" && v.name === "iot") warnings.push(`${tag}: many IoT devices cannot join WPA3 or transition mode; WPA2 (psk2) is the safe choice.`);
    }
    if (v.wifiOn && !v.ssid) errors.push(`${tag}: Wi-Fi is on but there is no SSID.`);
    if (v.internet === "proton" && v.name === "lan") warnings.push("Sending the primary network through Proton also sends your own devices through it.");
  }
  if (!byName.lan) errors.push('One VLAN must be named "lan". It becomes OpenWrt\'s default LAN (your primary network).');
  const mgmt = byId[spec.mgmtVlan];
  if (!mgmt) errors.push(`AP management VLAN ${spec.mgmtVlan} does not exist.`);
  const ssidCount = V.filter(v => v.ssid && v.wifiOn).length;
  if (ssidCount > 4) warnings.push(`${ssidCount} Wi-Fi networks are on. More than about 4 per radio wastes airtime on beacons.`);
  const ssids = V.filter(v => v.ssid).map(v => v.ssid);
  if (new Set(ssids).size !== ssids.length) errors.push("Two VLANs share the same SSID.");

  // Pi-holes
  const piholes = splitList(spec.piholes);
  const usesPihole = V.some(v => v.dns === "pihole");
  let piholeVlan = null;
  if (usesPihole){
    if (!piholes.length) errors.push("Some VLANs use Pi-hole DNS but no Pi-hole addresses are listed.");
    for (const p of piholes){
      if (!isIPv4(p)) { errors.push(`Pi-hole address "${p}" is not an IPv4 address.`); continue; }
      const v = V.find(v => p.startsWith(`${spec.prefix}.${v.id}.`));
      if (!v) errors.push(`Pi-hole ${p} is not inside any VLAN subnet.`);
      else if (piholeVlan && piholeVlan !== v) errors.push("All Pi-holes must be on the same VLAN.");
      else piholeVlan = v;
    }
  }
  const adminFrom = [];
  for (const x of splitList(spec.adminFrom)){
    if (!isIPv4(x)) { errors.push(`Router admin source "${x}" is not an IPv4 address.`); continue; }
    const v = V.find(v => x.startsWith(`${spec.prefix}.${v.id}.`));
    if (!v) errors.push(`Router admin source ${x} is not inside any VLAN subnet.`);
    else if (v.admin) infos.push(`${x} is on ${v.name}, which can already open the router admin; the extra rule is skipped.`);
    else adminFrom.push({ ip: x, v });
  }
  for (const d of splitList(spec.wanDns)) if (!isIPv4(d)) errors.push(`Router upstream DNS "${d}" is not an IPv4 address.`);

  // Proton
  const usesProton = V.some(v => v.internet === "proton");
  const vpn = vpnOf(spec);
  const proton = parseProton(vpn.conf);
  if (usesProton && !vpn.on) errors.push(`VPN for the router is off, but ${V.filter(v => v.internet === "proton").map(v => v.name).join(" and ")} ${V.filter(v => v.internet === "proton").length > 1 ? "are" : "is"} set to go through it. Turn the VPN on, or change Internet to Direct.`);
  else if (usesProton && !proton.ok) errors.push("A VLAN is set to go out through the VPN, but the WireGuard config is missing or incomplete (needs PrivateKey, Address, PublicKey, Endpoint).");
  const bypass = splitList(vpn.bypass);
  for (const b of bypass){
    if (!isIPv4(b)) errors.push(`Proton bypass "${b}" is not an IPv4 address.`);
    else if (!V.some(v => v.internet === "proton" && b.startsWith(`${spec.prefix}.${v.id}.`))) warnings.push(`Proton bypass ${b} is not on a Proton-routed VLAN, so it does nothing.`);
  }

  // Ports
  const pn = new Set();
  let adminAccess = false;
  for (const p of spec.ports){
    if (!/^[a-z0-9.]+$/i.test(p.name)) errors.push(`Port name "${p.name}" looks wrong.`);
    if (pn.has(p.name)) errors.push(`Port ${p.name} is listed twice.`);
    pn.add(p.name);
    if (p.mode !== "unused" && !byId[p.vlan]) errors.push(`Port ${p.name} uses VLAN ${p.vlan}, which does not exist.`);
    if (p.mode !== "unused" && byId[p.vlan] && byId[p.vlan].admin && byId[p.vlan].dhcp) adminAccess = true;
  }
  if (!adminAccess) errors.push("No router port gives untagged access to a VLAN with router admin access and DHCP. You would lock yourself out after the script runs.");
  const rInfo = deviceInfo(spec.router || { model: "custom" }, "router");
  if (spec.router && spec.router.model === "read" && !spec.router.read) errors.push("Router is set to \"Read from device\" but nothing has been read yet. Paste the device output in Hardware, or pick a model.");
  if (rInfo.lan.length) for (const p of spec.ports) if (!rInfo.lan.includes(p.name)) errors.push(`Router port ${p.name} isn't on the ${rInfo.name} (its LAN ports are ${rInfo.lan.join(", ")}).`);
  if (rInfo.wan && spec.ports.some(p => p.name === rInfo.wan)) errors.push(`${rInfo.wan} is the router's WAN port; it can't also be a LAN port.`);
  if (!rInfo.tested) infos.push(`The router (${rInfo.name}) hasn't been tested with this tool yet. The script still checks every port before changing anything. Read the dry run.`);

  // Leases
  const used = {};
  const mark = (addr, who) => { if (used[addr]) errors.push(`${addr} is used by both ${used[addr]} and ${who}.`); else used[addr] = who; };
  for (const v of V) mark(gw(spec, v), `router (${v.name})`);
  for (const a of spec.aps) if (byId[apVlanId(spec, a)]) mark(ip(spec, apVlanId(spec, a), a.host), `AP ${a.name}`);
  const macs = {};
  const skipped = [];
  for (const l of spec.leases){
    const v = byId[l.vlan];
    if (!v){ errors.push(`Reservation ${l.name}: VLAN ${l.vlan} does not exist.`); continue; }
    if (!/^[A-Za-z0-9-]{1,63}$/.test(l.name)) errors.push(`Reservation name "${l.name}": letters, digits and dashes only.`);
    if (!(l.host >= 2 && l.host <= 254)) errors.push(`Reservation ${l.name}: host number must be 2–254.`);
    const addr = ip(spec, v.id, l.host);
    mark(addr, l.name);
    if (v.dhcp && l.host >= v.poolStart && l.host <= v.poolEnd) warnings.push(`${l.name} (${addr}) is inside the DHCP pool. It works, but keeping statics out of the pool is cleaner.`);
    const m = normMac(l.mac);
    if (!m){ skipped.push(l.name); continue; }
    if (!isMac(m)) errors.push(`Reservation ${l.name}: "${l.mac}" is not a MAC address.`);
    if (macs[m]) errors.push(`MAC ${m} is used by both ${macs[m]} and ${l.name}.`);
    macs[m] = l.name;
  }
  if (skipped.length) infos.push(`Reservations without a MAC are left out of the script for now: ${skipped.join(", ")}.`);

  // APs
  const apNames = new Set();
  for (const a of spec.aps){
    if (!/^[A-Za-z0-9-]{1,63}$/.test(a.name)) errors.push(`AP name "${a.name}": letters, digits and dashes only.`);
    if (apNames.has(a.name)) errors.push(`AP name ${a.name} is used twice.`);
    apNames.add(a.name);
    if (!(a.host >= 2 && a.host <= 254)) errors.push(`AP ${a.name}: host number must be 2–254.`);
    if (a.model === "read" && !a.read) errors.push(`AP ${a.name} is set to "Read from device" but nothing has been read yet.`);
    { const d = deviceInfo(a, "ap"); if (a.enabled && !isMesh(a) && d.source !== "custom" && d.lan.length && !d.lan.includes(a.port)) errors.push(`AP ${a.name}: port ${a.port} isn't on the ${d.name} (it has ${d.lan.join(", ")}).`);
      if (a.enabled && !d.tested) infos.push(`AP ${a.name} (${d.name}) hasn't been tested with this tool yet. Read its dry run before applying.`); }
    const av = byId[apVlanId(spec, a)];
    if (!av) errors.push(`AP ${a.name}: VLAN ${apVlanId(spec, a)} does not exist.`);
    else if (av.dhcp && a.host >= av.poolStart && a.host <= av.poolEnd) errors.push(`AP ${a.name} (.${a.host}) is inside the ${av.name} DHCP pool.`);
    if (a.enabled && isMesh(a)){
      if (!spec.routerRadio.on) errors.push(`AP ${a.name} uses a mesh uplink, so the router's own Wi-Fi must be on.`);
      if (a.ch5 !== spec.routerRadio.ch5) infos.push(`AP ${a.name} meshes on 5 GHz, so its 5 GHz radio follows the router's channel (${spec.routerRadio.ch5}) instead of ${a.ch5}.`);
      if (av && !av.ssid) warnings.push(`AP ${a.name} meshes into ${av.name}, which has no SSID, so it would broadcast nothing.`);
      if (av) warnings.push(`AP ${a.name} is on a mesh uplink: it carries only ${av.name} (VLAN ${av.id}). Other networks are served by the router's own Wi-Fi until the AP is wired. Its address is ${ip(spec, av.id, a.host)} while meshed.`);
      if (String(spec.meshKey || "").length < 8) errors.push("Mesh password must be at least 8 characters.");
    }
  }
  // Switches
  const swNames = new Set();
  for (const sw of (spec.switches || [])){
    if (!/^[A-Za-z0-9-]{1,63}$/.test(sw.name)) errors.push(`Switch name "${sw.name}": letters, digits and dashes only.`);
    if (swNames.has(sw.name) || apNames.has(sw.name) || sw.name === "router") errors.push(`Name ${sw.name} is used twice.`);
    swNames.add(sw.name);
    if (!SWITCH_TYPES[sw.type]) errors.push(`Switch ${sw.name}: unknown type.`);
    if (isManaged(sw)){
      if (!mgmt) continue;
      if (!(sw.host >= 2 && sw.host <= 254)) errors.push(`Switch ${sw.name}: host number must be 2–254.`);
      else { mark(ip(spec, mgmt.id, sw.host), `switch ${sw.name}`); if (mgmt.dhcp && sw.host >= mgmt.poolStart && sw.host <= mgmt.poolEnd) errors.push(`Switch ${sw.name} (.${sw.host}) is inside the ${mgmt.name} DHCP pool.`); }
      const names = new Set();
      for (const p of (sw.ports || [])){
        if (names.has(p.name)) errors.push(`Switch ${sw.name}: port ${p.name} is listed twice.`);
        names.add(p.name);
        if (p.mode !== "unused" && !byId[p.vlan]) errors.push(`Switch ${sw.name} port ${p.name} uses VLAN ${p.vlan}, which does not exist.`);
      }
      const up = (sw.ports || []).find(p => p.name === sw.uplinkPort);
      if (!up) errors.push(`Switch ${sw.name}: pick which of its ports goes to ${sw.link && sw.link.to ? sw.link.to : "the router"} (Uplink port).`);
      else if (up.mode !== "trunk") errors.push(`Switch ${sw.name}: its uplink port ${up.name} must be a trunk so every network reaches it.`);
      else if (!(sw.ports || []).some(p => p.mode !== "unused" && p.vlan === mgmt.id) && up.vlan !== mgmt.id) infos.push(`Switch ${sw.name}: its management address is on VLAN ${mgmt.id}, tagged on the uplink.`);
      if (sw.type === "managed-openwrt" && sw.model === "read" && !sw.read) errors.push(`Switch ${sw.name} is set to "Read from device" but nothing has been read yet.`);
      if (sw.type === "managed-openwrt") { const d = deviceInfo(sw, "switch"); if (d.lan.length) for (const p of sw.ports || []) if (!d.lan.includes(p.name)) errors.push(`Switch ${sw.name}: port ${p.name} isn't on the ${d.name} (its ports are ${d.lan.join(", ")}).`); }
      if (up && sw.link && sw.link.to){
        const feed = portCarries(spec, sw.link.to, sw.link.port);
        if (feed && feed.mode === "trunk" && feed.vlan !== up.vlan) warnings.push(`Switch ${sw.name}: ${feed.via} sends VLAN ${feed.vlan} untagged but the switch's uplink port expects VLAN ${up.vlan} untagged. Make them match.`);
      }
    }
  }
  // Links: what plugs in where
  const plugged = {};
  const linkCheck = (who, link, needTrunk, needWifiOk) => {
    if (!link || !link.to) return null;
    if (isWifiLink(link.to)){
      if (!needWifiOk) { errors.push(`${who} can't use a Wi-Fi uplink. For an AP without a cable, set its Uplink to Mesh.`); return null; }
      const apn = wifiApOf(link.to);
      if (apn){
        const ap = spec.aps.find(x => x.name === apn);
        if (!ap) { errors.push(`${who} connects through ${apn}, which isn't an AP in this plan.`); return null; }
        if (!ap.enabled) warnings.push(`${who} connects through ${apn}, which is turned off.`);
      }
      return { mode: "wifi", vlan: null, via: wifiLabel(link.to), ap: apn };
    }
    if (link.to !== "router" && !swNames.has(link.to)) { errors.push(`${who} connects to "${link.to}", which isn't the router or a switch in this plan.`); return null; }
    const sw = (spec.switches || []).find(x => x.name === link.to);
    const managedOrRouter = link.to === "router" || (sw && isManaged(sw));
    const feed = portCarries(spec, link.to, link.port);
    if (managedOrRouter){
      if (!feed){ errors.push(`${who} connects to ${link.to} port "${link.port}", which isn't in the plan.`); return null; }
      const key = link.to + "|" + link.port;
      if (plugged[key]) warnings.push(`${who} and ${plugged[key]} are both on ${feed.via}. One port, one cable: add a switch between them.`);
      else plugged[key] = who;
      if (feed.mode === "unused") errors.push(`${who} is on ${feed.via}, which is set to Unused.`);
    }
    return feed;
  };
  for (const a of spec.aps){
    if (!a.enabled || isMesh(a)) continue;
    const feed = linkCheck(`AP ${a.name}`, a.link, true);
    if (!feed || feed.mode === "any") continue;
    if (feed.mode === "access") errors.push(`AP ${a.name} is on ${feed.via}, an access port. An AP needs a trunk so all its Wi-Fi networks reach it.`);
    else if (feed.mode === "trunk" && mgmt){
      if (!a.mgmtTagged && feed.vlan !== mgmt.id) errors.push(`AP ${a.name}: ${feed.via} sends VLAN ${feed.vlan} untagged, but the AP expects management (VLAN ${mgmt.id}) untagged. Change the port's VLAN to ${mgmt.id}, or tick Mgmt tagged on the AP.`);
      if (a.mgmtTagged && feed.vlan === mgmt.id) warnings.push(`AP ${a.name}: Mgmt tagged is on, but ${feed.via} sends management untagged. Untick Mgmt tagged.`);
    }
    if (feed.unmanaged && feed.mode === "trunk") infos.push(`AP ${a.name} sits behind an unmanaged switch. That works: the switch passes the tagged networks through, but every device plugged into that switch lands on VLAN ${feed.vlan}.`);
  }
  for (const sw of (spec.switches || [])){
    if (!sw.link || !sw.link.to) { infos.push(`Switch ${sw.name} isn't connected to anything yet, so it floats on the map.`); continue; }
    if (sw.link.to === sw.name) { errors.push(`Switch ${sw.name} can't connect to itself.`); continue; }
    const feed = linkCheck(`Switch ${sw.name}`, sw.link, isManaged(sw));
    if (!feed) continue;
    if (isManaged(sw) && feed.mode === "access") errors.push(`Switch ${sw.name} is on ${feed.via}, an access port. A managed switch needs a trunk to carry more than one network.`);
    if (!isManaged(sw) && feed.mode === "access" && byId[feed.vlan]) infos.push(`Switch ${sw.name} (unmanaged): everything plugged into it lands on VLAN ${feed.vlan} (${byId[feed.vlan].name}).`);
    if (!isManaged(sw) && feed.mode === "trunk") warnings.push(`Switch ${sw.name} (unmanaged) is on a trunk (${feed.via}). Devices on it land on VLAN ${feed.vlan}, and every tagged network also reaches every port. Fine for APs behind it; use an access port if only ordinary devices plug in.`);
  }
  // a switch chain that leads back to itself
  for (const sw of (spec.switches || [])){
    let cur = sw, hops = 0;
    while (cur && cur.link && cur.link.to && cur.link.to !== "router" && hops < 64){
      cur = (spec.switches || []).find(x => x.name === cur.link.to); hops++;
      if (cur === sw){ errors.push(`Switch ${sw.name} connects back to itself through other switches. That's a loop: each switch needs one path towards the router.`); break; }
    }
  }
  let wifiMacs = 0;
  for (const l of spec.leases){
    const feed = linkCheck(l.name, l.link, false, true);
    if (feed && feed.mode === "wifi"){
      const v = byId[l.vlan];
      if (v && (!v.ssid || !v.wifiOn)) warnings.push(`${l.name} is set to ${feed.via}, but VLAN ${l.vlan} (${v.name}) has no Wi-Fi network turned on.`);
      const ap = feed.ap ? spec.aps.find(x => x.name === feed.ap) : null;
      if (ap && isMesh(ap) && ap.meshVlan !== l.vlan) warnings.push(`${l.name} connects through ${ap.name}, but a meshed AP only serves VLAN ${ap.meshVlan}.`);
      if (l.mac) wifiMacs++;
      continue;
    }
    if (!feed || !feed.vlan) continue;
    if (feed.mode === "trunk" || feed.mode === "access"){
      if (feed.vlan !== l.vlan) warnings.push(`${l.name} is plugged into ${feed.via}, which puts it on VLAN ${feed.vlan}, but its reservation is on VLAN ${l.vlan}. It will get an address from VLAN ${feed.vlan} instead.`);
    }
  }

  if (wifiMacs) infos.push(`Wi-Fi reservations: phones, tablets and laptops use a random "private" MAC address on each network by default. Turn that off for your network on the device, or its reservation won't match.`);

  const radios = [];
  if (spec.routerRadio.on) radios.push(["router", spec.routerRadio.ch2, spec.routerRadio.ch5]);
  for (const a of spec.aps) if (a.enabled) radios.push([a.name, a.ch2, apCh5(spec, a)]);
  for (let i = 0; i < radios.length; i++) for (let j = i + 1; j < radios.length; j++){
    if (radios[i][1] === radios[j][1]) warnings.push(`${radios[i][0]} and ${radios[j][0]} share 2.4 GHz channel ${radios[i][1]}.`);
    if (radios[i][2] === radios[j][2] && !spec.aps.some(a => a.enabled && isMesh(a) && (a.name === radios[i][0] || a.name === radios[j][0]))) warnings.push(`${radios[i][0]} and ${radios[j][0]} share 5 GHz channel ${radios[i][2]}.`);
  }
  for (const r of radios){
    if (![1,6,11].includes(Number(r[1]))) warnings.push(`${r[0]}: 2.4 GHz channel ${r[1]} overlaps its neighbours. Use 1, 6 or 11.`);
    if (Number(r[2]) >= 52 && Number(r[2]) <= 144) infos.push(`${r[0]}: 5 GHz channel ${r[2]} is a DFS (radar) channel. It works; the AP just waits about a minute before using it and may hop if it hears radar.`);
  }

  // Rules
  for (const r of spec.rules){
    if (!r.on) continue;
    if (!byName[r.src] || !byName[r.dest]) errors.push(`Rule "${r.name}": source/destination VLAN missing.`);
    if (r.destIp && !isIPv4(r.destIp)) errors.push(`Rule "${r.name}": destination IP is not valid.`);
    if (r.port && !/^\d+(-\d+)?$/.test(r.port)) errors.push(`Rule "${r.name}": port must be a number or a range like 8000-8100.`);
  }

  // Port forwards
  const forwards = [];
  for (const f of spec.forwards || []){
    if (!f.on) continue;
    const who = `Port forward "${f.name || "(no name)"}"`;
    const before = errors.length;
    const t = forwardTarget(spec, f);
    if (!String(f.name || "").trim()) errors.push("A port forward has no name.");
    if (!PROTO_TEXT[f.proto]) errors.push(`${who}: protocol must be TCP, UDP or both.`);
    if (!t.out) errors.push(`${who}: outside port must be a number from 1 to 65535, or a range like 21115-21119.`);
    else if (!t.inside) errors.push(`${who}: inside port must be a number from 1 to 65535, or blank for the same port.`);
    else if (t.out.from !== t.out.to && t.inside.text !== t.out.text) errors.push(`${who}: a range keeps its port numbers, so leave the inside port blank.`);
    else if (t.out.from === t.out.to && t.inside.from !== t.inside.to) errors.push(`${who}: one outside port can't go to a range of inside ports.`);
    if (f.to && !t.lease) errors.push(`${who} goes to "${f.to}", which isn't in DHCP reservations.`);
    else if (!f.to && !t.addr) errors.push(`${who}: pick a device, or type its address.`);
    else if (!isIPv4(t.addr)) errors.push(`${who}: "${t.addr}" is not an IPv4 address.`);
    else if (!t.vlan) errors.push(`${who}: ${t.addr} is not inside any VLAN subnet.`);
    else if (spec.vlans.some(v => gw(spec, v) === t.addr)) errors.push(`${who} goes to the router itself, which would open the router to the internet. Use a VPN such as Tailscale to manage it remotely.`);
    else if (/\.(0|255)$/.test(t.addr)) errors.push(`${who}: ${t.addr} isn't a device address.`);
    const from = splitList(f.from);
    for (const x of from) if (!isSource(x)) errors.push(`${who}: "${x}" in Only from is not an IPv4 address or a range like 203.0.113.0/24.`);
    if (from.length > 1) errors.push(`${who}: Only from takes one address or range. Add a second forward for another one.`);
    if (errors.length > before) continue;

    for (const o of forwards){
      const protoClash = o.f.proto === "both" || f.proto === "both" || o.f.proto === f.proto;
      if (!protoClash || o.t.out.to < t.out.from || o.t.out.from > t.out.to) continue;
      if (o.from && from[0] && o.from !== from[0]) continue;   // same port, different allowed sources
      errors.push(`Port forwards "${o.f.name}" and "${f.name}" both use outside port ${t.out.text}. Each outside port can go to one device.`);
    }
    const infra = spec.aps.some(a => byId[apVlanId(spec, a)] && ip(spec, apVlanId(spec, a), a.host) === t.addr) || (mgmt && (spec.switches || []).some(sw => isManaged(sw) && ip(spec, mgmt.id, sw.host) === t.addr));
    if (infra) warnings.push(`${who} goes to one of your APs or switches. That opens its admin page to the internet.`);
    const risky = Object.keys(RISKY_PORTS).map(Number).find(p => p >= t.inside.from && p <= t.inside.to);
    if (risky && !from.length) warnings.push(`${who} opens ${RISKY_PORTS[risky]} (port ${risky}) to the whole internet, and bots will find it within hours. A VPN such as Tailscale is safer, or limit it with Only from.`);
    if (t.lease && !isMac(normMac(t.lease.mac))) warnings.push(`${who}: ${t.lease.name} has no MAC address in DHCP reservations yet, so it may not be at ${t.addr}. Add its MAC.`);
    if (!t.lease && !spec.leases.some(l => byId[l.vlan] && ip(spec, l.vlan, l.host) === t.addr)) warnings.push(`${who}: ${t.addr} has no DHCP reservation. If the device's address changes, the forward goes to whatever gets that address next.`);
    if (t.vlan.internet === "none") warnings.push(`${who}: ${t.vlan.name} has no internet on purpose, but this lets the internet start connections to ${t.addr}.`);
    forwards.push({ f, t, from: from[0] || "", vpn: t.vlan.internet === "proton" && !bypass.includes(t.addr) });
  }
  if (forwards.length) infos.push(`Port forwards on: ${forwards.map(x => `${x.f.name} (${PROTO_TEXT[x.f.proto]} ${x.t.out.text} to ${x.t.addr}${x.t.inside.text !== x.t.out.text ? ":" + x.t.inside.text : ""})`).join(", ")}. They work once this router is connected to the modem and has a public address.`);

  if (spec.revert === "none") warnings.push("The revert timer is off. If a change locks you out, the device won't go back to the old settings by itself. You'd need failsafe mode or a factory reset.");
  if (spec.benchMode) infos.push("Bench mode is on: devices get the router as their DNS server, so things resolve before the Pi-holes move over. Turn it off on cutover day and re-run the scripts.");

  return { errors, warnings, infos, byName, byId, mgmt, piholes, piholeVlan, proton, usesProton, bypass, adminFrom, forwards, rInfo };
}

/* ---------- safe apply ----------
   Every script keeps a copy of the settings it replaces. Unless the new ones are confirmed in time, the device puts
   the old ones back and reboots. These two files go onto the device as they are (plain /bin/sh). */
const SAFE_TOOL = [
  "#!/bin/sh",
  "# potato-safe: puts the old settings back unless the new ones are confirmed. Installed by Potato Tornado.",
  "#   potato-safe confirm   keep the new settings",
  "#   potato-safe restore   go back to the settings from before the last change, now",
  "#   potato-safe status    show whether it is waiting for a confirm",
  "S=/etc/potato-safe",
  "STATE=/etc/netplan-generated.state",
  'CFGS="system network wireless dhcp firewall pbr"',
  'SVCS="dnsmasq odhcpd firewall"   # the AP and switch scripts turn these off',
  'note() { echo "$*"; logger -t potato-safe "$*" 2>/dev/null; return 0; }',
  "",
  "save() {   # $1 = minutes to wait for a confirm, 0 = no timer",
  '  case "$1" in ""|*[!0-9]*) return 1;; esac',
  "  # while a change is unconfirmed, keep the older copy: it is the last one known to work",
  "  if [ ! -f $S/pending ]; then",
  "    umask 077",
  "    rm -rf $S/new; mkdir -p $S/new/config && chmod 700 $S || return 1",
  "    for c in $CFGS; do",
  '      if [ -f "/etc/config/$c" ]; then cp -p "/etc/config/$c" $S/new/config/ || return 1; fi',
  "    done",
  "    if [ -f $STATE ]; then cp -p $STATE $S/new/state || return 1; fi",
  '    for s in $SVCS; do [ -x "/etc/init.d/$s" ] && "/etc/init.d/$s" enabled && echo "$s"; done > $S/new/enabled',
  "    echo ok > $S/new/complete && sync || return 1",
  "    [ -s $S/new/complete ] || return 1",
  "    rm -rf $S/old; if [ -d $S/good ]; then mv $S/good $S/old || return 1; fi",
  "    mv $S/new $S/good || return 1",
  "    rm -rf $S/old",
  "  fi",
  "  rm -f $S/last",
  '  if [ "$1" = 0 ]; then rm -f $S/pending; else echo "$1" > $S/pending && [ -s $S/pending ] || return 1; fi',
  "  sync",
  "}",
  "",
  "restore() {",
  '  [ -s $S/good/complete ] || { echo "There are no saved settings to go back to."; return 1; }',
  "  # from here on a power cut is fine: the next boot sees this file and finishes the job",
  "  if [ -f $S/pending ]; then mv $S/pending $S/restoring; else echo 1 > $S/restoring; fi",
  "  sync",
  "  for f in $S/good/config/*; do",
  '    n=$(basename "$f"); cp -p "$f" "/etc/config/.$n.new" && mv "/etc/config/.$n.new" "/etc/config/$n"',
  "  done",
  "  if [ -f $S/good/state ]; then cp -p $S/good/state $STATE; else rm -f $STATE; fi",
  "  for s in $SVCS; do",
  '    [ -x "/etc/init.d/$s" ] || continue',
  '    if grep -qx "$s" $S/good/enabled; then "/etc/init.d/$s" enable; else "/etc/init.d/$s" disable; fi',
  "  done",
  '  echo "The old settings were put back: $(date)" > $S/last',
  "  sync; rm -f $S/restoring; sync",
  '  note "Old settings are back. Rebooting."',
  "  reboot",
  "}",
  "",
  'case "$1" in',
  '  save) save "$2";;',
  "  confirm)",
  "    if mv $S/pending $S/confirmed 2>/dev/null; then sync; note \"Confirmed. The new settings stay.\"",
  '    elif [ -f $S/restoring ]; then echo "Too late: the old settings are being put back."; exit 1',
  '    elif [ -f $S/last ]; then echo "Nothing to confirm. $(cat $S/last)"; exit 1',
  '    else echo "Nothing to confirm: no timer is running."; fi;;',
  "  restore) restore;;",
  "  timer)",
  "    if [ -f $S/restoring ]; then restore; exit; fi",
  "    [ -f $S/pending ] || exit 0",
  "    sleep $(( $(cat $S/pending) * 60 ))",
  '    [ -f $S/pending ] && { note "Not confirmed in time."; restore; };;',
  "  status)",
  '    if [ -f $S/restoring ]; then echo "Putting the old settings back."',
  '    elif [ -f $S/pending ]; then echo "New settings are waiting for a confirm ($(cat $S/pending) minutes from power-on). Keep them: potato-safe confirm"',
  '    else echo "No timer is running."; [ ! -f $S/last ] || cat $S/last; fi;;',
  '  *) echo "Use: potato-safe confirm | restore | status"; exit 2;;',
  "esac"
].join("\n");
const SAFE_INIT = [
  "#!/bin/sh /etc/rc.common",
  "# runs the potato-safe timer after a boot, if a change is waiting for a confirm",
  "START=15",
  "USE_PROCD=1",
  "start_service() {",
  "  [ -f /etc/potato-safe/pending ] || [ -f /etc/potato-safe/restoring ] || return 0",
  "  procd_open_instance",
  "  procd_set_param command /usr/sbin/potato-safe timer",
  "  procd_close_instance",
  "}"
].join("\n");
const ROUTER_MINUTES = 10, AP_MINUTES = 20;
const REVERT_CHOICES = [["default", `Default: ${ROUTER_MINUTES} minutes for the router, ${AP_MINUTES} for APs and switches`], ["5", "5 minutes"], ["8", "8 minutes"], ["30", "30 minutes"], ["60", "60 minutes"], ["none", "No timer"]];
/* minutes a device waits for a confirm; 0 = no timer */
function revertMinutes(spec, role){
  const r = String(spec.revert || "default");
  if (r === "none") return 0;
  return ["5", "8", "30", "60"].includes(r) ? +r : role === "router" ? ROUTER_MINUTES : AP_MINUTES;
}

/* ---------- shared script pieces ---------- */
/* role "router": the timer is always on. role "ap" (and switches): off for the first setup on a bench, on after that. */
function header(lines, title, a, role, spec){
  const first = role !== "router", mins = revertMinutes(spec, role);
  lines.push("#!/bin/sh",
    `# ${oneLine(title)}`,
    `# Generated ${new Date().toISOString().replace("T"," ").slice(0,16)} UTC by Potato Tornado Home Network Planner v${PT_VERSION}.`,
    "# Contains Wi-Fi passwords" + (a.usesProton ? " and a VPN private key" : "") + ": delete it from /tmp and your Downloads when you're done.",
    "#",
    "#   sh SCRIPT --dry-run   shows what would change (saved to /tmp/netplan-dryrun.txt), applies nothing",
    "#   sh SCRIPT             installs packages if needed, applies everything, then reboots",
    "#",
    mins ? `# After the reboot, run: potato-safe confirm   within ${mins} minutes, or the old settings come back by themselves.`
         : "# The revert timer is off in the plan. To go back to the old settings by hand: potato-safe restore",
    ...(first && mins ? ["# The very first run on a device has no timer, because you still have to move it to its place."] : []),
    "#   --timer=MINUTES       wait longer or shorter for the confirm",
    "#   --no-timer            don't go back by itself (potato-safe restore still works)",
    "#",
    "# Running it again rebuilds the same config, so edit the plan and re-run instead of editing by hand.",
    "",
    "DRY=0; TIMER=",
    'for arg in "$@"; do',
    '  case "$arg" in',
    "    --dry-run) DRY=1;;",
    "    --no-timer) TIMER=0;;",
    "    --timer=*)",
    "      TIMER=${arg#--timer=}",
    '      case "$TIMER" in ""|*[!0-9]*|0*|?????*) echo "ERROR: $arg: use whole minutes, for example --timer=30. Nothing was changed." >&2; exit 2;; esac;;',
    '    *) echo "ERROR: unknown option: $arg. Use --dry-run, --timer=MINUTES or --no-timer. Nothing was changed." >&2; exit 2;;',
    "  esac",
    "done",
    "# Keep going if the SSH session drops (e.g. you're connected over this router's Wi-Fi, which restarts mid-run).",
    "# Progress is also written to /tmp/netplan-setup.log.",
    "LOG=/tmp/netplan-setup.log; : > \"$LOG\"",
    "[ \"$DRY\" = 0 ] && trap '' HUP PIPE",
    'CFGS="system network wireless dhcp firewall pbr"',
    "STATE=/etc/netplan-generated.state",
    'NEW=/tmp/netplan-state.new; : > "$NEW"',
    'say() { echo ">>> $*"; echo ">>> $*" >> "$LOG"; }',
    'track() { echo "$1 $2" >> "$NEW"; }',
    "# a timer from an earlier, unconfirmed run must not fire while this one is working",
    "safe_timer() { [ \"$DRY\" = 1 ] || [ ! -x /etc/init.d/potato-safe ] || /etc/init.d/potato-safe \"$1\" >/dev/null 2>&1; }",
    'die() { echo "ERROR: $*" >&2; echo "ERROR: $*" >> "$LOG"; for c in $CFGS; do [ -f "/etc/config/$c" ] && uci -q revert "$c"; done; safe_timer start; exit 1; }',
    first && mins ? `[ -n "$TIMER" ] || { [ -f "$STATE" ] && TIMER=${mins} || TIMER=0; }` : `[ -n "$TIMER" ] || TIMER=${mins}`,
    '[ ! -f /etc/potato-safe/restoring ] || { echo "ERROR: the old settings are being put back. Wait for the reboot, then try again." >&2; exit 1; }',
    "safe_timer stop",
    "");
}

function wifiBlock(L, spec, a, netNameFor, ch2, ch5, w2, w5, radiosOn){
  const P = s => L.push(s);
  if (!radiosOn){
    // the router's own Wi-Fi is off in the plan: switch off whatever radios there are, including none
    P('say "Wi-Fi off (set in the plan)"');
    P(String.raw`for r in $(uci -X show wireless 2>/dev/null | sed -n "s/^wireless\.\([^.=]*\)=wifi-device$/\1/p"); do uci set "wireless.$r.disabled=1"; done`);
    P(String.raw`for s in $(uci -X show wireless 2>/dev/null | sed -n "s/^wireless\.\([^.=]*\)=wifi-iface$/\1/p"); do uci delete "wireless.$s"; done`);
    P("");
    return;
  }
  P('say "Wi-Fi"');
  P(String.raw`for s in $(uci -X show wireless 2>/dev/null | sed -n "s/^wireless\.\([^.=]*\)=wifi-iface$/\1/p"); do uci delete "wireless.$s"; done`);
  P('R2=""; R5=""');
  P(String.raw`for r in $(uci -X show wireless 2>/dev/null | sed -n "s/^wireless\.\([^.=]*\)=wifi-device$/\1/p"); do`);
  P('  case "$(uci -q get "wireless.$r.band")" in 2g) R2="$r";; 5g) R5="$r";; esac');
  P("done");
  P('[ -n "$R2" ] && [ -n "$R5" ] || die "could not find a 2.4 GHz and a 5 GHz radio. If this router has no Wi-Fi, turn off the router\'s own Wi-Fi in the plan (General)"');
  P(`uci set wireless.$R2.country=${q(spec.country)}`);
  P(`uci set wireless.$R2.channel=${q(ch2)}`);
  P(`uci set wireless.$R2.htmode=${q(w2)}`);
  P(`uci set wireless.$R2.disabled='0'`);
  P(`uci set wireless.$R5.country=${q(spec.country)}`);
  P(`uci set wireless.$R5.channel=${q(ch5)}`);
  P(`uci set wireless.$R5.htmode=${q(w5)}`);
  P(`uci set wireless.$R5.disabled='0'`);
  for (const v of spec.vlans){
    if (!v.ssid) continue;
    const bands = v.bands === "both" ? ["2g","5g"] : [v.bands];
    for (const b of bands){
      const sec = `wl_${v.name}_${b}`;
      const S = (k, val) => P(`uci set wireless.${sec}.${k}=${q(val)}`);
      P(`uci set wireless.${sec}=wifi-iface`);
      P(`uci set wireless.${sec}.device="$${b === "2g" ? "R2" : "R5"}"`);
      S("network", netNameFor(v));
      S("mode", "ap");
      S("ssid", v.ssid);
      S("encryption", v.sec);
      S("key", v.psk);
      if (v.isolate) S("isolate", "1");
      if (v.roaming){
        S("ieee80211r", "1");
        S("mobility_domain", spec.mobilityDomain);
        S("ft_over_ds", "0");
        P(`[ "$FULLWPAD" = 1 ] && { uci set wireless.${sec}.ieee80211k='1'; uci set wireless.${sec}.bss_transition='1'; }`);
      }
      S("disabled", v.wifiOn ? "0" : "1");
    }
  }
  P('[ "$FULLWPAD" = 1 ] || echo "NOTE: full wpad is not installed yet, so 802.11k/v are left off. Re-run once it is."');
  P("");
}

function meshIface(L, spec, v, netName){
  const sec = `wl_mesh_${v.id}`;
  const S = (k, val) => L.push(`uci set wireless.${sec}.${k}=${q(val)}`);
  L.push(`uci set wireless.${sec}=wifi-iface`);
  L.push(`uci set wireless.${sec}.device="$R5"`);
  S("mode", "mesh");
  S("mesh_id", `${spec.meshId}-${v.id}`);
  S("encryption", "sae");
  S("key", spec.meshKey);
  S("mesh_fwding", "1");
  S("mesh_rssi_threshold", "0");
  S("network", netName);
}

function finish(L, addr, what){
  L.push('if [ "$DRY" = 1 ]; then',
    '  for c in $CFGS; do [ -f "/etc/config/$c" ] && uci changes "$c"; done > /tmp/netplan-dryrun.txt 2>&1',
    '  for c in $CFGS; do [ -f "/etc/config/$c" ] && uci -q revert "$c"; done',
    '  rm -f "$NEW"',
    '  say "Dry run done. Nothing was applied. Proposed changes: /tmp/netplan-dryrun.txt ($(wc -l < /tmp/netplan-dryrun.txt) lines)"',
    "  exit 0",
    "fi",
    "",
    "# ---- keep a copy of the current settings, and go back to it unless the new ones are confirmed ----",
    'say "Saving the current settings"',
    "cat > /usr/sbin/potato-safe <<'POTATO_SAFE_END'", SAFE_TOOL, "POTATO_SAFE_END",
    "cat > /etc/init.d/potato-safe <<'POTATO_SAFE_END'", SAFE_INIT, "POTATO_SAFE_END",
    "chmod 755 /usr/sbin/potato-safe /etc/init.d/potato-safe && /etc/init.d/potato-safe enable",
    "# a firmware upgrade keeps only listed files; without this one, later runs can't clean up after this one",
    'grep -qxF "$STATE" /etc/sysupgrade.conf 2>/dev/null || { [ -z "$(tail -c1 /etc/sysupgrade.conf 2>/dev/null)" ] || echo >> /etc/sysupgrade.conf; echo "$STATE" >> /etc/sysupgrade.conf; }',
    '/usr/sbin/potato-safe save "$TIMER" || die "could not save the current settings (is the flash full? check: df -h /overlay). Nothing was changed."',
    "",
    'for c in $CFGS; do [ -f "/etc/config/$c" ] && uci commit "$c"; done',
    'mv "$NEW" "$STATE"');
  if (what) L.push(what);
  L.push('say "Applied. Rebooting in 5 seconds (about 2 minutes to come back)."',
    'if [ "$TIMER" -gt 0 ]; then',
    `  say "Then you have $TIMER minutes. Check that everything works and keep it with: ssh root@${addr} potato-safe confirm"`,
    '  say "If you don\'t, or can\'t get in, it puts the old settings back and reboots by itself."',
    "else",
    `  say "No timer this time. To go back to the old settings by hand: ssh root@${addr} potato-safe restore"`,
    "fi",
    "sync", "sleep 5", "reboot", "");
}

/* ---------- router script ---------- */
function genRouter(spec, a){
  const L = []; const P = s => L.push(s);
  const V = spec.vlans;
  header(L, `Router setup for ${spec.hostname} (${a.rInfo.name}, OpenWrt 25.12)`, a, "router", spec);
  const portNames = spec.ports.map(p => p.name);
  const dnsTargetFor = v => spec.benchMode ? [gw(spec, v)] : a.piholes;

  P("# ---- sanity checks ----");
  P('BOARD=$(cat /tmp/sysinfo/board_name 2>/dev/null)');
  if (a.rInfo.board) P(`[ "$BOARD" = ${q(a.rInfo.board)} ] || echo "WARNING: this is $BOARD; the plan says ${a.rInfo.board}"`);
  P(`for p in ${portNames.join(" ")}; do [ -e "/sys/class/net/$p" ] || die "port $p not found (list ports with: ls /sys/class/net)"; done`);
  P("");
  P("# ---- packages ----");
  P('if [ "$DRY" = 0 ]; then');
  P('  say "Installing packages (needs internet on the WAN port)"');
  P('  apk update || die "apk update failed. Is the WAN port connected to a working internet connection?"');
  if (a.usesProton) P('  apk add kmod-wireguard wireguard-tools luci-proto-wireguard pbr luci-app-pbr || die "package install failed"');
  P('  if uci -q show wireless | grep -q "=wifi-device" && ! apk info -e wpad-mbedtls >/dev/null 2>&1; then');
  P('    say "Replacing wpad-basic with full wpad (needed for 802.11k/v roaming)"');
  P('    apk del wpad-basic-mbedtls >/dev/null 2>&1');
  P('    apk add wpad-mbedtls || { echo "WARNING: full wpad failed, putting wpad-basic back"; apk add wpad-basic-mbedtls; }');
  P("  fi");
  P("else");
  P('  say "Dry run: skipping package installs"');
  P("fi");
  P('FULLWPAD=0; apk info -e wpad-mbedtls >/dev/null 2>&1 && FULLWPAD=1');
  P("");
  P("# ---- remove what an earlier run created ----");
  P('if [ -f "$STATE" ]; then');
  P('  while read -r cfg sec; do [ -n "$sec" ] && uci -q delete "$cfg.$sec"; done < "$STATE"');
  P("fi");
  P("");
  P('say "System"');
  P(`uci set system.@system[0].hostname=${q(spec.hostname)}`);
  P(`uci set system.@system[0].zonename=${q(spec.zonename)}`);
  P(`uci set system.@system[0].timezone=${q(spec.tz)}`);
  P(`uci set system.ntp.enable_server=${q(spec.ntpServer ? "1" : "0")}`);
  P("");

  // ---- network ----
  P('say "Network: bridge VLANs"');
  P(String.raw`BR=$(uci -X show network | sed -n "s/^network\.\([^.]*\)\.name='br-lan'$/\1/p" | head -n1)`);
  P('[ -n "$BR" ] || die "br-lan bridge device not found"');
  P('uci -q delete "network.$BR.ports"');
  for (const p of portNames) P(`uci add_list "network.$BR.ports"=${q(p)}`);
  P(`uci set "network.$BR.vlan_filtering"='1'`);
  if (spec.disableIPv6) P(`uci set "network.$BR.ipv6"='0'`);
  P("while uci -q delete network.@bridge-vlan[0]; do :; done");
  for (const v of V){
    P(`# VLAN ${v.id} ${v.name}: ${oneLine(v.label)}`);
    P("uci add network bridge-vlan >/dev/null");
    P("uci set network.@bridge-vlan[-1].device='br-lan'");
    P(`uci set network.@bridge-vlan[-1].vlan=${q(v.id)}`);
    for (const p of spec.ports){
      if (p.mode === "access" && p.vlan === v.id) P(`uci add_list network.@bridge-vlan[-1].ports=${q(p.name + ":u*")}`);
      if (p.mode === "trunk") P(`uci add_list network.@bridge-vlan[-1].ports=${q(p.name + (p.vlan === v.id ? ":u*" : ":t"))}`);
    }
  }
  P("");
  P('say "Network: interfaces"');
  for (const v of V){
    const n = v.name;
    if (n === "lan"){
      P("uci set network.lan=interface");
    } else {
      P(`uci -q delete network.${n}`);
      P(`uci set network.${n}=interface`);
      P(`track network ${n}`);
    }
    P(`uci set network.${n}.proto='static'`);
    P(`uci set network.${n}.device=${q("br-lan." + v.id)}`);
    P(`uci -q delete network.${n}.ipaddr; uci -q delete network.${n}.netmask; uci -q delete network.${n}.ip6assign`);
    P(`uci add_list network.${n}.ipaddr=${q(gw(spec, v) + "/24")}`);
    if (!spec.disableIPv6) P(`uci set network.${n}.ip6assign='60'`);
  }
  P("uci set network.wan.peerdns='0'");
  P("uci -q delete network.wan.dns");
  for (const d of splitList(spec.wanDns)) P(`uci add_list network.wan.dns=${q(d)}`);
  if (spec.disableIPv6){
    P("uci -q delete network.wan6");
    P("uci -q delete network.globals.ula_prefix");
    P("uci set network.wan.ipv6='0'");
  }
  if (a.usesProton){
    const pr = a.proton;
    P("");
    P('say "Network: Proton WireGuard tunnel"');
    P("uci -q delete network.proton; uci -q delete network.protonpeer");
    P("uci set network.proton=interface");
    P("uci set network.proton.proto='wireguard'");
    P(`uci set network.proton.private_key=${q(pr.privateKey)}`);
    P(`uci add_list network.proton.addresses=${q(pr.address)}`);
    P("uci set network.protonpeer=wireguard_proton");
    P("uci set network.protonpeer.description='Proton VPN'");
    P(`uci set network.protonpeer.public_key=${q(pr.publicKey)}`);
    P(`uci set network.protonpeer.endpoint_host=${q(pr.endpointHost)}`);
    P(`uci set network.protonpeer.endpoint_port=${q(pr.endpointPort)}`);
    P("uci set network.protonpeer.persistent_keepalive='25'");
    P("uci set network.protonpeer.route_allowed_ips='0'   # pbr decides what uses the tunnel");
    P("uci add_list network.protonpeer.allowed_ips='0.0.0.0/0'");
    P("track network proton; track network protonpeer");
  } else {
    P("uci -q delete network.proton; uci -q delete network.protonpeer");
  }
  P("");

  // ---- wifi ----
  wifiBlock(L, spec, a, v => v.name, spec.routerRadio.ch2, spec.routerRadio.ch5, spec.routerRadio.w2, spec.routerRadio.w5, spec.routerRadio.on);
  const meshVlans = [...new Set(spec.aps.filter(x => x.enabled && isMesh(x)).map(x => x.meshVlan))].map(id => a.byId[id]).filter(Boolean);
  if (meshVlans.length){
    P('say "Wi-Fi: mesh point for access points without a cable"');
    P('[ "$FULLWPAD" = 1 ] || [ "$DRY" = 1 ] || echo "WARNING: encrypted mesh needs full wpad, which is not installed"');
    for (const v of meshVlans) meshIface(L, spec, v, v.name);
    P("");
  }

  // ---- dhcp ----
  P('say "DHCP and local DNS"');
  P(`uci set dhcp.@dnsmasq[0].domain=${q(spec.domain)}`);
  P(`uci set dhcp.@dnsmasq[0].local=${q("/" + spec.domain + "/")}`);
  P("uci set dhcp.@dnsmasq[0].expandhosts='1'");
  P("while uci -q delete dhcp.@host[0]; do :; done");
  for (const v of V){
    const n = v.name;
    P(`uci -q delete dhcp.${n}`);
    P(`uci set dhcp.${n}=dhcp`);
    if (n !== "lan") P(`track dhcp ${n}`);
    P(`uci set dhcp.${n}.interface=${q(n)}`);
    if (!v.dhcp){ P(`uci set dhcp.${n}.ignore='1'`); continue; }
    P(`uci set dhcp.${n}.start=${q(v.poolStart)}`);
    P(`uci set dhcp.${n}.limit=${q(v.poolEnd - v.poolStart + 1)}`);
    P(`uci set dhcp.${n}.leasetime=${q(v.lease)}`);
    P(`uci set dhcp.${n}.dhcpv4='server'`);
    if (spec.disableIPv6){ P(`uci set dhcp.${n}.ra='disabled'; uci set dhcp.${n}.dhcpv6='disabled'; uci set dhcp.${n}.ndp='disabled'`); }
    else { P(`uci set dhcp.${n}.ra='server'; uci set dhcp.${n}.dhcpv6='server'`); }
    if (v.dns === "pihole") P(`uci add_list dhcp.${n}.dhcp_option=${q("6," + dnsTargetFor(v).join(","))}`);
    if (spec.ntpServer) P(`uci add_list dhcp.${n}.dhcp_option=${q("42," + gw(spec, v))}`);
  }
  for (const l of spec.leases){
    const m = normMac(l.mac); if (!isMac(m)) continue;
    P(`# reservation: ${l.name}`);
    P("uci add dhcp host >/dev/null");
    P(`uci set dhcp.@host[-1].name=${q(l.name)}`);
    P(`uci add_list dhcp.@host[-1].mac=${q(m)}`);
    P(`uci set dhcp.@host[-1].ip=${q(ip(spec, l.vlan, l.host))}`);
  }
  P("");

  // ---- firewall ----
  P('say "Firewall"');
  P(String.raw`for s in $(uci -X show firewall | sed -n "s/^firewall\.\(gen_[^.=]*\)=.*/\1/p"); do uci delete "firewall.$s"; done`);
  P("while uci -q delete firewall.@forwarding[0]; do :; done");
  P(String.raw`ZL=$(uci -X show firewall | sed -n "s/^firewall\.\([^.]*\)\.name='lan'$/\1/p" | head -n1)`);
  P(String.raw`ZW=$(uci -X show firewall | sed -n "s/^firewall\.\([^.]*\)\.name='wan'$/\1/p" | head -n1)`);
  P('[ -n "$ZL" ] && [ -n "$ZW" ] || die "default lan/wan firewall zones not found"');
  const lanV = a.byName.lan;
  P(`uci set "firewall.$ZL.input"=${q(lanV && lanV.admin ? "ACCEPT" : "REJECT")}; uci set "firewall.$ZL.output"='ACCEPT'; uci set "firewall.$ZL.forward"='ACCEPT'`);
  P('uci -q delete "firewall.$ZL.network"; uci add_list "firewall.$ZL.network"=\'lan\'');
  P('uci -q del_list "firewall.$ZW.network"=\'wan6\'');
  for (const v of V){
    if (v.name === "lan") continue;
    const z = `gen_z_${v.name}`;
    P(`uci set firewall.${z}=zone`);
    P(`uci set firewall.${z}.name=${q(v.name)}`);
    P(`uci add_list firewall.${z}.network=${q(v.name)}`);
    P(`uci set firewall.${z}.input=${q(v.admin ? "ACCEPT" : "REJECT")}`);
    P(`uci set firewall.${z}.output='ACCEPT'`);
    P(`uci set firewall.${z}.forward='REJECT'`);
  }
  if (a.usesProton){
    P("uci set firewall.gen_z_vpn=zone");
    P("uci set firewall.gen_z_vpn.name='vpn'");
    P("uci add_list firewall.gen_z_vpn.network='proton'");
    P("uci set firewall.gen_z_vpn.input='REJECT'; uci set firewall.gen_z_vpn.output='ACCEPT'; uci set firewall.gen_z_vpn.forward='REJECT'");
    P("uci set firewall.gen_z_vpn.masq='1'; uci set firewall.gen_z_vpn.mtu_fix='1'");
  }
  const fwd = (src, dest) => { const s = `gen_f_${src}_${dest}`; P(`uci set firewall.${s}=forwarding; uci set firewall.${s}.src=${q(src)}; uci set firewall.${s}.dest=${q(dest)}`); };
  for (const v of V){
    if (v.internet === "wan") fwd(v.name, "wan");
    if (v.internet === "proton") fwd(v.name, "vpn");
    for (const r of v.reach) if (a.byName[r] && r !== v.name) fwd(v.name, r);
  }
  let rn = 0;
  const rule = (name, opts) => {
    const s = `gen_r_${++rn}`;
    P(`uci set firewall.${s}=rule; uci set firewall.${s}.name=${q(name)}`);
    for (const [k, val] of Object.entries(opts)){
      if (Array.isArray(val)) for (const x of val) P(`uci add_list firewall.${s}.${k}=${q(x)}`);
      else P(`uci set firewall.${s}.${k}=${q(val)}`);
    }
  };
  for (const v of V){
    if (v.admin) continue;
    if (v.dhcp) rule(`Allow-${v.name}-DHCP`, { src: v.name, proto: "udp", dest_port: "67", family: "ipv4", target: "ACCEPT" });
    if (spec.ntpServer) rule(`Allow-${v.name}-NTP`, { src: v.name, proto: "udp", dest_port: "123", family: "ipv4", target: "ACCEPT" });
    if (spec.benchMode && v.dns === "pihole") rule(`Allow-${v.name}-DNS-router-bench`, { src: v.name, proto: "tcp udp", dest_port: "53", target: "ACCEPT" });
  }
  if (a.piholeVlan){
    if (spec.piholeLookups && !a.piholeVlan.admin) rule("Allow-Pihole-lookups-to-router", { src: a.piholeVlan.name, src_ip: a.piholes, proto: "tcp udp", dest_port: "53", target: "ACCEPT" });
    for (const v of V){
      if (v.dns !== "pihole" || v === a.piholeVlan) continue;
      if (v.reach.includes(a.piholeVlan.name)) continue;
      rule(`Allow-${v.name}-to-Pihole`, { src: v.name, dest: a.piholeVlan.name, dest_ip: a.piholes, proto: "tcp udp", dest_port: "53", target: "ACCEPT" });
    }
  }
  for (const x of a.adminFrom)
    rule(`Allow-admin-from-${x.ip}`, { src: x.v.name, src_ip: x.ip, proto: "tcp", dest_port: ["22", "80", "443"], target: "ACCEPT" });
  for (const v of V){
    if (!v.blockDns) continue;
    const dests = v.internet === "proton" ? ["vpn"] : v.internet === "wan" ? ["wan"] : [];
    for (const d of dests) rule(`Block-${v.name}-outside-DNS`, { src: v.name, dest: d, proto: "tcp udp", dest_port: ["53", "853"], target: "REJECT" });
  }
  a.bypass.forEach((b, i) => {
    const v = spec.vlans.find(v => b.startsWith(`${spec.prefix}.${v.id}.`));
    if (v) rule(`Proton-bypass-${i + 1}`, { src: v.name, src_ip: b, dest: "wan", target: "ACCEPT" });
  });
  for (const r of spec.rules){
    if (!r.on) continue;
    const o = { src: r.src, dest: r.dest, target: "ACCEPT" };
    if (r.destIp) o.dest_ip = r.destIp;
    if (r.port){ o.proto = r.proto === "both" ? "tcp udp" : r.proto; o.dest_port = r.port; }
    rule(r.name, o);
  }
  if (a.forwards.length){
    P('say "Port forwards"');
    // the script never touches forwards made by hand; say so, because a leftover copy would win over the plan
    P(String.raw`HAND=$(uci -X show firewall | sed -n "s/^firewall\.\([^.=]*\)=redirect$/\1/p" | grep -vc "^gen_")`);
    P('[ "$HAND" = 0 ] || say "NOTE: kept $HAND port forward(s) made by hand in LuCI. If one is in the plan too, delete the hand-made one (Network > Firewall > Port Forwards)."');
    a.forwards.forEach((x, i) => {
      const s = `gen_pf_${i + 1}`;
      P(`uci set firewall.${s}=redirect; uci set firewall.${s}.name=${q(x.f.name)}`);
      P(`uci set firewall.${s}.target='DNAT'; uci set firewall.${s}.family='ipv4'`);
      P(`uci set firewall.${s}.src='wan'; uci set firewall.${s}.dest=${q(x.t.vlan.name)}`);
      P(`uci set firewall.${s}.proto=${q(protoUci(x.f.proto))}; uci set firewall.${s}.src_dport=${q(x.t.out.text)}`);
      P(`uci set firewall.${s}.dest_ip=${q(x.t.addr)}; uci set firewall.${s}.dest_port=${q(x.t.inside.text)}`);
      if (x.from) P(`uci set firewall.${s}.src_ip=${q(x.from)}`);
      // your public address also works from inside, for the networks that may reach the device anyway
      for (const z of [x.t.vlan, ...V.filter(v => v !== x.t.vlan && v.reach.includes(x.t.vlan.name))]) P(`uci add_list firewall.${s}.reflection_zone=${q(z.name)}`);
    });
  }
  P("");

  // ---- pbr ----
  if (a.usesProton){
    P('say "Policy routing (Proton)"');
    P("if [ -f /etc/config/pbr ]; then");
    P(String.raw`  for s in $(uci -X show pbr | sed -n "s/^pbr\.\(gen_[^.=]*\)=.*/\1/p"); do uci delete "pbr.$s"; done`);
    P("  uci set pbr.config.enabled='1'");
    P("  uci set pbr.config.strict_enforcement='1'");
    P("  uci set pbr.config.resolver_set='none'");
    P("  uci set pbr.config.ipv6_enabled='0'");
    P("  uci set pbr.gen_local=policy; uci set pbr.gen_local.name='Local traffic stays local'");
    P(`  uci set pbr.gen_local.dest_addr=${q(spec.prefix + ".0.0/16")}; uci set pbr.gen_local.interface='ignore'`);
    a.bypass.forEach((b, i) => {
      P(`  uci set pbr.gen_bypass_${i + 1}=policy; uci set pbr.gen_bypass_${i + 1}.name=${q("Bypass Proton " + b)}`);
      P(`  uci set pbr.gen_bypass_${i + 1}.src_addr=${q(b)}; uci set pbr.gen_bypass_${i + 1}.interface='wan'`);
    });
    // answers to a forwarded connection have to leave the way it came in, not through the tunnel
    a.forwards.forEach((x, i) => {
      if (!x.vpn) return;
      const s = `gen_pf_${i + 1}`;
      P(`  uci set pbr.${s}=policy; uci set pbr.${s}.name=${q("Port forward " + (i + 1) + " answers")}; uci set pbr.${s}.interface='wan'`);
      P(`  uci set pbr.${s}.src_addr=${q(x.t.addr)}; uci set pbr.${s}.src_port=${q(x.t.inside.text)}; uci set pbr.${s}.proto=${q(protoUci(x.f.proto))}`);
    });
    for (const v of V.filter(v => v.internet === "proton")){
      P(`  uci set pbr.gen_vpn_${v.name}=policy; uci set pbr.gen_vpn_${v.name}.name=${q(v.name + " via Proton")}`);
      P(`  uci set pbr.gen_vpn_${v.name}.src_addr=${q(`${spec.prefix}.${v.id}.0/24`)}; uci set pbr.gen_vpn_${v.name}.interface='proton'`);
    }
    P('  [ "$DRY" = 0 ] && /etc/init.d/pbr enable');
    P("else");
    P('  echo "NOTE: pbr is not installed (normal in a dry run), so the Proton policies were skipped."');
    P("fi");
    P("");
  }

  const lanV2 = a.byName.lan;
  finish(L, lanV2 ? gw(spec, lanV2) : "ROUTER");
  return L.join("\n");
}

/* ---------- AP script ---------- */
function genAPMesh(spec, a, ap){
  const L = []; const P = s => L.push(s);
  const v = a.byId[ap.meshVlan];
  const myIp = ip(spec, v.id, ap.host);
  const dI = deviceInfo(ap, "ap");
  header(L, `Access point setup for ${ap.name} (${dI.name}, OpenWrt 25.12) -> ${myIp} over a WIRELESS MESH uplink`, { usesProton: false }, "ap", spec);
  P(`# Mesh mode: this AP carries only ${v.name} (VLAN ${v.id}). Its Ethernet port is left out of the bridge,`);
  P("# so leaving a cable plugged in can't create a loop. Switch it to wired in the planner once the cable is run.");
  P("");
  P('BOARD=$(cat /tmp/sysinfo/board_name 2>/dev/null)');
  if (dI.board) P(`[ "$BOARD" = ${q(dI.board)} ] || echo "WARNING: this is $BOARD; the plan says ${dI.board}"`);
  P('if [ "$DRY" = 0 ] && ping -c1 -W3 9.9.9.9 >/dev/null 2>&1 && ! apk info -e wpad-mbedtls >/dev/null 2>&1; then');
  P('  say "Replacing wpad-basic with full wpad (needed for an encrypted mesh)"');
  P('  apk update && apk del wpad-basic-mbedtls >/dev/null 2>&1 && { apk add wpad-mbedtls || apk add wpad-basic-mbedtls; }');
  P("fi");
  P('FULLWPAD=0; apk info -e wpad-mbedtls >/dev/null 2>&1 && FULLWPAD=1');
  P('[ "$FULLWPAD" = 1 ] || [ "$DRY" = 1 ] || die "full wpad is not installed, and without it the mesh cannot come up and you would lose this AP. Run the WIRED version of this AP\'s script first (plugged into the router, so it can download packages), then run this one."');
  P("");
  P('if [ -f "$STATE" ]; then');
  P('  while read -r cfg sec; do [ -n "$sec" ] && uci -q delete "$cfg.$sec"; done < "$STATE"');
  P("fi");
  P('say "System"');
  P(`uci set system.@system[0].hostname=${q(ap.name)}`);
  P(`uci set system.@system[0].zonename=${q(spec.zonename)}`);
  P(`uci set system.@system[0].timezone=${q(spec.tz)}`);
  P("uci set system.ntp.enable_server='0'");
  P("uci -q delete system.ntp.server");
  P(`uci add_list system.ntp.server=${q(gw(spec, v))}`);
  P("");
  P('say "Network: plain bridge, no Ethernet port"');
  P(String.raw`BR=$(uci -X show network | sed -n "s/^network\.\([^.]*\)\.name='br-lan'$/\1/p" | head -n1)`);
  P('[ -n "$BR" ] || die "br-lan bridge device not found"');
  P('uci -q delete "network.$BR.ports"');
  P(`uci set "network.$BR.bridge_empty"='1'`);
  P(`uci -q delete "network.$BR.vlan_filtering"`);
  if (spec.disableIPv6) P(`uci set "network.$BR.ipv6"='0'`);
  P("while uci -q delete network.@bridge-vlan[0]; do :; done");
  P("uci set network.lan=interface");
  P("uci set network.lan.proto='static'");
  P("uci set network.lan.device='br-lan'");
  P("uci -q delete network.lan.ipaddr; uci -q delete network.lan.netmask; uci -q delete network.lan.ip6assign");
  P(`uci add_list network.lan.ipaddr=${q(myIp + "/24")}`);
  P(`uci set network.lan.gateway=${q(gw(spec, v))}`);
  P("uci -q delete network.lan.dns");
  const apDns = (spec.benchMode || v.dns !== "pihole") ? [gw(spec, v)] : a.piholes;
  for (const d of apDns) P(`uci add_list network.lan.dns=${q(d)}`);
  P("uci -q delete network.wan; uci -q delete network.wan6");
  if (spec.disableIPv6) P("uci -q delete network.globals.ula_prefix");
  P("uci set dhcp.lan.ignore='1'");
  P("uci -q delete dhcp.lan.ra; uci -q delete dhcp.lan.dhcpv6");
  P("");
  const only = Object.assign({}, spec, { vlans: spec.vlans.filter(x => x.id === v.id) });
  wifiBlock(L, only, a, () => "lan", ap.ch2, spec.routerRadio.ch5, spec.routerRadio.w2, spec.routerRadio.w5, true);
  P('say "Wi-Fi: mesh uplink to the router"');
  meshIface(L, spec, v, "lan");
  P("");
  finish(L, myIp, [
    "for s in dnsmasq odhcpd firewall; do /etc/init.d/$s disable 2>/dev/null; done",
    `say "After the reboot this AP is reachable at ${myIp}, over the mesh only."`
  ].join("\n"));
  return L.join("\n");
}

function genAP(spec, a, ap){
  if (isMesh(ap)) return genAPMesh(spec, a, ap);
  const L = []; const P = s => L.push(s);
  const mg = a.mgmt;
  const myIp = ip(spec, mg.id, ap.host);
  const wifiV = spec.vlans.filter(v => v.ssid && v.id !== mg.id);
  const netName = v => `v${v.id}`;
  const dI = deviceInfo(ap, "ap");
  header(L, `Access point setup for ${ap.name} (${dI.name}, OpenWrt 25.12) -> ${myIp}`, { usesProton: false }, "ap", spec);
  P("# ---- sanity checks ----");
  P('BOARD=$(cat /tmp/sysinfo/board_name 2>/dev/null)');
  if (dI.board) P(`[ "$BOARD" = ${q(dI.board)} ] || echo "WARNING: this is $BOARD; the plan says ${dI.board}"`);
  P(`[ -e /sys/class/net/${ap.port} ] || die "port ${ap.port} not found (list ports with: ls /sys/class/net)"`);
  P("");
  P("");
  P("# ---- packages (only if this AP can reach the internet) ----");
  P('if [ "$DRY" = 0 ] && ping -c1 -W3 9.9.9.9 >/dev/null 2>&1 && ! apk info -e wpad-mbedtls >/dev/null 2>&1; then');
  P('  say "Replacing wpad-basic with full wpad (802.11k/v roaming)"');
  P('  apk update && apk del wpad-basic-mbedtls >/dev/null 2>&1 && { apk add wpad-mbedtls || apk add wpad-basic-mbedtls; }');
  P("fi");
  P('FULLWPAD=0; apk info -e wpad-mbedtls >/dev/null 2>&1 && FULLWPAD=1');
  P("");
  P('if [ -f "$STATE" ]; then');
  P('  while read -r cfg sec; do [ -n "$sec" ] && uci -q delete "$cfg.$sec"; done < "$STATE"');
  P("fi");
  P("");
  P('say "System"');
  P(`uci set system.@system[0].hostname=${q(ap.name)}`);
  P(`uci set system.@system[0].zonename=${q(spec.zonename)}`);
  P(`uci set system.@system[0].timezone=${q(spec.tz)}`);
  P("uci set system.ntp.enable_server='0'");
  P("uci -q delete system.ntp.server");
  P(`uci add_list system.ntp.server=${q(gw(spec, mg))}`);
  P("");
  P('say "Network"');
  P(String.raw`BR=$(uci -X show network | sed -n "s/^network\.\([^.]*\)\.name='br-lan'$/\1/p" | head -n1)`);
  P('[ -n "$BR" ] || die "br-lan bridge device not found"');
  P('uci -q delete "network.$BR.ports"');
  P(`uci add_list "network.$BR.ports"=${q(ap.port)}`);
  P(`uci set "network.$BR.vlan_filtering"='1'`);
  if (spec.disableIPv6) P(`uci set "network.$BR.ipv6"='0'`);
  P("while uci -q delete network.@bridge-vlan[0]; do :; done");
  P(`# management VLAN ${mg.id} (${ap.mgmtTagged ? "tagged" : "untagged"} on ${ap.port})`);
  P("uci add network bridge-vlan >/dev/null");
  P("uci set network.@bridge-vlan[-1].device='br-lan'");
  P(`uci set network.@bridge-vlan[-1].vlan=${q(mg.id)}`);
  P(`uci add_list network.@bridge-vlan[-1].ports=${q(ap.port + (ap.mgmtTagged ? ":t" : ":u*"))}`);
  for (const v of wifiV){
    P(`# VLAN ${v.id} ${v.name} (tagged)`);
    P("uci add network bridge-vlan >/dev/null");
    P("uci set network.@bridge-vlan[-1].device='br-lan'");
    P(`uci set network.@bridge-vlan[-1].vlan=${q(v.id)}`);
    P(`uci add_list network.@bridge-vlan[-1].ports=${q(ap.port + ":t")}`);
  }
  P("uci set network.lan=interface");
  P("uci set network.lan.proto='static'");
  P(`uci set network.lan.device=${q("br-lan." + mg.id)}`);
  P("uci -q delete network.lan.ipaddr; uci -q delete network.lan.netmask; uci -q delete network.lan.ip6assign");
  P(`uci add_list network.lan.ipaddr=${q(myIp + "/24")}`);
  P(`uci set network.lan.gateway=${q(gw(spec, mg))}`);
  P("uci -q delete network.lan.dns");
  const apDns = (spec.benchMode || mg.dns !== "pihole") ? [gw(spec, mg)] : a.piholes;
  for (const d of apDns) P(`uci add_list network.lan.dns=${q(d)}`);
  P("uci -q delete network.wan; uci -q delete network.wan6");
  if (spec.disableIPv6) P("uci -q delete network.globals.ula_prefix");
  for (const v of wifiV){
    P(`uci -q delete network.${netName(v)}`);
    P(`uci set network.${netName(v)}=interface`);
    P(`uci set network.${netName(v)}.proto='none'`);
    P(`uci set network.${netName(v)}.device=${q("br-lan." + v.id)}`);
    P(`track network ${netName(v)}`);
  }
  P("");
  P('say "DHCP off (the router does DHCP)"');
  P("uci set dhcp.lan.ignore='1'");
  P("uci -q delete dhcp.lan.ra; uci -q delete dhcp.lan.dhcpv6");
  P("");
  wifiBlock(L, spec, a, v => netName(v), ap.ch2, ap.ch5, spec.routerRadio.w2, spec.routerRadio.w5, true);
  finish(L, myIp, [
    "# a dumb AP does not need these; they would only get in the way",
    "for s in dnsmasq odhcpd firewall; do /etc/init.d/$s disable 2>/dev/null; done"
  ].join("\n"));
  return L.join("\n");
}

/* ---------- switch outputs ---------- */
function genSwitchTable(spec, a, sw){
  const L = []; const P = s => L.push(s);
  const mg = a.mgmt;
  const ports = (sw.ports || []);
  const used = spec.vlans.filter(v => ports.some(p => p.mode === "trunk" || (p.mode === "access" && p.vlan === v.id)));
  P(`VLAN SETUP FOR ${sw.name.toUpperCase()} (managed switch, set up in its own web page)`);
  P(`Generated ${new Date().toISOString().replace("T"," ").slice(0,16)} UTC by Potato Tornado Home Network Planner v${PT_VERSION}.`);
  P("");
  P("1. Management address (usually under System > IP settings). Set it before the VLANs so you keep access:");
  P(`   Address ${ip(spec, mg.id, sw.host)}   Mask 255.255.255.0   Gateway ${gw(spec, mg)}   DNS ${gw(spec, mg)}`);
  P(`   Management VLAN: ${mg.id}` + (ports.find(p => p.name === sw.uplinkPort && p.vlan === mg.id) ? " (untagged on the uplink, so many switches need no change here)" : ""));
  P("");
  P("2. 802.1Q VLAN membership (often VLAN > 802.1Q VLAN). One row per VLAN. U = untagged member, T = tagged member, - = not a member.");
  const w = Math.max(4, ...ports.map(p => String(p.name).length));
  const pad = (x, n) => String(x).padEnd(n);
  P("   " + pad("VLAN", 18) + ports.map(p => pad(p.name, w)).join(" "));
  for (const v of used){
    const cells = ports.map(p => pad(p.mode === "unused" ? "-" : p.vlan === v.id ? "U" : p.mode === "trunk" ? "T" : "-", w));
    P("   " + pad(`${v.id} ${v.name}`, 18) + cells.join(" "));
  }
  P("");
  P("3. Port VLAN ID (PVID, sometimes \"native VLAN\"): the VLAN a port gives untagged traffic.");
  for (const p of ports) P(`   port ${pad(p.name, w)}  ${p.mode === "unused" ? "unused: disable it, or leave it on VLAN 1 with no members" : `PVID ${p.vlan}` + (p.mode === "trunk" ? "  (trunk)" : "")}` + (p.name === sw.uplinkPort ? "   <- uplink" : ""));
  P("");
  P("4. Remove the ports from the switch's default VLAN 1 if it still lists them, then save the config to flash");
  P("   (some switches lose changes on reboot until you press Save).");
  P("");
  P("Tip: change the uplink port last, and do it from a PC plugged into a port that stays on the management VLAN.");
  return L.join("\n");
}

function genSwitchOpenWrt(spec, a, sw){
  const L = []; const P = s => L.push(s);
  const mg = a.mgmt;
  const myIp = ip(spec, mg.id, sw.host);
  const dI = deviceInfo(sw, "switch");
  const ports = (sw.ports || []).filter(p => p.mode !== "unused");
  header(L, `Switch setup for ${sw.name} (${dI.name}, OpenWrt 25.12) -> ${myIp}`, { usesProton: false }, "ap", spec);
  P("# ---- sanity checks ----");
  P('BOARD=$(cat /tmp/sysinfo/board_name 2>/dev/null)');
  if (dI.board) P(`[ "$BOARD" = ${q(dI.board)} ] || echo "WARNING: this is $BOARD; the plan says ${dI.board}"`);
  P(`for p in ${ports.map(p => p.name).join(" ")}; do [ -e "/sys/class/net/$p" ] || die "port $p not found (list ports with: ls /sys/class/net)"; done`);
  P('if [ -f "$STATE" ]; then');
  P('  while read -r cfg sec; do [ -n "$sec" ] && uci -q delete "$cfg.$sec"; done < "$STATE"');
  P("fi");
  P("");
  P('say "System"');
  P(`uci set system.@system[0].hostname=${q(sw.name)}`);
  P(`uci set system.@system[0].zonename=${q(spec.zonename)}`);
  P(`uci set system.@system[0].timezone=${q(spec.tz)}`);
  P("uci set system.ntp.enable_server='0'");
  P("uci -q delete system.ntp.server");
  P(`uci add_list system.ntp.server=${q(gw(spec, mg))}`);
  P("");
  P('say "Network: one bridge, VLANs per port"');
  P(String.raw`BR=$(uci -X show network | sed -n "s/^network\.\([^.]*\)\.name='br-lan'$/\1/p" | head -n1)`);
  P('[ -n "$BR" ] || die "br-lan bridge device not found"');
  P('uci -q delete "network.$BR.ports"');
  for (const p of ports) P(`uci add_list "network.$BR.ports"=${q(p.name)}`);
  P(`uci set "network.$BR.vlan_filtering"='1'`);
  if (spec.disableIPv6) P(`uci set "network.$BR.ipv6"='0'`);
  P("while uci -q delete network.@bridge-vlan[0]; do :; done");
  for (const v of spec.vlans){
    const members = ports.filter(p => p.mode === "trunk" || p.vlan === v.id);
    if (!members.length && v.id !== mg.id) continue;
    P(`# VLAN ${v.id} ${v.name}`);
    P("uci add network bridge-vlan >/dev/null");
    P("uci set network.@bridge-vlan[-1].device='br-lan'");
    P(`uci set network.@bridge-vlan[-1].vlan=${q(v.id)}`);
    for (const p of members) P(`uci add_list network.@bridge-vlan[-1].ports=${q(p.name + (p.vlan === v.id ? ":u*" : ":t"))}`);
  }
  P("uci set network.lan=interface");
  P("uci set network.lan.proto='static'");
  P(`uci set network.lan.device=${q("br-lan." + mg.id)}`);
  P("uci -q delete network.lan.ipaddr; uci -q delete network.lan.netmask; uci -q delete network.lan.ip6assign");
  P(`uci add_list network.lan.ipaddr=${q(myIp + "/24")}`);
  P(`uci set network.lan.gateway=${q(gw(spec, mg))}`);
  P("uci -q delete network.lan.dns");
  P(`uci add_list network.lan.dns=${q(gw(spec, mg))}`);
  P("uci -q delete network.wan; uci -q delete network.wan6");
  if (spec.disableIPv6) P("uci -q delete network.globals.ula_prefix");
  P("uci set dhcp.lan.ignore='1'");
  P("uci -q delete dhcp.lan.ra; uci -q delete dhcp.lan.dhcpv6");
  P("");
  P('say "Wi-Fi off (this device is only a switch)"');
  P(String.raw`for r in $(uci -X show wireless 2>/dev/null | sed -n "s/^wireless\.\([^.=]*\)=wifi-device$/\1/p"); do uci set "wireless.$r.disabled=1"; done`);
  P("");
  P('CFGS="system network wireless dhcp"');
  finish(L, myIp, [
    "for s in dnsmasq odhcpd firewall; do /etc/init.d/$s disable 2>/dev/null; done",
    `say "After the reboot this switch is at ${myIp}."`
  ].join("\n"));
  return L.join("\n");
}

/* ---------- summary + runbook ---------- */
function genSummary(spec, a){
  const rows = spec.vlans.map(v => {
    const statics = [];
    for (const l of spec.leases) if (l.vlan === v.id) statics.push(`.${l.host} ${l.name}`);
    if (a.mgmt && v.id === a.mgmt.id) for (const ap of spec.aps) statics.push(`.${ap.host} ${ap.name}`);
    if (a.mgmt && v.id === a.mgmt.id) for (const sw of (spec.switches || [])) if (isManaged(sw)) statics.push(`.${sw.host} ${sw.name}`);
    return { v, statics };
  });
  return rows;
}

const ABC = "abcdefghijklmnopqrstuvwxyz";
/* writes lettered steps; each step is one line or an array of lines */
function steps(P, list){ list.filter(Boolean).forEach((st, i) => [].concat(st).forEach((l, k) => P((k ? "      " : `   ${ABC[i]}. `) + l))); }
const keepStep = (addr, mins, test) => !mins ? [`${test} There's nothing to confirm: the revert timer is off. To go back to the old settings:`, `  ssh root@${addr} potato-safe restore`] : [`${test} Then keep the new settings, within ${mins} minutes of the reboot:`, `  ssh root@${addr} potato-safe confirm`, "If you don't, the old settings come back by themselves and it reboots. Nothing is lost: fix the plan and run it again."];
/* how to get OpenWrt onto an AP: the preset's own steps, or general ones */
function flashSteps(spec, a, dev, role, port){
  const d = deviceInfo(dev, role), p = presetById(d.board), mg = a.mgmt;
  if (d.source === "read") return [`OpenWrt is already on it (${d.name}, read from the device).` + (/^25\.12/.test((dev.read || {}).release || "") ? "" : " These scripts are written for OpenWrt 25.12: upgrade it first if it runs something older.")];
  if (p && p.flash) return p.flash({ port, netName: mg ? mg.name : "management", pool: mg ? `.${mg.poolStart}–.${mg.poolEnd}` : "its pool" });
  return [[`Put OpenWrt 25.12 on it, if it isn't there yet. Every model is different: find yours at ${p ? p.wiki : "https://openwrt.org/toh/start"}`,
    "and follow the install steps on its own page. Use the exact model and hardware version from the label; the wrong image can brick it."]];
}

/* a copy off the device: potato-safe keeps one version, and a firmware upgrade or factory reset wipes it */
const backupStep = (addr, name) => ["Save a backup on your computer. It holds your passwords, so keep it encrypted:", `  ssh root@${addr} "sysupgrade -b /tmp/${name}-backup.tar.gz"`, `  scp -O root@${addr}:/tmp/${name}-backup.tar.gz .`];
function genRunbook(spec, a){
  const rMin = revertMinutes(spec, "router"), aMin = revertMinutes(spec, "ap");
  const L = []; const P = s => L.push(s);
  const mg = a.mgmt, lan = a.byName.lan;
  const rP = presetById(a.rInfo.board), rName = rP ? rP.short : a.rInfo.source === "custom" ? "the router" : a.rInfo.name;
  const RName = rName[0].toUpperCase() + rName.slice(1);
  const wanPort = a.rInfo.wan ? `WAN port (${a.rInfo.wan})` : "WAN port";
  const accessAdmin = spec.ports.filter(p => p.mode === "access" && a.byId[p.vlan] && a.byId[p.vlan].admin).map(p => `${p.name} (VLAN ${p.vlan})`);
  const mgmtUntagged = spec.ports.filter(p => p.mode !== "unused" && p.vlan === (mg && mg.id)).map(p => p.name);
  const trunks = spec.ports.filter(p => p.mode === "trunk").map(p => `${p.name} (untagged ${p.vlan})`);
  const lanGw = lan ? gw(spec, lan) : "the router";
  const mgmtPort = mgmtUntagged.length ? mgmtUntagged.join(" or ") : "a router port whose untagged VLAN is " + (mg && mg.id);
  P("HOME NETWORK BUILD RUNBOOK");
  P(`Generated ${new Date().toLocaleString()} · router ${spec.hostname} (${a.rInfo.name}) · domain ${spec.domain} · mode: ${spec.benchMode ? "BENCH (router is DNS)" : "LIVE (Pi-holes are DNS)"}`);
  P("");
  P("0. BEFORE YOU START");
  P("   - Keep the exported spec and these scripts in your password manager or an encrypted folder. They hold the Wi-Fi passwords" + (a.usesProton ? " and the VPN key." : "."));
  P("   - Don't open the .sh files in Notepad and save them. Windows line endings break them. Read them in a browser or VS Code.");
  P("   - Windows has ssh and scp built in (PowerShell or Command Prompt). Use scp -O: the router has no SFTP server.");
  if (rMin){
    P("   - Safe apply: after a script reboots a device, you confirm the new settings with potato-safe confirm. If you don't, or you're");
    P(`     locked out, just wait: the old settings come back by themselves (${rMin === aMin ? `after ${rMin} minutes` : `router ${rMin} minutes, APs and switches ${aMin}`}). The time starts again`);
    P("     at every power-on. Change it under Revert timer in the planner, or add --timer=30 when you run a script.");
  } else {
    P("   - The revert timer is OFF in this plan: if a change locks you out, the device does not go back by itself. Each device still keeps");
    P("     its old settings (potato-safe restore). To use the timer for one run, add --timer=10 to the script.");
  }
  if (a.usesProton){
    P("   - VPN config for the router. Any WireGuard provider works; for Proton VPN: account.protonvpn.com > Downloads > WireGuard configuration > Platform: Router.");
    P("     Turn NetShield off (the Pi-holes do the filtering), pick a server, Create, and paste the text into the VPN box.");
    P("     It uses one of your Proton device slots.");
  }
  P("   - MAC addresses for reservations: your current router's device list, `ip link` on Linux, `getmac /v` on Windows.");
  P("     Use the MAC of the port that will connect (a server's wired port, not its Wi-Fi card).");
  P("");
  P(`1. ROUTER (bench: ${rName}'s ${wanPort} -> a LAN port on your current router, your PC -> any of its LAN ports)`);
  steps(P, [
    a.rInfo.source === "read" ? null : [`It must run OpenWrt 25.12 itself, not the maker's firmware. If it doesn't yet: ${rP ? rP.wiki : "find your exact model at https://openwrt.org/toh/start and follow its install steps"}`],
    "ssh root@192.168.1.1   then run: passwd   (first login has no password; set one, save it in the manager)",
    "From the folder with the script:  scp -O router-setup.sh root@192.168.1.1:/tmp/",
    'Dry run:  ssh root@192.168.1.1 "sh /tmp/router-setup.sh --dry-run; cat /tmp/netplan-dryrun.txt"',
    'Apply:    ssh root@192.168.1.1 "sh /tmp/router-setup.sh"   (installs packages, applies, reboots ~2 min)',
    `Move your PC's cable to ${accessAdmin.join(" or ") || "an admin access port"}. Renew its address (ipconfig /release then ipconfig /renew).`,
    [`Open http://${lanGw}  (LuCI). Check Network > Interfaces: every VLAN is up.`].concat(a.usesProton ? ["Status > WireGuard: the proton peer shows a handshake within the last 2 minutes.", "Services > Policy Routing: status running, policies listed."] : []),
    keepStep(lanGw, rMin, "All good?"),
    backupStep(lanGw, "router")
  ]);
  P(rMin ? `   Locked out? Wait ${rMin + 3} minutes: the old settings come back (on a new router that is 192.168.1.1). Only if that doesn't help: unplug,` : "   Locked out? Unplug,");
  P("   plug back in, and press reset a few times while the LED blinks during boot (failsafe, 192.168.1.1, no password), or hold");
  P("   reset ~10 s for a factory reset and start at step 1.");
  P("");
  for (const ap of spec.aps.filter(x => x.enabled && isMesh(x))){
    const mv = a.byId[ap.meshVlan];
    const wiredIp = mg ? ip(spec, mg.id, ap.host) : "?";
    const meshIp = mv ? ip(spec, mv.id, ap.host) : "?";
    P(`2. ACCESS POINT ${ap.name} (${deviceInfo(ap, "ap").name})  (temporary WIRELESS MESH uplink -> ${meshIp}, carries ${mv ? mv.name : "?"} only)`);
    P("   Encrypted mesh needs the full wpad package, which the AP can only download while it's cabled to the router.");
    P("   So it is set up on the bench with a cable first, then switched to mesh and moved.");
    steps(P, [
      ...flashSteps(spec, a, ap, "ap", mgmtPort),
      "Fresh OpenWrt sits at 192.168.1.1 and hands out addresses: unplug it from the router, connect it straight to a computer with an Ethernet port.",
      [`ssh root@192.168.1.1, run passwd. Then scp -O ${ap.name}-prep-wired.sh root@192.168.1.1:/tmp/ and run it`, `(sh /tmp/${ap.name}-prep-wired.sh). It reboots as ${wiredIp}. This first run has no timer, so there is nothing to confirm.`],
      [`Plug it into ${trunks.length ? trunks.join(" or ") : "a trunk port"}. From your PC on the primary VLAN: scp -O ${ap.name}-prep-wired.sh root@${wiredIp}:/tmp/`, "and run it again. Now it has internet, so it installs full wpad." + (aMin ? " After the reboot:" : ""), ...(aMin ? [`  ssh root@${wiredIp} potato-safe confirm`] : [])],
      "Make sure the router has been re-run" + (rMin ? " and confirmed" : "") + " with this plan (it adds the router's end of the mesh).",
      [`scp -O ${ap.name}-setup.sh root@${wiredIp}:/tmp/  then  ssh root@${wiredIp} "sh /tmp/${ap.name}-setup.sh"`, `It reboots onto the mesh at ${meshIp}. Its Ethernet port is now out of the bridge, so a cable left in can't cause a loop.`],
      ["Check while it's still next to the router: LuCI on the router > Network > Wireless shows the mesh with one peer. Join the SSID." + (aMin ? " Then:" : ""), ...(aMin ? [`  ssh root@${meshIp} potato-safe confirm`, `If the mesh doesn't come up, wait ${aMin} minutes: it goes back to the cable at ${wiredIp}.`] : [])],
      backupStep(meshIp, ap.name),
      ["Unplug, move it to its spot and power it with the adapter. Best spot: about halfway between the router and the dead zone,", "not inside the dead zone. Router and AP share the router's 5 GHz channel."]
    ]);
    P("   When the cable is in: set this AP's uplink to Wired, regenerate, copy its setup script to the AP over the mesh and run it.");
    P(`   It reboots expecting the cable; plug it into its trunk port${aMin ? ` and confirm it at ${wiredIp}` : ""}. Then re-run the router script, which removes the mesh.`);
    P("");
  }
  for (const ap of spec.aps.filter(x => x.enabled && !isMesh(x))){
    const apIp = mg ? ip(spec, mg.id, ap.host) : "?";
    P(`2. ACCESS POINT ${ap.name} (${deviceInfo(ap, "ap").name})  ->  ${apIp}`);
    steps(P, [
      ...flashSteps(spec, a, ap, "ap", mgmtPort),
      ["Fresh OpenWrt sits at 192.168.1.1 and hands out addresses, so unplug it from the router.", "Connect it straight to a computer with an Ethernet port (set to Automatic)."],
      ["ssh root@192.168.1.1, run passwd. Then:", `scp -O ${ap.name}-setup.sh root@192.168.1.1:/tmp/`, `ssh root@192.168.1.1 "sh /tmp/${ap.name}-setup.sh --dry-run; cat /tmp/netplan-dryrun.txt"`, `ssh root@192.168.1.1 "sh /tmp/${ap.name}-setup.sh"     (reboots as ${apIp}; the first run has no timer, nothing to confirm)`],
      [`Plug it into its trunk port${trunks.length ? ": " + trunks.join(" or ") : ""}. From your PC on the primary VLAN, copy the script`, `again (scp -O ${ap.name}-setup.sh root@${apIp}:/tmp/) and run it once more. Now it has internet, so it`, "installs full wpad and turns on 802.11k/v."],
      keepStep(apIp, aMin, "Join each SSID with a phone and check you get the right subnet."),
      backupStep(apIp, ap.name)
    ]);
    P("");
  }
  for (const sw of (spec.switches || []).filter(isManaged)){
    const swIp = mg ? ip(spec, mg.id, sw.host) : "?";
    const feed = sw.link && sw.link.to ? portCarries(spec, sw.link.to, sw.link.port) : null;
    const plug = `Plug its uplink port (${sw.uplinkPort || "?"}) into ${feed ? feed.via : "its trunk port"}. Check: ping ${swIp} from your PC.`;
    P(`2. SWITCH ${sw.name}  ->  ${swIp}`);
    if (sw.type === "managed-web") steps(P, [
      "Open the switch's own web page (its label or manual has the default address) from a PC plugged straight into it.",
      `Follow ${sw.name}-vlan-table.txt: management address first, then the VLAN table, then PVIDs, then Save.`,
      plug
    ]);
    else steps(P, [
      ...flashSteps(spec, a, sw, "switch", mgmtPort),
      "Connect a PC straight to it: ssh root@192.168.1.1, run passwd.",
      `scp -O ${sw.name}-setup.sh root@192.168.1.1:/tmp/  then dry run and apply it like an AP script. It reboots as ${swIp}. The first run has no timer.`,
      plug,
      backupStep(swIp, sw.name)
    ]);
    P("");
  }
  for (const sw of (spec.switches || []).filter(x => !isManaged(x))){
    const feed = sw.link && sw.link.to ? portCarries(spec, sw.link.to, sw.link.port) : null;
    P(`2. UNMANAGED SWITCH ${sw.name}: nothing to set up. Plug it into ${feed ? feed.via : "its port"}.` + (feed && feed.vlan ? ` Everything on it lands on VLAN ${feed.vlan}.` : ""));
    P("");
  }
  P("3. CUTOVER DAY (in this order)");
  P("   a. Pi-holes first, while the old network still works:");
  P("      - Settings > DNS > Interface settings: choose \"Permit all origins\". The default answers only the local subnet, so");
  P("        every other VLAN would get no DNS. The router firewall decides who can reach it.");
  P(`      - Settings > DNS > Conditional forwarding: ${spec.prefix}.0.0/16 -> ${a.piholeVlan ? gw(spec, a.piholeVlan) : "the router"}, domain ${spec.domain}`);
  P("        (so Pi-hole can name devices from the router's DHCP).");
  P("      - If you sync two Pi-holes (e.g. Nebula Sync), update their addresses in its settings.");
  const rpi = spec.leases.find(l => /pi-?hole/.test(l.name) && /rpi|pi/.test(l.name));
  if (rpi) P(`      - Pi-hole host: if its address is typed into it, switch it to DHCP or change it to ${ip(spec, rpi.vlan, rpi.host)}/24, gateway ${gw(spec, a.byId[rpi.vlan])} when you move its cable.`);
  P("   b. Other things that point at old addresses:");
  P("      - NAS and servers with DNS typed in: change to " + a.piholes.join(" / ") + " (or automatic). Check NFS/SMB mounts and share permissions too.");
  P("      - VPN apps with split tunneling or LAN exclusions: replace the old IPs (router, NAS, Pi-holes) with the new ones,");
  P(`        or exclude ${spec.prefix}.0.0/16 if it accepts a range.`);
  P("      - Tunnels, Docker port bindings, remote-desktop servers and smart-home integrations that use an IP.");
  if (a.piholeVlan) P(`      - If you use Tailscale: on a server, tailscale set --advertise-routes=${spec.prefix}.${a.piholeVlan.id}.0/24 (add other subnets if you want them), then approve it in the admin console.`);
  else P("      - If you use Tailscale: re-advertise the new subnets on a server (tailscale set --advertise-routes=...) and approve them.");
  if (a.adminFrom.length) P(`        Remote router admin in a pinch: over Tailscale, open http://${gw(spec, a.adminFrom[0].v)} (allowed from ${a.adminFrom.map(x => x.ip).join(", ")} only).`);
  P("      - Bookmarks and password manager: update or add the new addresses. The Address plan tab has a CSV with every");
  P(`        name, IP, hostname (name.${spec.domain}) and URL.`);
  P("   c. Before the swap, screenshot your current router's port forwards and any other custom settings: bridge mode turns them off,");
  P("      and so does the new router unless they are in the plan. Add the ones you still need under Port forwards in the planner.");
  P(`   d. The swap: ${rName}'s ${wanPort} -> your modem. If your ISP box is a modem/router combo, turn on its Bridge (passthrough) mode;`);
  P(`      check its manual for which Ethernet port stays active. Then reboot ${rName}. LuCI > Network > Interfaces > wan must show`);
  P("      a public address. 192.168.x or 10.x means the ISP box is still routing; 100.64–100.127 means CGNAT (port forwards can't work).");
  P("   e. Move the server cables to their router ports. Check each Pi-hole answers on its new address");
  P(`      (nslookup example.com <pihole>) BEFORE the next step.`);
  P("   f. Only now: here, uncheck Bench mode, regenerate, and re-run the AP then router scripts. Clients then get the Pi-holes.");
  if (rMin) P("      Each one waits for its own potato-safe confirm after the reboot.");
  P("      Turning bench mode off before the Pi-holes are on the new network leaves every device without DNS.");
  P("   g. Join devices to the new SSIDs.");
  if (a.forwards.length){
    P("   h. Port forwards in this plan. Test each one from outside, for example with a phone on mobile data:");
    for (const x of a.forwards) P(`      - ${x.f.name}: ${PROTO_TEXT[x.f.proto]} ${x.t.out.text} -> ${x.t.addr}:${x.t.inside.text}${x.t.lease ? ` (${x.t.lease.name})` : ""}${x.from ? `, only from ${x.from}` : ""}`);
    P("      Turn off the ones you stop using: untick them in the planner and re-run the router script.");
  }
  P("");
  P("4. AFTER");
  P("   - Turn transmit power down to medium (2.4 GHz lower than 5 GHz) in LuCI > Network > Wireless, on each radio.");
  P("   - After every change, save a fresh backup of that device on your computer (the same two commands as above) and keep the last few.");
  P("   - Monthly: check for updates. Upgrade OpenWrt with owut / Attended Sysupgrade. Don't run apk upgrade on everything.");
  P("     An upgrade keeps your settings but drops potato-safe and its saved copy; the next script run puts it back.");
  P("   - Something broke a day later? ssh in and run: potato-safe restore   (goes back to the settings from before the last script run).");
  P("   - LuCI changes to anything this tool manages get overwritten the next time you re-run a script. Change the plan here.");
  return L.join("\n");
}

function generateAll(spec){
  const a = analyze(spec);
  const out = { analysis: a, files: [] };
  if (a.errors.length) return out;
  out.files.push({ name: "router-setup.sh", text: genRouter(spec, a) });
  for (const ap of spec.aps){
    if (!ap.enabled) continue;
    if (isMesh(ap)) out.files.push({ name: `${ap.name}-prep-wired.sh`, text: genAP(spec, a, Object.assign({}, ap, { uplink: "wired" })) });
    out.files.push({ name: `${ap.name}-setup.sh`, text: genAP(spec, a, ap) });
  }
  for (const sw of (spec.switches || [])){
    if (sw.type === "managed-web") out.files.push({ name: `${sw.name}-vlan-table.txt`, text: genSwitchTable(spec, a, sw) });
    if (sw.type === "managed-openwrt") out.files.push({ name: `${sw.name}-setup.sh`, text: genSwitchOpenWrt(spec, a, sw) });
  }
  out.runbook = genRunbook(spec, a);
  out.summary = genSummary(spec, a);
  return out;
}

/* ---------- what changed between two plans ----------
   Which devices to run again comes from comparing the real scripts, not from guessing by field. Secrets are never shown. */
const COMPARE = {
  top: { hostname: "Router hostname", prefix: "Address prefix", domain: "Local domain", country: "Wi-Fi country", zonename: "Time zone", tz: "Time zone rule", wanDns: "Router's upstream DNS", piholes: "Pi-hole addresses",
    benchMode: "Bench mode", disableIPv6: "IPv6 off", ntpServer: "Router serves time", piholeLookups: "Pi-holes may ask the router for local names", adminFrom: "Router admin also from", mgmtVlan: "AP management VLAN", revert: "Revert timer", mobilityDomain: "802.11r mobility domain", meshId: "Mesh ID", meshKey: "Mesh password" },
  field: { id: "VLAN ID", name: "name", label: "description", internet: "internet", dns: "DNS handed out", blockDns: "block outside DNS", admin: "can open router admin", reach: "can reach", dhcp: "DHCP", poolStart: "pool start", poolEnd: "pool end", lease: "lease time",
    ssid: "Wi-Fi name", psk: "Wi-Fi password", sec: "Wi-Fi security", bands: "Wi-Fi bands", wifiOn: "Wi-Fi", isolate: "client isolation", roaming: "fast roaming", mode: "mode", vlan: "VLAN", host: "host number", mac: "MAC address", model: "model", read: "ports read from the device",
    customLan: "LAN ports", customWan: "WAN port", port: "port", uplink: "uplink", meshVlan: "mesh carries", mgmtTagged: "management tagged", ch2: "2.4 GHz channel", ch5: "5 GHz channel", w2: "2.4 GHz width", w5: "5 GHz width", enabled: "turned on", on: "turned on", link: "plugged into", type: "type", uplinkPort: "uplink port",
    src: "from", dest: "to", destIp: "destination IP", proto: "protocol", to: "device", ip: "address", toPort: "inside port", from: "only from", conf: "WireGuard config", bypass: "devices that skip the VPN" },
  quiet: new Set(["psk", "meshKey", "conf", "mac", "read", "meshId", "mobilityDomain"]),   // say that it changed, not to what
  words: { wan: "direct", proton: "through VPN", none: "none", pihole: "Pi-holes", both: "both", "2g": "2.4 GHz", "5g": "5 GHz" },
  revert: { default: "default", none: "no timer" }
};
function compareValue(k, v){
  if (v === true) return "on"; if (v === false) return "off";
  if (v == null || v === "" || (Array.isArray(v) && !v.length)) return "blank";
  if (k === "link") return !v.to ? "not set" : isWifiLink(v.to) ? wifiLabel(v.to) : v.to + (v.port ? " " + v.port : "");
  if (k === "proto") return PROTO_TEXT[v] || String(v);
  if (k === "revert") return COMPARE.revert[v] || v + " minutes";
  if (k === "internet" || k === "dns" || k === "bands") return COMPARE.words[v] || String(v);
  return Array.isArray(v) ? v.join(", ") : typeof v === "object" ? "changed" : String(v);
}
const withoutNotes = t => t.split("\n").filter(l => !/^\s*(#|$)/.test(l) && !/^Generated /.test(l) && !/^\[ -n "\$TIMER" \]/.test(l)).join("\n");   // comments, dates and the revert time don't change a device
function comparePlans(before, after){
  const same = (x, y) => JSON.stringify(x == null ? "" : x) === JSON.stringify(y == null ? "" : y);
  const changes = [];
  const say = (area, text) => changes.push({ area, text });
  before = Object.assign({ revert: "default" }, before); after = Object.assign({ revert: "default" }, after);
  const fields = (area, x, y, skip) => {
    for (const k of new Set([...Object.keys(x), ...Object.keys(y)])){
      if ((skip || []).includes(k) || !COMPARE.field[k] || same(x[k], y[k])) continue;
      say(area, COMPARE.quiet.has(k) ? `${COMPARE.field[k]} changed` : `${COMPARE.field[k]}: ${compareValue(k, x[k])} → ${compareValue(k, y[k])}`);
    }
  };
  const lists = (x, y, key, other, title, skip) => {
    x = x || []; y = y || [];
    const left = y.slice(), gone = [];
    const take = f => { const i = left.findIndex(f); return i < 0 ? null : left.splice(i, 1)[0]; };
    const pairs = [];
    for (const p of x){ const m = take(r => key(r) === key(p)); if (m) pairs.push([p, m]); else gone.push(p); }
    for (const p of gone){ const o = other && other(p); const m = o ? take(r => other(r) === o) : null; if (m) pairs.push([p, m]); else say(title(p), "removed"); }
    for (const [p, m] of pairs){
      fields(title(m), p, m, skip);
      if (Array.isArray(p.ports) && Array.isArray(m.ports)) lists(p.ports, m.ports, r => r.name, null, r => `${title(m)}, port ${r.name}`);
    }
    for (const m of left) say(title(m), "added");
  };
  for (const [k, lab] of Object.entries(COMPARE.top)) if (!same(before[k], after[k])) say("General", COMPARE.quiet.has(k) ? `${lab} changed` : `${lab}: ${compareValue(k, before[k])} → ${compareValue(k, after[k])}`);
  fields("Router", before.router || {}, after.router || {});
  fields("Router's own Wi-Fi", before.routerRadio || {}, after.routerRadio || {});
  lists(before.vlans, after.vlans, v => v.id, v => v.name, v => `VLAN ${v.id} (${v.name})`);
  lists(before.ports, after.ports, p => p.name, null, p => `Router port ${p.name}`);
  lists(before.aps, after.aps, x => x.name, x => String(x.host), x => `AP ${x.name}`);
  lists(before.switches, after.switches, x => x.name, x => x.host ? String(x.host) : "", x => `Switch ${x.name}`);
  lists(before.leases, after.leases, x => x.name, x => normMac(x.mac), x => `Reservation ${x.name}`);
  fields("VPN", vpnOf(before), vpnOf(after));
  lists(before.forwards, after.forwards, x => x.name, x => `${x.proto}${x.port}`, x => `Port forward ${x.name}`);
  lists(before.rules, after.rules, x => x.name, x => `${x.src}${x.dest}${x.destIp}${x.port}`, x => `Rule ${x.name}`);
  if (!same(before.others, after.others)) say("Other devices", "changed (map only)");
  if (!same(before.map, after.map)) say("Network map", "layout, notes or planned lines changed (map only)");

  /* Can an AP or switch still be reached when only it, or only the router, has changed? If not, they have to change together. */
  const way = (sp, d) => {
    if (isMesh(d)) return ["mesh", sp.prefix, d.meshVlan, sp.meshId, sp.meshKey, sp.routerRadio.ch5].join("|");
    const feed = d.link && d.link.to ? portCarries(sp, d.link.to, d.link.port) : null;
    return ["wired", sp.prefix, sp.mgmtVlan, !!d.mgmtTagged, feed ? feed.vlan : ""].join("|");
  };
  const infra = sp => [...sp.aps.filter(x => x.enabled), ...(sp.switches || []).filter(isManaged)];
  const together = infra(after).some(d => { const o = infra(before).find(x => x.name === d.name); return o && way(before, o) !== way(after, d); });
  const res = { changes, rerun: [], note: "", together };
  const A = generateAll(before), B = generateAll(after);
  if (B.analysis.errors.length){ res.note = "Fix the errors above first. Then this tab can tell which devices to run again."; return res; }
  if (A.analysis.errors.length){ res.note = "The plan you're comparing with has errors, so it never had scripts. Run every device's script."; return res; }
  const files = o => new Map(o.files.map(f => [f.name, withoutNotes(f.text)]));
  const fa = files(A), fb = files(B);
  const hostOf = (sp, file) => { const d = [...sp.aps, ...(sp.switches || [])].find(x => file.startsWith(x.name + "-")); return d ? { name: d.name, host: d.host } : null; };
  const goneFiles = [...fa.keys()].filter(f => !fb.has(f));
  for (const [f, text] of fb){
    if (fa.get(f) === text || /-prep-wired\.sh$/.test(f)) continue;
    const dev = f === "router-setup.sh" ? { name: "router" } : hostOf(after, f);
    const table = /-vlan-table\.txt$/.test(f);
    let how = table ? "Update it in the switch's own web page" : "Run it again";
    if (!fa.has(f)){
      const old = goneFiles.map(g => hostOf(before, g)).find(o => o && dev && o.host === dev.host && o.name !== dev.name);
      how = old ? `Renamed from ${old.name}: ${table ? "update it in the switch's own web page" : "run it on the same device"}` : table ? "New: set it up in the switch's own web page" : "New: follow its steps in the runbook";
    }
    res.rerun.push({ device: dev ? dev.name : f, file: f, how });
  }
  const now = new Set([...after.aps.filter(x => x.enabled), ...(after.switches || [])].map(x => String(x.host)));
  for (const g of goneFiles){
    const o = hostOf(before, g);
    if (o && !/-prep-wired\.sh$/.test(g) && !now.has(String(o.host)) && !res.rerun.some(r => r.device === o.name)) res.rerun.push({ device: o.name, file: "", how: "No longer in the plan: unplug it, or reset it before you reuse it" });
  }
  res.rerun.sort((x, y) => (x.device === "router") - (y.device === "router"));   // APs and switches first, the router last
  return res;
}

if (typeof module !== "undefined") module.exports = { defaultSpec, generateAll, analyze, parseProton, parseBoard, PRESETS, deviceInfo, portCarries, SWITCH_TYPES, PT_VERSION, WIFI, WIFI_ROAM, WIFI_AP, parsePorts, forwardTarget, comparePlans, SAFE_TOOL, SAFE_INIT, VLAN_PRESETS, nextVlanPreset, addVlan, vpnOf, revertMinutes, REVERT_CHOICES };
