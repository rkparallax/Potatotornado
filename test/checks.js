// Checks for port forwards, safe apply, the runbook and plan comparison. Node 18+, no dependencies.
// usage: node test/checks.js     Prints one line per check and exits non-zero if any fail.
const path = require("path");
const G = require(path.join(__dirname, "..", "src", "gen.js"));
let failed = 0;
const ok = (name, cond, extra) => { if (!cond) failed++; console.log((cond ? "PASS " : "FAIL ") + name + (!cond && extra !== undefined ? "  [" + JSON.stringify(extra) + "]" : "")); };
const clone = o => JSON.parse(JSON.stringify(o));

const base = require("./fullplan.js")(G);
base.leases.forEach((l, i) => l.mac = "aa:bb:cc:00:11:" + (20 + i));
base.aps[1].enabled = true;
const plan = f => { const s = clone(base); f && f(s); return s; };
const fwd = o => Object.assign({ on: true, name: "Web", proto: "tcp", port: "8443", to: "server", ip: "", toPort: "", from: "" }, o);
const withFwd = (...list) => plan(s => { s.forwards = list.map(fwd); });
const errs = s => G.analyze(s).errors, warns = s => G.analyze(s).warnings;
const script = (s, name = "router-setup.sh") => { const o = G.generateAll(s); if (o.analysis.errors.length) throw new Error(o.analysis.errors.join("; ")); return o.files.find(f => f.name === name).text; };

// ---- port forwards ----
ok("a normal forward has no errors or warnings", !errs(withFwd({})).length && !warns(withFwd({})).length, [errs(withFwd({})), warns(withFwd({}))]);
for (const [what, o] of [["empty port", { port: "" }], ["port 0", { port: "0" }], ["port 70000", { port: "70000" }], ["backwards range", { port: "90-80" }], ["text port", { port: "http" }], ["bad inside port", { toPort: "x" }],
  ["range to a different inside port", { port: "100-110", toPort: "200" }], ["single port to a range", { toPort: "1-5" }], ["no name", { name: " " }], ["unknown device", { to: "nope" }], ["no device", { to: "" }], ["bad address", { to: "", ip: "10.10.10.300" }],
  ["address outside the plan", { to: "", ip: "192.168.1.5" }], ["the router itself", { to: "", ip: "10.10.20.1" }], ["bad source", { from: "my office" }], ["bad source range", { from: "1.2.3.4/40" }], ["two sources", { from: "1.2.3.4 5.6.7.8" }], ["bad protocol", { proto: "icmp" }]])
  ok(`error: ${what}`, errs(withFwd(o)).length >= 1, errs(withFwd(o)));
ok("a turned-off forward isn't checked or written", !errs(withFwd({ on: false, port: "" })).length && !/gen_pf/.test(script(withFwd({ on: false }))));
ok("same outside port twice is an error", errs(withFwd({}, { name: "B", to: "nas" })).length === 1);
ok("overlapping ranges are an error", errs(withFwd({ port: "100-200" }, { name: "B", port: "150" })).length === 1);
ok("TCP and UDP on the same port are fine", !errs(withFwd({}, { name: "B", proto: "udp" })).length);
ok("both clashes with TCP", errs(withFwd({ proto: "both" }, { name: "B" })).length === 1);
ok("same port for two different sources is fine", !errs(withFwd({ from: "198.51.100.1" }, { name: "B", from: "198.51.100.2" })).length);
ok("warns about Remote Desktop, even on another outside port", warns(withFwd({ port: "50000", toPort: "3389" })).some(w => /Remote Desktop/.test(w)));
ok("no such warning when it's limited to one address", !warns(withFwd({ port: "3389", from: "198.51.100.1" })).length);
ok("warns when the device has no MAC", warns(plan(s => { s.leases[0].mac = ""; s.forwards = [fwd({})]; })).some(w => /no MAC/.test(w)));
ok("warns when a typed address isn't reserved", warns(withFwd({ to: "", ip: "10.10.10.99" })).some(w => /no DHCP reservation/.test(w)));
ok("warns about a network without internet", warns(plan(s => { s.leases.push({ name: "cam", mac: "aa:bb:cc:00:22:01", vlan: 50, host: 9, link: { to: "", port: "" } }); s.forwards = [fwd({ to: "cam" })]; })).some(w => /no internet on purpose/.test(w)));
ok("warns when it goes to an AP", warns(withFwd({ to: "", ip: "10.10.5.2" })).some(w => /APs or switches/.test(w)));
{
  const t = script(withFwd({ name: "Bob's `x` $(reboot)", proto: "both", port: "21115-21119", from: "203.0.113.0/24" }));
  ok("writes the forward", /src_dport='21115-21119'/.test(t) && /proto='tcp udp'/.test(t) && /dest_ip='10.10.10.10'/.test(t) && /src_ip='203.0.113.0\/24'/.test(t));
  ok("names are quoted, never run", t.includes("name='Bob'\\''s `x` $(reboot)'"));
  const zones = [...t.matchAll(/reflection_zone='(\w+)'/g)].map(m => m[1]);
  ok("public address works from networks that may reach the device, and no others", zones.join() === "servers,lan", zones);
}
const vpn = f => plan(s => { s.vlans[3].internet = "proton"; s.proton.on = true; s.proton.conf = "[Interface]\nPrivateKey = a\nAddress = 10.2.0.2/32\n[Peer]\nPublicKey = b\nEndpoint = 203.0.113.45:51820"; s.leases.push({ name: "plug", mac: "aa:bb:cc:00:22:02", vlan: 30, host: 40, link: { to: "", port: "" } }); s.forwards = [fwd({ to: "plug", toPort: "80" })]; f && f(s); });
{
  const t = script(vpn());
  ok("device on a VPN network: answers go out directly, before the VPN policy", /pbr\.gen_pf_1\.src_port='80'/.test(t) && t.indexOf("pbr.gen_pf_1=policy") < t.indexOf("pbr.gen_vpn_iot=policy"));
  ok("not needed for a device that skips the VPN", !/pbr\.gen_pf/.test(script(vpn(s => { s.proton.bypass = "10.10.30.40"; }))));
}

// ---- scripts ----
{
  const o = G.generateAll(plan(s => { s.vlans[1].label = "Servers\nreboot"; }));
  ok("a line break in a description can't become a command", !o.files.some(f => /^reboot$/m.test(f.text.replace(/sleep 5\nreboot\n$/, ""))) );
  for (const f of o.files){
    const save = f.text.indexOf('potato-safe save "$TIMER" || die'), commit = f.text.indexOf('uci commit "$c"');
    ok(`${f.name}: keeps the old settings before the first change is saved`, save > 0 && save < commit);
    ok(`${f.name}: unknown options stop it`, /unknown option/.test(f.text));
  }
  ok("router: 10-minute timer by default", /\[ -n "\$TIMER" \] \|\| TIMER=10$/m.test(o.files[0].text));
  ok("AP: no timer on the first run, 20 minutes after", /\[ -f "\$STATE" \] && TIMER=20 \|\| TIMER=0/.test(o.files[1].text));
  ok("nothing mentions the old backup in /tmp", !o.files.some(f => /before-netplan/.test(f.text)));
}

// ---- runbook ----
{
  const rb = f => G.generateAll(plan(f)).runbook;
  const custom = rb(s => { s.router = { model: "custom", read: null, customLan: "lan1 lan2 lan3 lan4 lan5", customWan: "wan" }; for (const a of s.aps) a.model = "custom"; });
  ok("other hardware: no Flint or Zyxel steps", !/Flint|Zyxel|zysh|NWA50/i.test(custom), (custom.match(/.*(Flint|Zyxel|zysh|NWA50).*/i) || [])[0]);
  ok("other hardware: points to OpenWrt's device pages", /openwrt\.org\/toh\/start/.test(custom));
  ok("tested hardware keeps its own steps", /Current Image num = 1/.test(rb()) && /Flint 2's WAN port \(eth1\)/.test(rb()));
  const read = { board: "acme,ap1", model: "Acme AP1", release: "25.12.3", kernel: "", lan: ["eth0"], wan: "", bands: [], preset: null };
  ok("a device that was read is known to run OpenWrt", /already on it \(Acme AP1/.test(rb(s => { s.aps[0].model = "read"; s.aps[0].read = read; })));
  ok("has the confirm line for the router and each AP", ["10.10.20.1", "10.10.5.2", "10.10.5.3"].every(x => rb().includes(`ssh root@${x} potato-safe confirm`)));
  ok("lists the port forwards on cutover day", /Web: TCP 8443 -> 10\.10\.10\.10:8443 \(server\)/.test(rb(s => { s.forwards = [fwd({})]; })));
  ok("mesh runbook builds", /potato-safe confirm/.test(rb(s => { s.aps[0].uplink = "mesh"; })));
}

// ---- what changed ----
const cmp = (f, g) => G.comparePlans(plan(f), plan(g));
const devs = (f, g) => cmp(f, g).rerun.map(r => r.device).join();
const none = s => s;
ok("nothing changed", !cmp(none, none).changes.length && !cmp(none, none).rerun.length);
for (const [what, f, want] of [
  ["moving a box on the map", s => { s.map.pos = { router: [1, 2] }; }, ""],
  ["editing a description", s => { s.vlans[1].label = "x"; }, ""],
  ["a turned-off forward", s => { s.forwards = [fwd({ on: false })]; }, ""],
  ["a reservation without a MAC", s => { s.leases.push({ name: "x", mac: "", vlan: 20, host: 44, link: { to: "", port: "" } }); }, ""],
  ["a port forward", s => { s.forwards = [fwd({})]; }, "router"],
  ["an AP channel", s => { s.aps[1].ch5 = 157; }, "ap-2"],
  ["a Wi-Fi password", s => { s.vlans[3].psk = "new-secret-123"; }, "ap-1,ap-2,router"],
  ["turning bench mode off", s => { s.benchMode = false; }, "ap-1,ap-2,router"],
  ["a router port", s => { s.ports[4].vlan = 30; }, "router"]
]) ok(`run again after ${what}: ${want || "nothing"}`, devs(none, f) === want, devs(none, f));
{
  const secret = "new-secret-123", r = cmp(none, s => { s.vlans[3].psk = secret; s.meshKey = secret; s.proton.on = true; s.proton.conf = secret; s.leases[0].mac = "aa:bb:cc:dd:ee:ff"; });
  const text = JSON.stringify(r);
  ok("passwords, keys and MACs are never shown", !text.includes(secret) && !text.includes(base.vlans[3].psk) && !text.includes(base.meshKey) && !text.includes("dd:ee:ff") && /Wi-Fi password changed/.test(text));
  const ren = cmp(none, s => { s.aps[0].name = "hall"; });
  ok("a renamed AP is one device, not one gone and one new", ren.rerun.length === 1 && /Renamed from ap-1/.test(ren.rerun[0].how), ren.rerun);
  const off = cmp(none, s => { s.aps[1].enabled = false; });
  ok("an AP that's turned off is listed as gone", off.rerun.some(x => x.device === "ap-2" && /No longer/.test(x.how)), off.rerun);
  ok("a new AP is listed as new", cmp(s => { s.aps.splice(1, 1); }, none).rerun.some(x => x.device === "ap-2" && /New/.test(x.how)));
  ok("with errors in the plan it says to fix them first", /Fix the errors/.test(cmp(none, s => { s.forwards = [fwd({ port: "" })]; }).note));
}
for (const [what, f, want] of [["address prefix", s => { s.prefix = "10.44"; s.piholes = "10.44.10.53"; }, true], ["management tagging", s => { s.aps[0].mgmtTagged = true; s.ports[0].vlan = 20; }, true], ["Wi-Fi password", s => { s.vlans[3].psk = "new-secret-123"; }, false], ["AP channel", s => { s.aps[0].ch5 = 157; }, false], ["port forward", s => { s.forwards = [fwd({})]; }, false]])
  ok(`${what}: ${want ? "devices have to change together" : "one at a time is fine"}`, cmp(none, f).together === want);
// ---- new plans and standard VLANs ----
{
  const s = G.defaultSpec(), a = G.analyze(s);
  ok("a new plan: one network, one AP, no errors or warnings", s.vlans.length === 1 && s.aps.length === 1 && !s.leases.length && !a.errors.length && !a.warnings.length, [a.errors, a.warnings]);
  const added = []; for (let i = 0; i < 7; i++){ added.push(G.addVlan(s).vlan.name); const e = G.analyze(s).errors; if (e.length) ok("no errors after adding " + added[i], false, e); }
  ok("VLANs are added in order, then blank ones", added.join() === "iot,guest,servers,cams,mgmt,vlan60,vlan70", added);
  ok("the primary network can reach each new one, not the other way round", s.vlans[0].reach.length === 7 && s.vlans.slice(1).every(v => !v.reach.length));
  const r = G.defaultSpec(); G.addVlan(r); r.vlans[1].name = "things"; r.vlans[1].sug.nameOn = false;
  ok("a renamed standard VLAN isn't offered again", G.nextVlanPreset(r).name === "guest");
  r.vlans.splice(1, 1); ok("a removed one is", G.nextVlanPreset(r).name === "iot");
}

// ---- revert timer ----
for (const [v, router, ap] of [["default", 10, 20], ["5", 5, 5], ["8", 8, 8], ["30", 30, 30], ["60", 60, 60]]){
  const s = plan(x => { x.revert = v; });
  ok(`timer ${v}: router ${router}, AP ${ap}, first AP run none`, new RegExp(`\\|\\| TIMER=${router}$`, "m").test(script(s)) && script(s, "ap-1-setup.sh").includes(`[ -f "$STATE" ] && TIMER=${ap} || TIMER=0`) && G.generateAll(s).runbook.includes(`within ${router} minutes`));
}
{
  const s = plan(x => { x.revert = "none"; }), rb = G.generateAll(s).runbook;
  ok("no timer: scripts, warning and runbook agree", /\|\| TIMER=0$/m.test(script(s)) && /\|\| TIMER=0$/m.test(script(s, "ap-1-setup.sh")) && warns(s).some(w => /revert timer is off/i.test(w)) && !/potato-safe confirm/.test(rb) && /potato-safe restore/.test(rb));
  ok("changing only the timer needs no re-run", devs(none, x => { x.revert = "30"; }) === "" && cmp(none, x => { x.revert = "30"; }).changes[0].text === "Revert timer: default → 30 minutes");
  const r2 = G.generateAll(plan()).runbook;
  ok("runbook: a backup step for the router and each AP", ["10.10.20.1", "10.10.5.2", "10.10.5.3"].every(x => r2.includes(`ssh root@${x} "sysupgrade -b /tmp/`)));
}

// ---- VPN switch ----
{
  const key = "sEcReTkEy0123456789", conf = `[Interface]\nPrivateKey = ${key}\nAddress = 10.2.0.2/32\n[Peer]\nPublicKey = b\nEndpoint = 203.0.113.45:51820`;
  const off = plan(s => { s.proton = { on: false, conf, bypass: "" }; });
  ok("VPN off: the key is in no script or runbook", !JSON.stringify(G.generateAll(off)).includes(key) || !G.generateAll(off).files.some(f => f.text.includes(key)));
  ok("VPN off but a network needs it: an error, never a silent direct route", errs(plan(s => { s.proton = { on: false, conf, bypass: "" }; s.vlans[3].internet = "proton"; })).some(e => /VPN for the router is off/.test(e)));
  ok("a plan from before the switch keeps its VPN", !errs(plan(s => { s.proton = { conf, bypass: "" }; s.vlans[3].internet = "proton"; })).length);
  ok("turning it off shows up without the key", JSON.stringify(G.comparePlans(plan(s => { s.proton = { on: true, conf, bypass: "" }; }), off)).includes("turned on: on → off") && !JSON.stringify(G.comparePlans(plan(s => { s.proton = { on: true, conf, bypass: "" }; }), off)).includes(key));
}
console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
