# Potato Tornado Home Network Planner

A free, open-source planner and config generator for OpenWrt networks, for homelabs and small businesses. Describe your router, access points, switches and networks; it checks the plan and writes the setup for you. No vendor controller, no account, no code to write.

**Privacy-focused:** it's one HTML file that works offline, with no accounts and no tracking. Your plan never leaves your computer.

![The network map: router, a managed switch with access points, and an unmanaged switch with servers](docs/images/map-light.png)

## What you get

- A setup script for the router, and one for each access point or OpenWrt switch (plain `uci` commands, with a `--dry-run` mode)
- A VLAN table for each managed switch that's set up in its own web page
- A runbook with the steps in order, written for your plan
- An address plan and a CSV of every address
- A network map you can drag, add to, and export as PNG, SVG or DXF for CAD

## Screenshots

| | |
|---|---|
| ![Planner in light mode](docs/images/planner-light.png) | ![Network map in dark mode](docs/images/map-dark.png) |
| Pick hardware from tested presets, read it from the device, or type it in. | Every link shows its port and the networks it carries. Export as PNG, SVG or DXF. |
| ![Info bubble explaining switch types](docs/images/info-bubble.png) | ![Built-in guide in dark mode](docs/images/guide-dark.png) |
| Every item has an info button with a short explanation and a link to the guide. | The built-in Guide covers setup, cutover day and troubleshooting. |
| ![VLAN table for a managed switch](docs/images/outputs.png) | |
| Scripts, a runbook and switch VLAN tables, written for your plan. | |

## Use it

1. Download `dist/potato-tornado.html` and open it in a browser. Nothing to install.
2. Follow **Start here** on the page. Every item has an **i** button that explains it and links to the built-in **Guide**.
3. When the checks show no errors, download the scripts and the runbook and follow the runbook.

The exported plan file and the scripts contain your Wi-Fi passwords and any VPN key. Keep them in a password manager or an encrypted folder, and don't paste them into issues or chats.

## Tested hardware

| Device | Role | Status |
|---|---|---|
| GL.iNet Flint 2 (GL-MT6000) | Router | Tested on hardware |
| Zyxel NWA50AX Pro | Access point (wired and mesh) | Tested on hardware |

Other OpenWrt 25.12 devices work through **Read from device** or **Custom**, and show as *Not yet tested*. Ran it on another model? Open an issue with the model, the OpenWrt version and the output of `ubus call system board; cat /etc/board.json`. Never attach a script or plan file.

## Build from source

The page is built from `src/`. With Node.js 18 or newer, no dependencies:

```
node tools/build.js          # writes dist/potato-tornado.html
node test/gen.js dist/potato-tornado.html switches   # generator test: defaults, full, mesh or switches
```

| File | What it is |
|---|---|
| `src/gen.js` | The generator: presets, checks and script writers. No page access, so it runs in Node too. |
| `src/ui.js` | The planner page |
| `src/map.js` | The network map and its exports |
| `src/info.js` | The text for every info bubble |
| `src/guide.html` | The built-in Guide |
| `src/style.css`, `src/shell.html` | Look and page frame |

To add a preset, copy a row in `PRESETS` at the top of `src/gen.js` and fill it in from the device's `/etc/board.json`. Mark it `tested: true` only after a real run.

## License

GPL-3.0-or-later. Modified versions must stay under the same license.

Not affiliated with OpenWrt, GL.iNet, Zyxel or any VPN provider. Provided as-is, with no warranty: read each dry run before applying.

created by ParallaxPotato
