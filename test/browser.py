"""Browser tests for the planner page. Needs Python 3 and Playwright (pip install playwright; playwright install chromium).
Usage: python3 test/browser.py [path/to/potato-tornado.html]   Set CHROME=/path/to/chrome to use an installed browser.
Prints one line per check and exits non-zero if any fail. Screenshots go to test/out/."""
import asyncio, json, os, sys, pathlib
from playwright.async_api import async_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
PAGE = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else ROOT / "dist" / "potato-tornado.html").resolve()
OUT = ROOT / "test" / "out"; OUT.mkdir(parents=True, exist_ok=True)
fails = []
def check(name, ok, extra=""):
    print(("PASS " if ok else "FAIL ") + name + (f"  [{extra}]" if extra and not ok else ""))
    if not ok: fails.append(name)

async def node_center(pg, nid):
    bb = await pg.locator(f'#mapView [data-node="{nid}"] rect.box').bounding_box()
    return bb["x"] + bb["width"] / 2, bb["y"] + bb["height"] / 2

async def drag_handle(pg, frm, to):
    await pg.locator(f'#mapView [data-node="{frm}"]').click()
    h = await pg.locator(f'#mapView [data-handle="{frm}"] circle').nth(1).bounding_box()
    tx, ty = await node_center(pg, to)
    await pg.mouse.move(h["x"] + h["width"] / 2, h["y"] + h["height"] / 2); await pg.mouse.down()
    await pg.mouse.move(tx, ty, steps=8); await pg.mouse.up(); await pg.wait_for_timeout(150)

async def main():
    async with async_playwright() as p:
        kw = {"args": ["--no-sandbox"]}
        if os.environ.get("CHROME"): kw["executable_path"] = os.environ["CHROME"]
        b = await p.chromium.launch(**kw)
        ctx = await b.new_context(viewport={"width": 1500, "height": 950}, accept_downloads=True)
        pg = await ctx.new_page()
        errs = []
        pg.on("pageerror", lambda e: errs.append(str(e)))
        pg.on("console", lambda m: errs.append(m.text) if m.type == "error" else None)
        pg.on("dialog", lambda d: asyncio.ensure_future(d.accept()))
        await pg.goto(PAGE.as_uri()); await pg.wait_for_timeout(400)
        J = lambda js: pg.evaluate(js)

        check("loads ready", await pg.inner_text("#statusPill") == "Ready")
        check("version shown", "v" + await J("PT_VERSION") in await pg.inner_text("header"))
        check("every info bubble has text", await J("[...document.querySelectorAll('[data-info]')].every(b => INFO[b.dataset.info])"))
        check("every guide link resolves", await J("""[...document.querySelectorAll('a[href^="#guide-"]')].every(a => document.getElementById(a.getAttribute('href').slice(1)))"""))

        # a new plan is short
        T = lambda q: pg.inner_text(q)
        check("new plan: one VLAN, one AP", await J("document.querySelectorAll('#secVlans .item').length") == 1 and await J("spec.aps.length") == 1)
        check("only the port in use shows, the rest sit behind a bar", await J("document.querySelectorAll('#secPorts tbody tr').length") == 1 and "4 more ports" in await T("#secPorts .more"))
        await pg.click("#secPorts .more")
        check("the bar shows all ports", await J("document.querySelectorAll('#secPorts tbody tr').length") == 5)
        await pg.click("#secPorts .more")
        await J("expanded.add('ports'); renderAll()"); await pg.select_option('[data-k="ports.3.mode"]', "trunk"); await pg.click("#secPorts .more"); await pg.wait_for_timeout(50)
        await pg.select_option('[data-k="ports.3.mode"]', "access"); await pg.wait_for_timeout(50)
        check("a port you changed stays visible", "lan4" in await T("#secPorts tbody"))
        # suggestions
        check("two suggested reservations, not in the plan", await J("document.querySelectorAll('#secLeases tr.ghost').length") == 2 and await J("spec.leases.length") == 0)
        await pg.fill('[data-sug="nas"][data-f="mac"]', "aa:bb:cc:00:00:01"); await pg.keyboard.press("Tab"); await pg.wait_for_timeout(50)
        check("typing a MAC adds the suggestion", await J("JSON.stringify(spec.leases.map(l => [l.name, l.mac, l.vlan, l.host]))") == '[["nas","aa:bb:cc:00:00:01",20,20]]')
        check("one suggestion left", await J("document.querySelectorAll('#secLeases tr.ghost').length") == 1)
        await pg.click('[data-act="addLease"]'); await pg.wait_for_timeout(50)
        check("a reservation you just added stays visible without a MAC", await J("document.querySelectorAll('#secLeases tbody tr:not(.ghost)').length") == 2)
        # VLANs with grey names
        await pg.click('[data-act="addVlan"]'); await pg.wait_for_timeout(50)
        nm = '[data-k="vlans.1.name"]'
        check("new VLAN: grey name, usual settings", await pg.input_value(nm) == "" and await pg.get_attribute(nm, "placeholder") == "iot" and await J("spec.vlans[1].name === 'iot' && spec.vlans[1].blockDns && spec.vlans[1].ssid === 'Home-IoT'") and await T("#statusPill") == "Ready")
        await pg.fill(nm, "things"); await pg.keyboard.press("Tab"); await pg.wait_for_timeout(50)
        check("typing a name replaces it everywhere", await J("spec.vlans[1].name === 'things' && spec.vlans[0].reach.join() === 'things'"))
        await pg.fill(nm, ""); await pg.keyboard.press("Tab"); await pg.wait_for_timeout(50)
        check("emptying it brings the suggestion back", await J("spec.vlans[1].name === 'iot' && spec.vlans[0].reach.join() === 'iot'") and await T("#statusPill") == "Ready")
        # VPN
        check("VPN boxes hidden at first", await pg.locator('[data-k="proton.conf"]').count() == 0)
        await pg.select_option('[data-k="vlans.1.internet"]', "proton"); await pg.wait_for_timeout(50)
        check("choosing Through VPN turns the VPN on", await pg.is_checked('[data-k="proton.on"]') and await pg.locator('[data-k="proton.conf"]').count() == 1)
        await pg.fill('[data-k="proton.conf"]', "[Interface]\nPrivateKey = tOpSeCrEt123\nAddress = 10.2.0.2/32\n[Peer]\nPublicKey = b\nEndpoint = 203.0.113.4:51820"); await pg.keyboard.press("Tab")
        check("ready with a config", await T("#statusPill") == "Ready")
        check("saved plan has the key while the VPN is on", "tOpSeCrEt123" in await J("planFile()"))
        await pg.uncheck('[data-k="proton.on"]'); await pg.wait_for_timeout(50)
        check("unticking it while a network needs it is an error", "VPN for the router is off" in await T("#msgs"))
        check("saved plan leaves the key out", "tOpSeCrEt123" not in await J("planFile()"))
        await pg.select_option('[data-k="vlans.1.internet"]', "wan"); await pg.wait_for_timeout(50)
        check("no key in the scripts either", await J("!lastOut.files.some(f => f.text.includes('tOpSeCrEt123')) && lastOut.files.length > 0"))
        await pg.check('[data-k="proton.on"]'); await pg.wait_for_timeout(50)
        check("ticking it again brings the config back", "tOpSeCrEt123" in await pg.input_value('[data-k="proton.conf"]'))
        # revert timer
        await pg.select_option('[data-k="revert"]', "none"); await pg.wait_for_timeout(50)
        check("no timer shows a warning", "revert timer is off" in (await T("#msgs")).lower())
        await pg.select_option('[data-k="revert"]', "30"); await pg.wait_for_timeout(50)
        check("30 minutes reaches the script", await J("lastOut.files[0].text.includes('|| TIMER=30')"))
        # widescreen
        box = lambda q: pg.evaluate("q => { const r = document.querySelector(q).getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; }", q)
        await pg.click('[data-layout-set="wide"]'); await pg.wait_for_timeout(100)
        check("too narrow: stays standard and says why", await J("!isWide()") and "1,600" in await T("#toast"))
        await pg.set_viewport_size({"width": 2560, "height": 1300}); await pg.evaluate("window.scrollTo(0, 0)"); await pg.wait_for_timeout(300)
        m, v, e, h = await box("#secMap"), await box("#mapView"), await box("#sidePanel"), await box("#secHardware")
        check("widescreen: forms left, map right, same width", h[0] < m[0] and h[0] + h[2] <= m[0] and abs(h[2] - m[2]) < 4, str([h, m]))
        check("map is about two thirds of the height or more, edit block right below it", v[3] / 1300 > .62 and abs(e[1] - v[1] - v[3]) < 3 and m[1] + m[3] <= 1300, str([v, e]))
        await pg.evaluate("window.scrollTo(0, 2500)"); await pg.wait_for_timeout(100)
        check("the map stays in view while scrolling", abs((await box("#secMap"))[1] - m[1]) < 3)
        await pg.locator('#mapView [data-node="ap:ap-1"]').click(); y = await J("scrollY")
        check("clicking a box edits it below the map without moving the page", "ap-1" in await T("#sidePanel") and y == 2500, str(y))
        for w, hh in ((2560, 1300), (1920, 950)):
            await pg.set_viewport_size({"width": w, "height": hh}); await pg.wait_for_timeout(150)
            await J("addState.open = true; selection.clear(); renderAll()")
            a, e = await box('#sidePanel [data-act="mapAdd"]'), await box("#sidePanel")
            check(f"Add to map button is visible at {w}", a[1] + a[3] <= e[1] + e[3] and e[1] + e[3] <= hh, str([a, e]))
            await J("addState.open = false; renderAll()")
        await pg.set_viewport_size({"width": 2560, "height": 1300})
        await pg.reload(); await pg.wait_for_timeout(300)
        check("layout is remembered", await J("isWide()"))
        check("no sideways scrolling in widescreen", await J("document.documentElement.scrollWidth") <= 2560)
        for w in (3440, 1920):
            await pg.set_viewport_size({"width": w, "height": 1000 if w == 1920 else 1300}); await pg.wait_for_timeout(200)
            check(f"widescreen fits {w}", await J("isWide()") and await J("document.documentElement.scrollWidth") <= w and (await box("#secMap"))[2] > 850)
            await pg.screenshot(path=str(OUT / f"wide-{w}.png"))
        await pg.set_viewport_size({"width": 1500, "height": 950}); await pg.click('[data-layout-set="standard"]'); await pg.wait_for_timeout(200)

        # the rest uses a plan with every standard network
        await J((ROOT / "test" / "fullplan.js").read_text().split("if (typeof module")[0] + """
          spec = normalize(fullPlan({ defaultSpec, nextVlanPreset, addVlan })); window.FULL = JSON.stringify(spec); expanded.clear(); touched.clear(); expanded.add('leases').add('ports'); view.init = false; histReset(); renderAll()""")
        check("full plan is ready", await T("#statusPill") == "Ready")
        await pg.locator("#secMap").scroll_into_view_if_needed()

        # select and edit
        await pg.locator('#mapView [data-node="ap:ap-1"]').click()
        check("click selects a box and opens its editor", "ap-1" in await pg.inner_text("#sidePanel") and await J("selection.has('ap:ap-1')"))
        # connect by dragging the handle
        await drag_handle(pg, "dev:pihole", "router")
        link = await J("JSON.stringify(spec.leases.find(l => l.name === 'pihole').link)")
        check("drag handle connects pihole to the router", '"to":"router"' in link and '"port":"lan4"' in link, link)
        check("free port set to the device's network", await J("spec.ports.find(p => p.name === 'lan4').vlan") == 10)
        check("new cable is selected for editing", await J("selection.has('e:dev:pihole')") and "Connection" in await pg.inner_text("#sidePanel"))
        # undo / redo
        await pg.click("#btnUndo"); await pg.wait_for_timeout(100)
        check("undo reverses the connection", await J("spec.leases.find(l => l.name === 'pihole').link.to") == "")
        check("undo shows what it undid", "Undid: connected pihole" in await pg.inner_text("#toast"))
        await pg.keyboard.press("Control+Shift+Z"); await pg.wait_for_timeout(100)
        check("Ctrl+Shift+Z redoes it", await J("spec.leases.find(l => l.name === 'pihole').link.to") == "router")

        # add a managed switch from the panel, then connect printer with the Connect button
        await pg.click('[data-act="mapToggle"]')
        await pg.click('[data-act="mapType"][data-type="managed"]')
        await pg.select_option('[data-add="port"]', "lan5")
        await pg.click('[data-act="mapAdd"]'); await pg.wait_for_timeout(100)
        check("add panel creates sw-1 on lan5 as a trunk", await J("spec.switches[0] && spec.switches[0].link.port === 'lan5' && spec.ports.find(p => p.name === 'lan5').mode === 'trunk'"))
        await pg.locator('#mapView [data-node="dev:printer"]').click()
        await pg.locator('#mapView [data-node="sw:sw-1"]').click(modifiers=["Shift"])
        await pg.click("#btnConnect"); await pg.wait_for_timeout(100)
        check("Connect button: printer into sw-1", await J("spec.leases.find(l => l.name === 'printer').link.to") == "sw-1")
        check("printer's switch port set to its VLAN", await J("(() => { const l = spec.leases.find(l => l.name === 'printer'); return spec.switches[0].ports.find(p => p.name === l.link.port).vlan; })()") == 20)

        # loop guard
        await J("doConnect('sw:sw-1', 'router', 'network')")
        await J("spec.switches.push(newSwitch('unmanaged', {to: 'sw-1', port: '2'})); renderAll()")
        before = await J("JSON.stringify(spec.switches.map(s => s.link))")
        await J("doConnect('sw:switch-1', 'sw:sw-1', 'network')")
        check("a loop between switches is refused", await J("JSON.stringify(spec.switches.map(s => s.link))") == before and "loop" in await pg.inner_text("#toast"))

        # Wi-Fi via AP from the reservations table
        i = await J("spec.leases.findIndex(l => l.name === 'printer')")
        await pg.select_option(f'[data-k="leases.{i}.link.to"]', "~ap:ap-1"); await pg.wait_for_timeout(100)
        check("Wi-Fi via AP draws a wireless line under the AP", await J("lastModel.edges.some(e => e.id === 'e:dev:printer' && e.from.id === 'ap:ap-1' && e.style === 'wifi')"))

        # other devices + cloud
        await pg.click('[data-act="mapToggle"]')
        check("+ Add shows the add form even with something selected", await pg.locator('[data-act="mapType"]').count() == 6)
        await pg.click('[data-act="mapType"][data-type="other"]')
        await pg.select_option('[data-add="otherType"]', "phone")
        await pg.select_option('[data-add="to"]', "~roam")
        await pg.fill('[data-add="name"]', "phone-1")
        await pg.click('[data-act="mapAdd"]'); await pg.wait_for_timeout(100)
        check("adding an other device turns the list on", await J("spec.others.on && spec.others.items[0].name === 'phone-1'"))
        check("roaming device hangs off the Wi-Fi cloud", await J("!!lastModel.byId.wifi && lastModel.byId['oth:phone-1'].parent === 'wifi' && lastModel.cloudLinks.length >= 1"))
        await J("spec.others.items[0].type = 'other'; spec.others.items[0].custom = 'Smart fridge'; renderAll()")
        check("Other lets you name the type", await J("lastModel.byId['oth:phone-1'].sub") == "Smart fridge")
        await pg.click('[data-act="reserveOther"][data-i="0"]'); await pg.wait_for_timeout(100)
        check("Reserve moves it to DHCP reservations", await J("spec.leases.some(l => l.name === 'phone-1') && !spec.others.items.length"))

        # note box + planned line
        await pg.click('[data-act="mapToggle"]')
        await pg.click('[data-act="mapType"][data-type="note"]')
        await pg.fill('[data-add="noteText"]', "Future switch")
        await pg.click('[data-act="mapAdd"]'); await pg.wait_for_timeout(100)
        nid = await J("'note:' + spec.map.notes[0].id")
        check("note box added with an icon", await J("spec.map.notes[0].text === 'Future switch' && spec.map.notes[0].icon === 'switch'"))
        await pg.click('[data-act="mapDraw"][data-mode="planned"]')
        await drag_handle(pg, nid, "router")
        check("connecting to a note box makes a planned line", await J("spec.map.planned.length === 1 && lastModel.planned.length === 1"))
        await pg.click('[data-act="mapDraw"][data-mode="network"]')

        # bend a cable
        await pg.locator('#mapView .ehit[data-sel="e:dev:server"]').click(force=True)
        mh = await pg.locator('#mapView .mhandle').first.bounding_box()
        await pg.mouse.move(mh["x"] + 6, mh["y"] + 6); await pg.mouse.down(); await pg.mouse.move(mh["x"] + 60, mh["y"] + 40, steps=5); await pg.mouse.up()
        check("dragging a square adds a bend", await J("(spec.map.bends['dev:server'] || []).length >= 1"))
        v = await pg.locator('#mapView .vhandle').first.bounding_box()
        nb = await J("spec.map.bends['dev:server'].length")
        await pg.mouse.dblclick(v["x"] + 7, v["y"] + 7); await pg.wait_for_timeout(100)
        check("double-click removes a bend", await J(f"(spec.map.bends['dev:server'] || []).length") == nb - 1)

        # pan and zoom
        await J("document.getElementById('mapView').scrollIntoView({block: 'center'})")
        bx = await pg.locator("#mapView").bounding_box()
        s0 = await J("view.s"); t0 = await J("view.tx")
        await pg.mouse.move(bx["x"] + 20, bx["y"] + bx["height"] - 20)
        await pg.mouse.wheel(0, -300); await pg.wait_for_timeout(100)
        check("plain scrolling doesn't zoom by default", await J("view.s") == s0)
        await pg.keyboard.down("Control"); await pg.mouse.wheel(0, -300); await pg.keyboard.up("Control"); await pg.wait_for_timeout(100)
        check("Ctrl+scroll zooms", await J("view.s") > s0)
        await pg.check("#wheelZoom"); s1 = await J("view.s")
        await J("document.getElementById('mapView').scrollIntoView({block: 'center'})")
        bx = await pg.locator("#mapView").bounding_box()
        await pg.mouse.move(bx["x"] + 20, bx["y"] + bx["height"] / 2)
        await pg.mouse.wheel(0, 300); await pg.wait_for_timeout(100)
        check("toggle makes plain scrolling zoom", await J("view.s") < s1)
        await pg.uncheck("#wheelZoom")
        await pg.mouse.move(bx["x"] + 15, bx["y"] + bx["height"] - 15); await pg.mouse.down(); await pg.mouse.move(bx["x"] + 115, bx["y"] + bx["height"] - 55, steps=4); await pg.mouse.up()
        check("dragging empty space pans", await J("view.tx") != t0)
        n_undo = await J("HIST.undo.length")
        await pg.click('[data-act="mapFit"]')
        check("zoom and pan aren't undo steps", await J("HIST.undo.length") == n_undo)

        # move a box, delete with the keyboard
        cx, cy = await node_center(pg, "dev:nas")
        await pg.mouse.move(cx, cy); await pg.mouse.down(); await pg.mouse.move(cx + 80, cy + 64, steps=5); await pg.mouse.up()
        check("dragging a box saves its position", await J("!!spec.map.pos['dev:nas']") and "moved nas" in await J("HIST.undo[HIST.undo.length-1].label"))
        await pg.locator(f'#mapView [data-node="{nid}"]').click(); await pg.keyboard.press("Delete"); await pg.wait_for_timeout(100)
        check("Delete removes a note box and its planned lines", await J("!spec.map.notes.length && !spec.map.planned.length"))

        # report
        await pg.click('[data-act="openReport"]'); await pg.wait_for_timeout(150)
        check("already-tested devices start unticked", not await pg.is_checked('[data-rdev="router"]'))
        await pg.check('[data-rdev="router"]'); await pg.wait_for_timeout(100)
        await pg.fill('[data-rver="router"]', "25.12.6"); await pg.locator("#reportDlg h4").click(); await pg.wait_for_timeout(100)
        txt = await pg.inner_text("#reportDlg pre")
        check("OpenWrt version goes into the report", "OpenWrt: 25.12.6" in txt)
        ssids = await J("spec.vlans.map(v => v.ssid).filter(Boolean)")
        leaked = [s for s in ssids + [await J("spec.meshId"), await J("spec.mobilityDomain"), "10.10.", "aa:bb", await J("spec.domain")] if s and s in txt]
        check("report has hardware facts", "glinet,gl-mt6000" in txt and "Planner version" in txt)
        check("report leaks no SSIDs, mesh ID, domain, addresses or MACs", not leaked, str(leaked))
        await pg.fill("[data-rnotes]", f"Couldn't join {ssids[0]} at first"); await pg.locator("#reportDlg h4").click(); await pg.wait_for_timeout(100)
        check("a Wi-Fi name in the notes blocks Copy", await pg.locator('#reportDlg [data-ract="copy"]').is_disabled())
        await pg.fill("[data-rnotes]", "Mesh took two tries"); await pg.locator("#reportDlg h4").click(); await pg.wait_for_timeout(100)
        check("clean notes unblock it", not await pg.locator('#reportDlg [data-ract="copy"]').is_disabled())
        href = await pg.locator('#reportDlg a.btn').get_attribute("href")
        check("Open issue link uses the issue form", href.startswith(await J("REPO_URL")) and "template=tested-device.yml" in href)
        await pg.click('#reportDlg [data-ract="close"]')

        # exports
        svg = await J("exportSvg()"); dxf = await J("exportDxf()")
        (OUT / "map.svg").write_text(svg); (OUT / "map.dxf").write_text(dxf)
        check("SVG export has no unresolved colours or handles", "var(--" not in svg and "chandle" not in svg and "ehit" not in svg)
        check("DXF has the new layers", all(l in dxf for l in ["PT_WIRELESS", "PT_PLANNED", "PT_NOTES"]))
        async with pg.expect_download() as dl:
            await pg.click('[data-act="mapPng"]')
        await (await dl.value).save_as(OUT / "map.png")
        check("PNG export downloads", (OUT / "map.png").stat().st_size > 5000)

        # import an older plan, then undo the import
        old = json.dumps(await J("(() => { const s = JSON.parse(FULL); delete s.others; delete s.revert; delete s.proton.on; s.vlans.forEach(v => delete v.sug); s.map = { pos: {} }; s.version = 2; return s; })()"))
        cur = await J("spec.leases.length")
        await pg.set_input_files("#fileImport", files=[{"name": "old.json", "mimeType": "application/json", "buffer": old.encode()}]); await pg.wait_for_timeout(200)
        check("older plan imports", await J("spec.version") == 4 and await pg.inner_text("#statusPill") == "Ready")
        await pg.click("#btnUndo"); await pg.wait_for_timeout(100)
        check("import can be undone", await J("spec.leases.length") == cur)

        # what changed: the import above became the starting point
        await pg.click("#btnRedo"); await pg.wait_for_timeout(100)
        await pg.click('[data-tab="changed"]'); await pg.wait_for_timeout(100)
        check("import starts a comparison", "old.json" in await pg.inner_text("#tabBody") and "Nothing changed" in await pg.inner_text("#tabBody"))

        # port forwards
        check("no forwards to begin with", "No port forwards" in await pg.inner_text("#secForwards"))
        await pg.click('[data-act="addForward"]'); await pg.wait_for_timeout(100)
        check("a new forward needs a port", "outside port must be" in await pg.inner_text("#msgs"))
        check("comparison waits for errors to be fixed", "Fix the errors" in await pg.inner_text("#tabBody"))
        await pg.fill('[data-k="forwards.0.name"]', "Web server"); await pg.fill('[data-k="forwards.0.port"]', "8443"); await pg.keyboard.press("Tab"); await pg.wait_for_timeout(100)
        check("a complete forward is ready", await pg.inner_text("#statusPill") == "Ready")
        body = await pg.inner_text("#tabBody")
        check("What changed lists the forward and the router only", "Port forward Web server" in body and "router-setup.sh" in body and "ap-1-setup.sh" not in body, body[:300])
        li = await J("spec.leases.findIndex(l => l.name === spec.forwards[0].to)")
        await pg.fill(f'[data-k="leases.{li}.name"]', "web-box"); await pg.keyboard.press("Tab"); await pg.wait_for_timeout(100)
        check("forward follows a renamed device", await J("spec.forwards[0].to") == "web-box" and await pg.inner_text("#statusPill") == "Ready")
        await pg.click("#btnUndo"); await pg.wait_for_timeout(100)
        check("one undo takes back the rename in both places", await J("spec.forwards[0].to === spec.leases[%d].name && spec.forwards[0].to !== 'web-box'" % li))
        await pg.click(f'[data-act="delLease"][data-i="{li}"]'); await pg.wait_for_timeout(100)
        check("removing the device turns its forward off", await J("!spec.forwards[0].on && spec.forwards[0].to === ''") and "Turned off port forward" in await pg.inner_text("#toast"))
        await pg.click("#btnUndo"); await pg.wait_for_timeout(100)
        check("undo brings device and forward back", await J("spec.forwards[0].on && !!spec.forwards[0].to"))
        await pg.locator("#secForwards").screenshot(path=str(OUT / "forwards.png"))

        # compare with a file that isn't loaded, and from here on
        await pg.set_input_files("#fileCompare", files=[{"name": "older.json", "mimeType": "application/json", "buffer": old.encode()}]); await pg.wait_for_timeout(200)
        check("compare with a file leaves the plan alone", "older.json" in await pg.inner_text("#tabBody") and await J("spec.forwards.length") == 1)
        await pg.click('[data-act="baselineHere"]'); await pg.wait_for_timeout(100)
        check("compare from here on", "Nothing changed" in await pg.inner_text("#tabBody"))
        sec = "correct-horse-battery"
        await J(f"spec.vlans.find(v => v.name === 'lan').psk = '{sec}'; spec.hostname = 'new-name'; renderAll()")
        body = await pg.inner_text("#tabBody")
        check("password shown as changed, not in the clear", "Wi-Fi password changed" in body and sec not in body and "new-name" in body)
        await pg.wait_for_timeout(3000)
        await pg.locator("#secOut").screenshot(path=str(OUT / "changed.png"))
        await J("spec.prefix = '10.44'; spec.piholes = '10.44.10.53'; renderAll()")
        check("a new prefix says to run devices together", "--timer=60" in await pg.inner_text("#tabBody"))

        # the top bar wraps on narrower windows; a guide link must still land below it
        await pg.set_viewport_size({"width": 1100, "height": 900}); await J("location.hash = '#guide-safe'"); await pg.wait_for_timeout(300)
        check("a guide heading isn't hidden under the top bar", await J("document.querySelector('#guide-safe h2').getBoundingClientRect().top >= document.querySelector('.topbar').offsetHeight"))
        await J("location.hash = ''"); await pg.wait_for_timeout(200); await pg.set_viewport_size({"width": 1500, "height": 950})

        # looks
        await pg.locator("#secMap").scroll_into_view_if_needed(); await pg.screenshot(path=str(OUT / "map-light.png"))
        await pg.click('[data-theme-set="dark"]'); await pg.wait_for_timeout(150)
        await pg.locator("#secMap").scroll_into_view_if_needed(); await pg.screenshot(path=str(OUT / "map-dark.png"))
        await pg.set_viewport_size({"width": 390, "height": 844}); await pg.wait_for_timeout(200)
        await pg.locator("#secMap").scroll_into_view_if_needed(); await pg.screenshot(path=str(OUT / "map-phone.png"))
        check("no sideways scrolling on a phone", await J("document.documentElement.scrollWidth") <= 392, str(await J("document.documentElement.scrollWidth")))
        for sel in ("#secForwards", "#secOut"):
            await pg.locator(sel).scroll_into_view_if_needed(); await pg.screenshot(path=str(OUT / f"{sel[1:]}-phone.png"))
        check("no page errors", not errs, "; ".join(errs[:3]))
        await b.close()
    print(f"\n{len(fails)} failed" if fails else "\nall passed")
    sys.exit(1 if fails else 0)

asyncio.run(main())
