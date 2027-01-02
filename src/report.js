"use strict";
/* Tested-device report. Builds a message for the project's GitHub issues from parsed facts only.
   Never included: Wi-Fi names, mesh ID, mobility domain, MAC addresses, hostnames, device names, addresses,
   VLAN numbers, firewall layout, VPN details, time zone, or anything copied raw from pasted device output. */
const RPT = { devices: {}, worked: {}, country: false, notes: "", versions: {} };
const WORKED = [
  ["dry", "Dry run looked right"],
  ["applied", "Script applied without errors"],
  ["wifi", "Wi-Fi networks came up"],
  ["vlans", "VLANs kept networks apart as planned"],
  ["mesh", "Mesh link worked"],
  ["roam", "Fast roaming worked"],
  ["vpn", "VPN routing worked"],
  ["switch", "Switch VLAN table or script worked"]
];
function reportDevices(){
  const out = [{ key: "router", role: "Router", dev: spec.router, info: deviceInfo(spec.router, "router") }];
  for (const a of spec.aps) if (a.enabled) out.push({ key: "ap:" + a.name, role: isMesh(a) ? "Access point (mesh uplink)" : "Access point (wired uplink)", dev: a, info: deviceInfo(a, "ap") });
  for (const s of spec.switches) if (s.type === "managed-openwrt") out.push({ key: "sw:" + s.name, role: "Switch (OpenWrt)", dev: s, info: deviceInfo(s, "switch") });
  return out;
}
function reportText(){
  const devs = reportDevices().filter(d => RPT.devices[d.key]);
  const L = [];
  L.push(`### Potato Tornado tested-device report`, ``, `- Planner version: ${PT_VERSION}`);
  if (RPT.country) L.push(`- Wi-Fi country: ${String(spec.country || "").toUpperCase().replace(/[^A-Z]/g, "").slice(0, 2)}`);
  for (const d of devs){
    const i = d.info, r = d.dev.read || {};
    const ver = (RPT.versions[d.key] || r.release || "").replace(/[^0-9A-Za-z.\-+ ]/g, "").slice(0, 24);
    L.push(``, `#### ${d.role}: ${i.name}`);
    if (i.board) L.push(`- Board: \`${i.board}\``);
    L.push(`- OpenWrt: ${ver || "not given"}`);
    if (r.kernel) L.push(`- Kernel: ${String(r.kernel).replace(/[^0-9A-Za-z.\-+]/g, "").slice(0, 32)}`);
    L.push(`- How it was set: ${i.source === "preset" ? "preset" : i.source === "read" ? "Read from device" : "Custom ports"}`);
    if (i.lan.length) L.push(`- LAN ports: ${i.lan.join(" ")}`);
    if (i.wan) L.push(`- WAN port: ${i.wan}`);
    const bands = (presetById(d.dev.model) || {}).bands || r.bands || [];
    if (bands.length) L.push(`- Radios: ${bands.join(", ")}`);
  }
  const worked = WORKED.filter(([k]) => RPT.worked[k] === "yes").map(w => w[1]);
  const failed = WORKED.filter(([k]) => RPT.worked[k] === "no").map(w => w[1]);
  L.push(``, `#### Results`);
  L.push(worked.length ? worked.map(w => `- [x] ${w}`).join("\n") : "- (nothing ticked)");
  if (failed.length) L.push(failed.map(w => `- [ ] Didn't work: ${w}`).join("\n"));
  const trunks = spec.ports.filter(p => p.mode === "trunk").length, access = spec.ports.filter(p => p.mode === "access").length;
  const aps = spec.aps.filter(a => a.enabled), mesh = aps.filter(isMesh).length;
  const swM = spec.switches.filter(s => s.type === "managed-web").length, swO = spec.switches.filter(s => s.type === "managed-openwrt").length, swU = spec.switches.filter(s => s.type === "unmanaged").length;
  const widths = [spec.routerRadio.w2, spec.routerRadio.w5].join(" / ");
  const dfs = [spec.routerRadio.ch5, ...aps.filter(a => !isMesh(a)).map(a => a.ch5)].some(c => c >= 52 && c <= 144);
  L.push(``, `#### Setup used`,
    `- VLANs: ${spec.vlans.length} · router ports: ${trunks} trunk, ${access} access`,
    `- Access points: ${aps.length}${mesh ? ` (${mesh} mesh)` : ""} · switches: ${swM} web-managed, ${swO} OpenWrt, ${swU} unmanaged`,
    `- VPN: ${spec.vlans.some(v => v.internet === "proton") ? "yes" : "no"} · Pi-hole: ${spec.vlans.some(v => v.dns === "pihole") && splitList(spec.piholes).length ? "yes" : "no"} · fast roaming: ${spec.vlans.some(v => v.roaming && v.ssid) ? "yes" : "no"}`,
    `- Channel widths: ${widths} · DFS channel used: ${dfs ? "yes" : "no"}`);
  const notes = RPT.notes.trim();
  if (notes) L.push(``, `#### Notes`, notes);
  return L.join("\n");
}
/* Things in the notes that look private. Exact secrets from this plan block posting; patterns only warn. */
function reportScan(){
  const n = RPT.notes;
  const block = [], warn = [];
  if (!n.trim()) return { block, warn };
  const secrets = [];
  for (const v of spec.vlans){ if (v.ssid) secrets.push(["a Wi-Fi name", v.ssid]); if (v.psk) secrets.push(["a Wi-Fi password", v.psk]); }
  secrets.push(["the mesh password", spec.meshKey], ["the mesh ID", spec.meshId], ["the mobility domain", spec.mobilityDomain], ["the router's hostname", spec.hostname], ["your domain", spec.domain]);
  for (const l of spec.leases){ secrets.push(["a device name", l.name]); if (l.mac) secrets.push(["a MAC address", l.mac]); }
  for (const o of spec.others.items) secrets.push(["a device name", o.name]);
  for (const a of spec.aps) secrets.push(["an AP name", a.name]);
  for (const s of spec.switches) secrets.push(["a switch name", s.name]);
  for (const f of spec.forwards){ secrets.push(["a port forward's name", f.name]); if (f.from) secrets.push(["an address", f.from]); }
  const pr = parseProton(spec.proton.conf || "");
  if (pr.ok){ secrets.push(["your VPN key", pr.privateKey], ["your VPN endpoint", pr.endpointHost]); }
  const low = n.toLowerCase();
  for (const [what, val] of secrets){
    if (!val || String(val).length < 3) continue;
    if (/^(ap-\d+|sw-\d+|switch-\d+|device-\d+|router|core-router|home\.arpa)$/i.test(val)) continue; // the planner's own defaults are safe
    if (low.includes(String(val).toLowerCase()) && !block.includes(what)) block.push(what);
  }
  if (/\b([0-9a-f]{2}[:-]){5}[0-9a-f]{2}\b/i.test(n)) warn.push("something that looks like a MAC address");
  const ips = (n.match(/\b\d{1,3}(\.\d{1,3}){3}\b/g) || []).filter(x => x !== "192.168.1.1");
  if (ips.length) warn.push("an IP address");
  if (/[A-Za-z0-9+\/]{40,}={0,2}/.test(n)) warn.push("something that looks like a key");
  if (/private\s*key|password|passphrase|psk\b|serial/i.test(n)) warn.push("the word password, key or serial");
  return { block, warn };
}
function reportUrl(text){
  const first = reportDevices().find(d => RPT.devices[d.key]);
  const title = "Tested: " + (first ? first.info.name : "device");
  const q = new URLSearchParams({ template: "tested-device.yml", title, report: text });
  return `${REPO_URL}/issues/new?${q.toString()}`;
}
function renderReport(){
  const dlg = $("reportDlg"); if (!dlg) return;
  const devs = reportDevices();
  const text = reportText(), scan = reportScan();
  const blocked = scan.block.length > 0;
  dlg.querySelector(".rbody").innerHTML = `
    <p class="help" style="margin-top:0">This builds a message for the project's GitHub page. It uses only the hardware facts below: no Wi-Fi names, passwords, keys, MAC or IP addresses, hostnames or device names. Nothing leaves this page until you press Copy or Open issue.</p>
    <fieldset><legend>Which devices did you test? ${ib("report")}</legend>
      ${devs.map(d => `<div class="rdev"><label class="c"><input type="checkbox" data-rdev="${esc(d.key)}" ${RPT.devices[d.key] ? "checked" : ""}><span><b>${esc(d.role)}</b>: ${esc(d.info.name)}${d.info.tested ? ' <span class="badge ok">already tested</span>' : ""}</span></label>
        ${RPT.devices[d.key] ? `<label class="f" style="max-width:220px"><span class="lab">OpenWrt version</span><input type="text" data-rver="${esc(d.key)}" value="${esc(RPT.versions[d.key] ?? (d.dev.read && d.dev.read.release) ?? "")}" placeholder="e.g. 25.12.6"></label>` : ""}</div>`).join("")}
    </fieldset>
    <fieldset><legend>What happened?</legend>
      <div class="rworked">${WORKED.map(([k, l]) => `<div class="rw"><span>${l}</span><div class="seg" role="group" aria-label="${l}">${[["yes", "Worked"], ["no", "Didn't"], ["", "Not tried"]].map(([v, t]) => `<button type="button" data-rwork="${k}" data-v="${v}" aria-pressed="${(RPT.worked[k] || "") === v}">${t}</button>`).join("")}</div></div>`).join("")}</div>
    </fieldset>
    <label class="c"><input type="checkbox" data-rcountry ${RPT.country ? "checked" : ""}> Include my Wi-Fi country code (helps with radio problems, but shows your country)</label>
    <label class="f" style="margin-top:10px"><span class="lab">Notes (optional): what went wrong, workarounds</span><textarea data-rnotes rows="4" style="font-family:var(--body);min-height:90px" placeholder="Describe problems in words. Don't paste scripts, uci output or screenshots.">${esc(RPT.notes)}</textarea></label>
    ${blocked ? `<p class="found bad" role="alert">Your notes contain ${esc(scan.block.join(", "))} from your plan. Remove it before posting.</p>` : ""}
    ${scan.warn.length ? `<p class="found bad" role="status" style="background:var(--warn);color:var(--warnInk)">Check your notes: they contain ${esc(scan.warn.join(", "))}. Remove it unless it's safe to share.</p>` : ""}
    <h4 style="margin:14px 0 6px">The message</h4>
    <pre class="out" style="max-height:260px" tabindex="0">${esc(text)}</pre>
    <p class="help">Posting links your GitHub account to owning this hardware. That's fine for most people; skip it if it isn't for you.</p>
    <div class="outbar"><button type="button" class="primary" data-ract="copy" ${blocked ? "disabled" : ""}>Copy</button><a class="btn" ${blocked ? 'aria-disabled="true" tabindex="-1" style="opacity:.5;pointer-events:none"' : `href="${esc(reportUrl(text))}" target="_blank" rel="noopener noreferrer"`}>Open issue on GitHub</a><button type="button" data-ract="close">Close</button></div>`;
}
function openReport(){
  for (const d of reportDevices()) if (!(d.key in RPT.devices)) RPT.devices[d.key] = !d.info.tested;
  let dlg = $("reportDlg");
  renderReport();
  dlg.showModal();
}
document.addEventListener("change", e => {
  const t = e.target;
  if (t.dataset.rdev !== undefined){ RPT.devices[t.dataset.rdev] = t.checked; renderReport(); }
  else if (t.dataset.rcountry !== undefined){ RPT.country = t.checked; renderReport(); }
});
document.addEventListener("input", e => {
  const t = e.target;
  if (t.dataset.rver !== undefined){ RPT.versions[t.dataset.rver] = t.value; const pre = $("reportDlg").querySelector("pre"); if (pre) pre.textContent = reportText(); }
});
document.addEventListener("focusout", e => { const t = e.target; if (t.dataset && t.dataset.rnotes !== undefined){ RPT.notes = t.value; renderReport(); } if (t.dataset && t.dataset.rver !== undefined) renderReport(); });
document.addEventListener("click", e => {
  const b = e.target.closest("#reportDlg button"); if (!b) return;
  if (b.dataset.rwork){ RPT.worked[b.dataset.rwork] = b.dataset.v; renderReport(); return; }
  if (b.dataset.ract === "close"){ $("reportDlg").close(); return; }
  if (b.dataset.ract === "copy"){
    const ta = $("reportDlg").querySelector("[data-rnotes]"); if (ta) RPT.notes = ta.value;
    if (reportScan().block.length){ renderReport(); return; }
    navigator.clipboard.writeText(reportText()).then(() => flash(b, "Copied"));
  }
});
