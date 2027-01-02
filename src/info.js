"use strict";
/* Info bubbles: one entry per item. g = the Guide section it links to. */
const INFO = {
  // header + sections
  header: { t: "Saving and themes", g: "saving", b: "Export plan saves everything to a file you keep. Import plan loads it back. Nothing is stored in the browser except your Light/Dark and layout choices." },
  layout: { t: "Page layout", g: "saving", b: "Widescreen puts the forms on the left and keeps the map in view on the right. Made for 27 and 32 inch monitors; it needs a window at least 1,600 pixels wide." },
  revert: { t: "Revert timer", g: "safe", b: "After a script runs, the device waits this long for your potato-safe confirm, then goes back to the old settings by itself. A longer time helps when you change several devices together." },
  addVlan: { t: "Add VLAN", g: "vlans", b: "Adds the next standard network with its usual settings: IoT, Guest, Servers, Cameras, then Network gear. After those you get a blank one. Your primary network can reach it; it can't reach yours." },
  start: { t: "How this tool works", g: "start", b: "Fill in the plan from top to bottom. The checks at the bottom catch mistakes, then you download one script per device plus a runbook with the steps in order." },
  hardware: { t: "Hardware", g: "hardware", b: "Tell the planner what each device is. Pick a tested model, read the ports straight from the device, or type them in yourself." },
  map: { t: "Network map", g: "map", b: "A drawing of the plan: what plugs into what, on which port, carrying which networks. Click anything to edit it, drag boxes to arrange them, and connect boxes by dragging the round handle." },
  undo: { t: "Undo and redo", g: "undo", b: "Steps back through your last 50 changes anywhere in the plan, map included (Ctrl+Z, Ctrl+Shift+Z). Zoom, selection and theme aren't changes, so they're skipped." },
  general: { t: "General settings", g: "general", b: "Settings that apply to the whole network: names, address prefix, DNS, time and the router's own Wi-Fi." },
  vlans: { t: "VLANs and Wi-Fi", g: "vlans", b: "Each VLAN is a separate network with its own addresses and firewall zone. Give one a Wi-Fi name (SSID) to broadcast it." },
  ports: { t: "Router ports", g: "ports", b: "What each of the router's LAN ports carries: one network (access), all of them (trunk), or nothing (unused)." },
  leases: { t: "DHCP reservations", g: "leases", b: "Fixed addresses for devices you want to find at the same address every time, such as a NAS or a printer." },
  vpn: { t: "VPN for the router", g: "vpn", b: "Send chosen VLANs through a WireGuard VPN at the router, with a kill switch. Optional." },
  rules: { t: "Extra allow rules", g: "rules", b: "Small holes between networks for one device or one port, beyond the Can reach boxes." },
  forwards: { t: "Port forwards", g: "forwards", b: "Lets the internet reach one service on one of your devices. Add only what you need, and turn it off when you stop using it." },
  checks: { t: "Checks and outputs", g: "outputs", b: "Problems with the plan show here first. When there are no errors, the tabs hold the address plan, the runbook and one script or table per device." },

  // router
  routerModel: { t: "Router model", g: "hardware", b: "Pick a preset, choose Read from device to get the ports from the router itself, or Custom to type the port names in." },
  readDevice: { t: "Read from device", g: "read", b: "Run one read-only command on the device and paste what it prints. The planner reads the board name, ports and radios from that text. Nothing is sent anywhere." },
  tested: { t: "Tested on hardware", g: "contribute", b: "Someone has run this tool's scripts on this exact model. Untested devices still work in principle: every script checks the real ports before changing anything." },
  customLan: { t: "LAN port names", g: "hardware", b: "The names OpenWrt uses for this device's LAN ports, separated by spaces, for example lan1 lan2 lan3. Read from device fills these in for you." },
  customWan: { t: "WAN port name", g: "hardware", b: "The port that goes to your modem, often wan or eth1. It's never used as a LAN port." },

  // APs
  aps: { t: "Access points", g: "aps", b: "Each AP gets its own setup script. Add as many as you need; each takes the next free management address." },
  apName: { t: "AP name", g: "aps", b: "Becomes the AP's hostname and the script's file name. Letters, digits and dashes." },
  apModel: { t: "AP model", g: "aps", b: "Pick a tested model, read the AP's ports from the device, or choose Custom and type its port name." },
  apHost: { t: "Host number", g: "aps", b: "The last number of the AP's address on the management VLAN. Keep it outside the DHCP pool." },
  apPort: { t: "AP port", g: "aps", b: "The AP's Ethernet port name in OpenWrt, for example eth0 or lan. Filled in from the model." },
  apUplink: { t: "Uplink", g: "mesh", b: "Wired carries every network over the cable. Mesh is a temporary wireless link to the router that carries one network only, for an AP that has no cable yet." },
  apMeshVlan: { t: "Mesh carries", g: "mesh", b: "The one network a meshed AP serves. Wireless mesh can't carry VLAN tags, so pick the network people need most there." },
  apMgmtTagged: { t: "Mgmt tagged", g: "aps", b: "Tick this only when the port feeding the AP sends a different VLAN untagged, so the AP must find management as a tagged VLAN." },
  apCh: { t: "Channels", g: "channels", b: "Give neighbouring radios different channels. On 2.4 GHz use only 1, 6 or 11. 5 GHz channels 52–144 are DFS (radar) channels: fine, with a short wait at start-up." },
  apOn: { t: "On", g: "aps", b: "Turned-off APs stay in the plan but get no script." },
  link: { t: "Plugged into", g: "map", b: "Which device and port the cable goes to, or Wi-Fi for wireless devices. The map draws it, and the checks make sure that port carries the right networks." },
  cableNote: { t: "Cable note", g: "map", b: "A short label for this cable, such as \"Cat6, wall jack 3\". It shows on the map and in exports, and never goes into scripts." },

  // switches
  switches: { t: "Switches", g: "switches", b: "Managed switches can put each port on its own network. Unmanaged switches can't: everything on them shares whatever the port feeding them carries." },
  swType: { t: "Switch type", g: "switches", b: "Managed (its own web page): you get a VLAN table to type in. Managed (runs OpenWrt): you get a setup script. Unmanaged: nothing to set up, but it shows on the map and in the checks." },
  swHost: { t: "Management address", g: "switches", b: "The last number of the switch's own address on the management VLAN, so you can reach its settings page." },
  swUplink: { t: "Uplink port", g: "switches", b: "The switch port that cables back towards the router. It must be a trunk, with the same untagged VLAN as the port it plugs into." },
  swPorts: { t: "Switch ports", g: "switches", b: "Access: one network, untagged, for ordinary devices. Trunk: every network, for APs and other switches. Unused: off." },
  swCount: { t: "Number of ports", g: "switches", b: "Sets how many ports the table shows, named 1, 2, 3 and so on, as most switch web pages number them." },

  // general
  hostname: { t: "Router hostname", g: "general", b: "The router's name on the network, for example core-router. It also becomes core-router.your-domain." },
  prefix: { t: "Address prefix", g: "addresses", b: "The first two numbers of every address. Addresses are prefix.VLAN.host, so 10.10 and VLAN 20 give 10.10.20.x. Avoid 192.168 and 10.0, which clash with hotels and VPNs." },
  domain: { t: "Local domain", g: "general", b: "Devices get names like nas.home.arpa. home.arpa is reserved for home networks, so it never clashes with a real website." },
  country: { t: "Wi-Fi country", g: "general", b: "Two-letter country code. It sets which Wi-Fi channels and power levels are legal." },
  zonename: { t: "Time zone name", g: "general", b: "For example America/New_York. Shown in the router's settings." },
  tz: { t: "Time zone rule", g: "general", b: "The rule OpenWrt actually uses, for example EST5EDT,M3.2.0,M11.1.0. Copy it from the router's System page or the OpenWrt time zone list." },
  piholes: { t: "Pi-hole addresses", g: "dns", b: "Your Pi-hole (or other DNS filter) addresses, separated by commas. VLANs set to Pi-holes hand these out as their DNS servers." },
  wanDns: { t: "Router's upstream DNS", g: "dns", b: "Where the router itself looks names up. Quad9 is the default." },
  adminFrom: { t: "Router admin also allowed from", g: "general", b: "Single addresses on VLANs without admin access that may still open the router's settings, for example a server you reach it through remotely." },
  mgmtVlan: { t: "AP management VLAN", g: "aps", b: "The VLAN APs and managed switches use for their own addresses. Keep it away from guests and IoT." },
  mobilityDomain: { t: "802.11r mobility domain", g: "roaming", b: "A shared ID that lets phones hop between your APs without a full reconnect. Any 4 hex digits; just keep it the same on every AP." },
  meshKey: { t: "Mesh password", g: "mesh", b: "Encrypts the wireless link between the router and meshed APs. Only used when an AP's uplink is Mesh." },
  benchMode: { t: "Bench mode", g: "cutover", b: "While you set up next to the old network, devices use the router for DNS. Turn it off on cutover day, after the Pi-holes are on their new addresses." },
  disableIPv6: { t: "IPv6 off", g: "general", b: "Keeps the network IPv4-only, which is simpler to firewall and to filter with a Pi-hole." },
  ntpServer: { t: "Router serves time", g: "general", b: "Devices on every VLAN can set their clocks from the router." },
  piholeLookups: { t: "Pi-holes may ask the router", g: "dns", b: "Lets the Pi-holes ask the router for local device names, so their logs show names instead of addresses." },
  routerRadio: { t: "Router's own Wi-Fi", g: "channels", b: "Whether the router broadcasts too, and on which channels. Turn it off if APs cover the whole space. Mesh uplinks need it on." },
  width: { t: "Channel width", g: "channels", b: "Wider is faster but crowds neighbours. 20 MHz on 2.4 GHz and 80 MHz on 5 GHz suit most homes." },

  // vlans
  vlanId: { t: "VLAN ID", g: "vlans", b: "A number from 2 to 254. It's also the third number of the subnet, so VLAN 30 is prefix.30.x." },
  vlanName: { t: "Name (zone)", g: "vlans", b: "Short lowercase name used for the interface and firewall zone. Grey text is a suggestion, used if you leave the field empty. One VLAN must be called lan: it becomes your primary network." },
  vlanLabel: { t: "Description", g: "vlans", b: "A note for you. It appears in the script as a comment." },
  internet: { t: "Internet", g: "vlans", b: "Direct: out through your ISP. Through VPN: out through the router's WireGuard tunnel, with no internet if it drops. None: local only, for cameras and the like." },
  dns: { t: "DNS handed out", g: "dns", b: "Pi-holes hands out your Pi-hole addresses (or the router, while in bench mode). Router default leaves DNS to the router." },
  admin: { t: "Can open router admin", g: "vlans", b: "Devices on this VLAN may open the router's settings and SSH. Usually only your own network and management." },
  blockDns: { t: "Block outside DNS", g: "dns", b: "Stops devices that hard-code their own DNS (smart TVs, sticks) from going around your Pi-hole on ports 53 and 853." },
  dhcp: { t: "DHCP", g: "vlans", b: "The router hands out addresses on this VLAN from the pool below." },
  pool: { t: "DHCP pool", g: "addresses", b: "The host numbers handed out automatically. Keep fixed addresses (router, APs, switches, reservations) outside it." },
  lease: { t: "Lease time", g: "vlans", b: "How long a device keeps its address before asking again, for example 12h or 24h." },
  reach: { t: "Can reach", g: "vlans", b: "Networks this VLAN may open connections to. Replies always come back; the other side can't start connections unless it's ticked too." },
  ssid: { t: "SSID", g: "vlans", b: "The Wi-Fi name for this VLAN. Leave it blank for wired-only networks." },
  psk: { t: "Wi-Fi password", g: "vlans", b: "8 to 63 characters. New makes a strong random one. It's stored in the exported plan and the scripts, so keep those private." },
  sec: { t: "Security", g: "vlans", b: "WPA2/WPA3 transition suits most networks. Use WPA2 only for IoT devices that can't join WPA3." },
  bands: { t: "Bands", g: "channels", b: "Many IoT devices only speak 2.4 GHz. Phones and laptops do best on both." },
  wifiOn: { t: "Wi-Fi on", g: "vlans", b: "Off keeps the SSID configured but not broadcast, so it's ready for later." },
  isolate: { t: "Client isolation", g: "vlans", b: "Devices on this Wi-Fi can't see each other. It also blocks casting and many smart-plug apps, so it's off by default." },
  roaming: { t: "Fast roaming", g: "roaming", b: "802.11r/k/v help phones move between APs smoothly. Some old IoT devices dislike it; it's off on the IoT network by default." },

  // ports
  portName: { t: "Port name", g: "ports", b: "The router's port name in OpenWrt. It comes from the router model." },
  portMode: { t: "Port mode", g: "ports", b: "Access: one network, untagged, for a PC or server. Trunk: the chosen VLAN untagged plus all others tagged, for an AP or managed switch. Unused: off." },
  portVlan: { t: "VLAN (untagged)", g: "ports", b: "The network an ordinary device plugged into this port joins. For a trunk feeding APs, use the management VLAN." },
  pluggedIn: { t: "Plugged in", g: "map", b: "What the plan says is cabled to this port. Set it on the AP, switch or reservation, or add it from the map." },

  // leases
  leaseName: { t: "Device name", g: "leases", b: "Becomes its hostname, for example nas.home.arpa." },
  leaseMac: { t: "MAC address", g: "leases", b: "The hardware address of the port that will connect. Use the wired port's MAC for a wired device. Rows without one are skipped until you add it." },
  leaseVlan: { t: "VLAN", g: "leases", b: "Which network the device's fixed address is on. The port it plugs into must put it on that same VLAN." },
  leaseHost: { t: "Host number", g: "leases", b: "The last number of its address. Keep it outside the DHCP pool." },

  // vpn
  protonConf: { t: "WireGuard config", g: "vpn", b: "Paste the whole .conf file from your VPN provider. For Proton VPN choose Platform: Router and turn NetShield off. It holds a private key: treat the plan as a secret." },
  protonBypass: { t: "Devices that skip the VPN", g: "vpn", b: "Addresses on a VPN-routed VLAN that go out directly instead, for example a streaming stick whose app blocks VPNs." },

  // port forwards
  fwName: { t: "Name", g: "forwards", b: "Shows in the router's firewall page, so make it say what it's for." },
  fwProto: { t: "Protocol", g: "forwards", b: "The app's manual says which one it needs. TCP for websites and most services, UDP for many games and WireGuard, or both." },
  fwPort: { t: "Outside port", g: "forwards", b: "The port people on the internet connect to. One port, or a range like 21115-21119. Each one can go to only one device." },
  fwTo: { t: "To device", g: "forwards", b: "A device from DHCP reservations. The forward follows it if you rename it or change its address. Or choose Type an address." },
  fwToPort: { t: "Inside port", g: "forwards", b: "The port the device listens on, if it's different from the outside one. Leave it blank for the same port, and always for a range." },
  fwFrom: { t: "Only from", g: "forwards", b: "Limit it to one address or range on the internet, such as 203.0.113.7 or 203.0.113.0/24. Blank means anyone can connect." },

  // rules
  ruleOn: { t: "On", g: "rules", b: "Turned-off rules stay in the plan but aren't added to the router." },
  ruleName: { t: "Rule name", g: "rules", b: "Shows in the router's firewall page, so make it say what it's for." },
  ruleFrom: { t: "From and to", g: "rules", b: "The VLAN that starts the connection, and the VLAN it may reach." },
  ruleIp: { t: "Destination IP", g: "rules", b: "Limit the rule to one device. Leave it blank to allow the whole VLAN." },
  rulePort: { t: "Port", g: "rules", b: "One port or a range like 8000-8100. Leave it blank to allow every port." },
  ruleProto: { t: "Protocol", g: "rules", b: "TCP for most services, UDP for things like game servers and some streaming, or both." },

  // map
  mapAdd: { t: "Add to map", g: "map", b: "Adds a switch, AP, reserved device, visual-only device or note box. Switches, APs and devices also appear in their sections, cabled to the port you pick." },
  wheelZoom: { t: "Scroll wheel zooms map", g: "map", b: "Off: Ctrl+scroll zooms and plain scrolling moves the page. On: plain scrolling over the map zooms it. Remembered in this browser." },
  drawMode: { t: "What connecting draws", g: "map", b: "Network cable: a real connection, checked and used by the scripts. Planned line: a dashed note-to-self, such as a future cable run, ignored by scripts and checks." },
  connect: { t: "Connect", g: "map", b: "Select two boxes (Shift+click the second), then press Connect. Or drag the round handle on a selected box onto another box." },
  plannedLine: { t: "Planned line", g: "planned", b: "A dashed line for things that aren't real yet. It can join any two boxes, take bends and a label, and appears in exports on its own layer." },
  noteBox: { t: "Note box", g: "planned", b: "A text box for the map, such as \"Future switch\", with an optional icon. Join it to other boxes with planned lines. Tick the box to list it under Other devices too." },
  mapExport: { t: "Export the map", g: "export", b: "PNG is a picture. SVG and DXF keep exact coordinates, with boxes, lines and labels on separate layers, for CAD or any drawing program." },
  mapTidy: { t: "Tidy layout", g: "map", b: "Puts every box back in its automatic position. Boxes you dragged forget where you put them." },

  // other devices + report
  others: { t: "Other devices", g: "others", b: "PCs, phones, TVs and the like, drawn on the map for reference. They don't get a reserved address and never go into the scripts. Off by default." },
  otherType: { t: "Device type", g: "others", b: "Sets the icon on the map. Choose Other to type your own type name." },
  reserveOther: { t: "Reserve", g: "others", b: "Moves this device to DHCP reservations so it gets a fixed address. Add its MAC there." },
  report: { t: "Report a tested device", g: "report", b: "Builds a message for the project's GitHub page from hardware facts only (model, board, OpenWrt version, ports, what worked). You see it all before anything leaves the page." },

  // outputs
  addressPlan: { t: "Address plan", g: "outputs", b: "Every network, pool and fixed address in one table, plus a CSV for bookmarks and your password manager." },
  runbook: { t: "Runbook", g: "runbook", b: "The order to do things in, written for your plan: flashing, scripts, cutover day and checks." },
  scripts: { t: "Scripts", g: "outputs", b: "Plain OpenWrt commands you can read first. Run with --dry-run to see the changes without applying them. After the reboot, confirm with potato-safe confirm, or the old settings come back by themselves." },
  changed: { t: "What changed", g: "changed", b: "Compares this plan with an earlier one and lists which devices need their script run again. Nothing is stored: the earlier plan is forgotten when you close the tab." }
};

/* ---- bubble mechanics ---- */
let popEl = null, popBtn = null;
function ib(key, label){
  const i = INFO[key];
  if (!i) return "";
  return `<button type="button" class="ib" data-info="${key}" aria-label="About: ${(label || i.t).replace(/"/g, "&quot;")}" aria-expanded="false">i</button>`;
}
function closePop(focusBack){
  if (popEl){ popEl.remove(); popEl = null; }
  if (popBtn){ popBtn.setAttribute("aria-expanded", "false"); if (focusBack) popBtn.focus(); popBtn = null; }
}
function openPop(btn){
  const key = btn.dataset.info, i = INFO[key];
  if (!i) return;
  if (popBtn === btn){ closePop(); return; }
  closePop();
  const el = document.createElement("div");
  el.className = "pop"; el.id = "infopop"; el.setAttribute("role", "dialog"); el.setAttribute("aria-label", i.t);
  el.innerHTML = `<button type="button" class="x" aria-label="Close">×</button><h4>${i.t}</h4><p>${i.b}</p><a href="#guide-${i.g}" data-guide-link="1">Read more in the guide →</a>`;
  document.body.appendChild(el);
  const r = btn.getBoundingClientRect();
  const w = Math.min(340, window.innerWidth - 24);
  el.style.maxWidth = w + "px";
  let left = r.left + window.scrollX - 12;
  left = Math.max(12 + window.scrollX, Math.min(left, window.scrollX + window.innerWidth - el.offsetWidth - 12));
  let top = r.bottom + window.scrollY + 8;
  if (r.bottom + el.offsetHeight + 16 > window.innerHeight && r.top > el.offsetHeight + 16) top = r.top + window.scrollY - el.offsetHeight - 8;
  el.style.left = left + "px"; el.style.top = top + "px";
  btn.setAttribute("aria-expanded", "true"); btn.setAttribute("aria-controls", "infopop");
  popEl = el; popBtn = btn;
  el.querySelector("a").focus({ preventScroll: true });
}
document.addEventListener("click", e => {
  const b = e.target.closest(".ib");
  if (b){ e.preventDefault(); e.stopPropagation(); openPop(b); return; }
  if (popEl && e.target.closest(".pop .x")){ closePop(true); return; }
  if (popEl && e.target.closest("[data-guide-link]")){ closePop(); return; }
  if (popEl && !e.target.closest(".pop")) closePop();
}, true);
document.addEventListener("keydown", e => { if (e.key === "Escape" && popEl) closePop(true); });
window.addEventListener("resize", () => closePop());
