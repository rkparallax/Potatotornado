// usage: node test/gen.js <built.html|src/gen.js> <mode>
const fs = require("fs");
const src = fs.readFileSync(process.argv[2], "utf8");
const m = src.match(/<script id="gen">([\s\S]*?)<\/script>/);
const mod = { exports: {} };
new Function("module", "require", m ? m[1] : src)(mod, require);
const G = mod.exports;
const mode = process.argv[3] || "defaults";
const spec = mode === "defaults" ? G.defaultSpec() : require("./fullplan.js")(G);
if (mode !== "defaults") {
  spec.leases.forEach((l, i) => l.mac = "aa:bb:cc:00:11:" + (20 + i));
  spec.vlans[3].internet = "proton";
  spec.proton.on = true;
  spec.proton.conf = "[Interface]\nPrivateKey = aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789abcdEFG=\nAddress = 10.2.0.2/32\n[Peer]\nPublicKey = ZyXwVuTsRqPoNmLkJiHgFeDcBa9876543210zyxwvUT=\nAllowedIPs = 0.0.0.0/0\nEndpoint = 203.0.113.45:51820";
  spec.proton.bypass = "10.10.30.40";
  spec.adminFrom = "10.10.10.10";
  spec.aps[1].enabled = true;
  if (mode === "mesh") spec.aps[0].uplink = "mesh";
  if (mode === "switches") {
    spec.ports[0] = { name: "lan1", mode: "trunk", vlan: 5 };
    spec.switches.push({ name: "sw-1", type: "managed-web", host: 10, model: "", read: null, customLan: "", uplinkPort: "8",
      link: { to: "router", port: "lan1" },
      ports: [1,2,3,4,5,6,7,8].map(n => ({ name: String(n), mode: n === 8 || n <= 3 ? "trunk" : n <= 5 ? "access" : "unused", vlan: n === 8 || n <= 3 ? 5 : 20 })) });
    spec.switches.push({ name: "sw-2", type: "managed-openwrt", host: 11, model: "custom", read: null, customLan: "lan1 lan2 lan3 lan4", uplinkPort: "lan1",
      link: { to: "sw-1", port: "3" },
      ports: [{ name: "lan1", mode: "trunk", vlan: 5 }, { name: "lan2", mode: "access", vlan: 30 }, { name: "lan3", mode: "access", vlan: 30 }, { name: "lan4", mode: "unused", vlan: 20 }] });
    spec.switches.push({ name: "house", type: "unmanaged", link: { to: "router", port: "lan2" }, ports: [] });
    spec.aps[0].link = { to: "sw-1", port: "1" };
    spec.aps[1].link = { to: "sw-1", port: "2" };
    spec.leases[0].link = { to: "house", port: "" };
    spec.leases[1].link = { to: "house", port: "" };
    spec.leases[3].link = { to: "sw-1", port: "4" };
  }
}
const out = G.generateAll(spec);
const A = out.analysis;
console.log(mode, "ERRORS", A.errors, "\nWARN", A.warnings, "\nINFO", A.infos.length);
const dir = `test/out/${mode}`;
fs.mkdirSync(dir, { recursive: true });
for (const f of fs.readdirSync(dir)) fs.unlinkSync(`${dir}/${f}`);
for (const f of out.files) fs.writeFileSync(`${dir}/${f.name}`, f.text);
if (out.runbook) fs.writeFileSync(`${dir}/runbook.txt`, out.runbook);
console.log(out.files.map(f => f.name).join(" "));
if (A.errors.length) process.exitCode = 1;
