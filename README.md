# Potato Tornado Home Network Planner

A free, open-source planner and config generator for OpenWrt networks, for homelabs and small businesses. Describe your router, access points, switches and networks; it checks the plan and writes the setup for you. No vendor controller, no account, no code to write.

**Privacy-focused:** it's one HTML file that works offline, with no accounts and no tracking. Your plan never leaves your computer.

![The network map: router, a managed switch with access points, and an unmanaged switch with servers](docs/images/map-light.png)

## What you get

- A setup script for the router, and one for each access point or OpenWrt switch (plain `uci` commands, with a `--dry-run` mode)
- Safe apply: after a script runs, you confirm the new settings with one command. If you don't, or you're locked out, the device puts the old settings back by itself
- A revert timer you choose in the planner, and backup steps for every device in the runbook
- A short starting plan: one network and one access point, then add the standard networks (IoT, guest, servers, cameras, network gear) one click at a time
- A widescreen layout that keeps the map in view while you fill in the forms
- Port forwards, with warnings for the risky ones
- A "What changed" view: compare with an earlier plan and see which devices to run again
- A VLAN table for each managed switch that's set up in its own web page
- A runbook with the steps in order, written for your plan
- An address plan and a CSV of every address
- A network map you can draw on: connect devices by dragging, bend cables, sketch planned lines and note boxes, pan and zoom, and export as PNG, SVG or DXF for CAD
- Wi-Fi devices (via a specific AP, or roaming), plus optional visual-only devices like PCs, phones and TVs
- Undo and redo for every change, map included

## Screenshots

| | |
|---|---|
| ![Planner in light mode](docs/images/planner-light.png) | ![Network map in dark mode](docs/images/map-dark.png) |
| Pick hardware from tested presets, read it from the device, or type it in. | Every link shows its port and the networks it carries. Export as PNG, SVG or DXF. |
| ![Info bubble explaining switch types](docs/images/info-bubble.png) | ![Built-in guide in dark mode](docs/images/guide-dark.png) |
| Every item has an info button with a short explanation and a link to the guide. | The built-in Guide covers setup, cutover day and troubleshooting. |
| ![VLAN table for a managed switch](docs/images/outputs.png) | ![What changed since the last plan, and which devices to run again](docs/images/what-changed.png) |
| Scripts, a runbook and switch VLAN tables, written for your plan. | What changed compares with an earlier plan and lists which devices to run again. |
| ![Port forwards](docs/images/port-forwards.png) | ![Widescreen: forms on the left, map on the right](docs/images/widescreen.png) |
| Port forwards follow the device, and risky ones get a warning. | Widescreen keeps the map in view while you fill in the forms. |

## Use it

1. Download `dist/potato-tornado.html` and open it in a browser. Nothing to install.
2. Follow **Start here** on the page. Every item has an **i** button that explains it and links to the built-in **Guide**.
3. When the checks show no errors, download the scripts and the runbook and follow the runbook.
4. After a device reboots, check it and keep the new settings: `ssh root@ADDRESS potato-safe confirm`. Without that, the old settings come back (10 minutes on the router and 20 on APs, unless you pick another time).

The exported plan file and the scripts contain your Wi-Fi passwords and any VPN key. Keep them in a password manager or an encrypted folder, and don't paste them into issues or chats.

## Tested hardware

| Device | Role | Status |
|---|---|---|
| GL.iNet Flint 2 (GL-MT6000) | Router | Tested on hardware |
| Zyxel NWA50AX Pro | Access point (wired and mesh) | Tested on hardware |

Other OpenWrt 25.12 devices work through **Read from device** or **Custom**, and show as *Not yet tested*. Ran it on another model? In the planner, press **Report a tested device**: it writes a report with hardware facts only (no Wi-Fi names, passwords, keys or addresses) and opens a [tested-device issue](../../issues/new?template=tested-device.yml) for you. Problems go in a [bug report](../../issues/new?template=bug-report.yml). Never attach a script or plan file.

## Build from source

The page is built from `src/`. With Node.js 18 or newer, no dependencies:

```
node tools/build.js          # writes dist/potato-tornado.html
node test/gen.js dist/potato-tornado.html switches   # generator test: defaults, full, mesh or switches
node test/checks.js          # port forwards, safe apply, runbook and plan comparison
python3 test/browser.py      # browser tests (needs: pip install playwright; playwright install chromium)
```

| File | What it is |
|---|---|
| `src/gen.js` | The generator: presets, checks and script writers. No page access, so it runs in Node too. |
| `src/ui.js` | The planner page |
| `src/map.js` | The network map: layout, drawing, connecting, pan/zoom, exports |
| `src/history.js` | Undo and redo |
| `src/report.js` | The tested-device report |
| `src/icons.js` | Map icons |
| `src/info.js` | The text for every info bubble |
| `src/guide.html` | The built-in Guide |
| `src/style.css`, `src/shell.html` | Look and page frame |

To add a preset, copy a row in `PRESETS` at the top of `src/gen.js` and fill it in from the device's `/etc/board.json`. Add `flash` steps if installing OpenWrt on it needs more than the steps on its OpenWrt page. Mark it `tested: true` only after a real run.

## License

GPL-3.0-or-later. Modified versions must stay under the same license.

Not affiliated with OpenWrt, GL.iNet, Zyxel or any VPN provider. Provided as-is, with no warranty: read each dry run before applying.

created by ParallaxPotato
