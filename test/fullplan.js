/* The six-network plan the tests use: every standard VLAN, a spare AP and four reservations. G = the generator's exports. */
function fullPlan(G){
  const s = G.defaultSpec();
  while (G.nextVlanPreset(s)) G.addVlan(s);
  s.vlans.sort((a, b) => a.id - b.id);
  s.vlans.find(v => v.name === "lan").reach = ["mgmt", "servers", "iot", "cams", "guest"];
  s.mgmtVlan = 5; s.piholes = "10.10.10.53";
  s.ports = [["lan1", "trunk", 5], ["lan2", "access", 10], ["lan3", "access", 10], ["lan4", "access", 20], ["lan5", "access", 20]].map(([name, mode, vlan]) => ({ name, mode, vlan }));
  s.aps.push(Object.assign({}, s.aps[0], { name: "ap-2", host: 3, ch2: 6, ch5: 100, enabled: false, link: { to: "", port: "" } }));
  s.leases = [["server", 10, 10, "lan2"], ["nas", 10, 20, "lan3"], ["pihole", 10, 53, ""], ["printer", 20, 30, ""]].map(([name, vlan, host, port]) => ({ name, mac: "", vlan, host, link: { to: port ? "router" : "", port } }));
  s.rules = [{ on: false, name: "Example: server to one IoT device", src: "servers", dest: "iot", destIp: "10.10.30.40", port: "8080", proto: "tcp" }];
  return s;
}
if (typeof module !== "undefined") module.exports = fullPlan;
