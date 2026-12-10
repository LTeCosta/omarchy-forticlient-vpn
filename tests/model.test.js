// Tests for the FortiClient VPN plugin's Model.js.
// Run from the plugin directory: node --test
"use strict"
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const test = require("node:test")
const vm = require("node:vm")

const model = vm.createContext({})
const source = fs.readFileSync(path.join(__dirname, "../Model.js"), "utf8")
vm.runInContext(source.replace(/^\.pragma library\s*/, ""), model)

// Objects made inside the context have another Object prototype.
const plain = value => JSON.parse(JSON.stringify(value))

test("read only the status line and ignore the private fields after it", () => {
  assert.equal(model.vpnStatus("Status: Connected\n  Username: user@example.invalid\n  Gateway: vpn.example.invalid"), "connected")
  assert.equal(model.vpnStatus("Status: Disconnected\r\n"), "disconnected")
  assert.equal(model.vpnStatus("Status: Not connected"), "disconnected")
  assert.equal(model.vpnStatus("Status: Not Running\n"), "disconnected")
  assert.equal(model.vpnStatus("Status: Connecting"), "connecting")
  assert.equal(model.vpnStatus("Status: Reconnecting"), "connecting")
  assert.equal(model.vpnStatus("  Status: Connected  "), "connected")
})

test("anything else is unknown", () => {
  assert.equal(model.vpnStatus("Status: Connected unexpectedly"), "unknown")
  assert.equal(model.vpnStatus("Status: Paused"), "unknown")
  assert.equal(model.vpnStatus("Username: user\nStatus: Connected"), "unknown", "only the first line counts")
  assert.equal(model.vpnStatus("Status:Connected"), "unknown")
  assert.equal(model.vpnStatus(""), "unknown")
  assert.equal(model.vpnStatus(null), "unknown")
  assert.equal(model.vpnStatus(undefined), "unknown")
  assert.equal(model.vpnStatus(42), "unknown")
  assert.equal(model.vpnStatus("Status: " + "Connected".repeat(40)), "unknown")
})

test("markup-shaped output is never a state", () => {
  assert.equal(model.vpnStatus("Status: <img src='https://example.invalid/x'>\nStatus: Connected"), "unknown")
  assert.equal(model.vpnStatus("Status: <b>Connected</b>"), "unknown")
  assert.equal(model.vpnStatus("<b>Status: Connected</b>"), "unknown")
  assert.equal(model.vpnStatus("Status: Connected<br>"), "unknown")
})

test("a missing CLI, a timeout and other failures", () => {
  assert.deepEqual(plain(model.statusRead(0, "Status: Connected\n")), { installed: true, status: "connected" })
  assert.deepEqual(plain(model.statusRead(127, "")), { installed: false, status: "unknown" })
  assert.deepEqual(plain(model.statusRead(126, "")), { installed: false, status: "unknown" })
  assert.deepEqual(plain(model.statusRead(124, "Status: Connected")), { installed: true, status: "unknown" })
  assert.deepEqual(plain(model.statusRead(1, "Status: Connected")), { installed: true, status: "unknown" })
  assert.deepEqual(plain(model.statusRead(-1, "")), { installed: true, status: "unknown" })
})

test("tunnel device events from ip -o monitor link", () => {
  assert.equal(model.isTunnelEvent("7: fctvpn0: <POINTOPOINT,MULTICAST,NOARP,UP,LOWER_UP> mtu 1500 qdisc fq_codel state UNKNOWN"), true)
  assert.equal(model.isTunnelEvent("Deleted 7: fctvpn0: <POINTOPOINT,MULTICAST,NOARP> mtu 1500"), true)
  assert.equal(model.isTunnelEvent("[LINK]7: fctvpn1a2b: <POINTOPOINT> mtu 1500"), true)
  assert.equal(model.isTunnelEvent("[LINK] Deleted 7: fctvpn0: <POINTOPOINT> mtu 1500"), true)
  assert.equal(model.isTunnelEvent("7: fctvpn0@NONE: <POINTOPOINT,UP> mtu 1500"), true, "a device with a peer suffix")
  assert.equal(model.isTunnelEvent("3: wlan0: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500"), false)
  assert.equal(model.isTunnelEvent("4: veth0@fctvpn0: <BROADCAST> mtu 1500"), false, "a peer name is not the device")
  assert.equal(model.isTunnelEvent("8: myfctvpn0: <UP> mtu 1500"), false)
  assert.equal(model.isTunnelEvent("fctvpn0: <UP>"), false)
  assert.equal(model.isTunnelEvent("7: <b>fctvpn0</b>: <UP>"), false)
  assert.equal(model.isTunnelEvent(""), false)
  assert.equal(model.isTunnelEvent(null), false)
})

test("what the bar shows", () => {
  assert.equal(model.displayState(false, "connected", false), "missing")
  assert.equal(model.displayState(true, "connected", true), "busy")
  assert.equal(model.displayState(true, "connecting", false), "busy")
  assert.equal(model.displayState(true, "connected", false), "connected")
  assert.equal(model.displayState(true, "disconnected", false), "disconnected")
  assert.equal(model.displayState(true, "unknown", false), "unknown")
  assert.equal(model.displayState(true, "<img>", false), "unknown")
})

test("which action each state offers", () => {
  for (const [state, connect, disconnect] of [
    ["connected", false, true], ["disconnected", true, false], ["unknown", true, false],
    ["busy", false, false], ["missing", false, false]
  ]) {
    assert.equal(model.canConnect(state), connect, "connect in " + state)
    assert.equal(model.canDisconnect(state), disconnect, "disconnect in " + state)
  }
})

test("the poll slows down when nothing needs it", () => {
  assert.equal(model.pollInterval({ installed: false, state: "busy", panelOpen: true }), 300000)
  assert.equal(model.pollInterval({ installed: true, state: "busy", watching: true }), 2000)
  assert.equal(model.pollInterval({ installed: true, state: "disconnected", awaitingLogin: true, watching: true }), 4000)
  assert.equal(model.pollInterval({ installed: true, state: "connected", panelOpen: true, watching: true }), 5000)
  assert.equal(model.pollInterval({ installed: true, state: "connected", watching: true }), 60000)
  assert.equal(model.pollInterval({ installed: true, state: "connected", watching: false }), 15000)
  assert.equal(model.pollInterval(null), 15000)
})

test("the disconnect's outcome", () => {
  assert.equal(model.disconnectOutcome(0, "disconnected"), "")
  assert.equal(model.disconnectOutcome(0, "unknown"), "")
  assert.equal(model.disconnectOutcome(0, "connected"), "error.stillConnected")
  assert.equal(model.disconnectOutcome(124, "connected"), "error.disconnectTimeout")
  assert.equal(model.disconnectOutcome(127, "unknown"), "error.cliMissing")
  assert.equal(model.disconnectOutcome(126, "unknown"), "error.cliMissing")
  assert.equal(model.disconnectOutcome(1, "disconnected"), "error.disconnectFailed")
  assert.equal(model.disconnectOutcome(-1, "connected"), "error.disconnectFailed")
})

test("a disconnect error is moot once the tunnel is down", () => {
  for (const key of ["error.stillConnected", "error.disconnectFailed", "error.disconnectTimeout"]) {
    assert.equal(model.errorResolved(key, "disconnected"), true, key)
    assert.equal(model.errorResolved(key, "connected"), false, key)
    assert.equal(model.errorResolved(key, "unknown"), false, key)
  }
  assert.equal(model.errorResolved("error.guiMissing", "disconnected"), false)
  assert.equal(model.errorResolved("error.cliMissing", "disconnected"), false)
  assert.equal(model.errorResolved("", "disconnected"), false)
})

test("panel keys act only without shortcut modifiers", () => {
  const shift = 0x02000000, control = 0x04000000, alt = 0x08000000, meta = 0x10000000
  assert.equal(model.keyAction("c", 0), "connect")
  assert.equal(model.keyAction("C", shift), "connect")
  assert.equal(model.keyAction("d", 0), "disconnect")
  assert.equal(model.keyAction("D", shift), "disconnect")
  for (const modifier of [control, alt, meta, alt | shift]) {
    assert.equal(model.keyAction("d", modifier), "", "d with " + modifier)
    assert.equal(model.keyAction("c", modifier), "", "c with " + modifier)
  }
  assert.equal(model.keyAction("x", 0), "")
  assert.equal(model.keyAction("", 0), "")
  assert.equal(model.keyAction("d", undefined), "disconnect")
})

test("glyphs and state names", () => {
  assert.equal(model.glyph("connected"), "\u{F099D}")
  assert.equal(model.glyph("busy"), "\u{F11A3}")
  assert.equal(model.glyph("toString"), model.glyph("unknown"))
  assert.equal(model.glyph("<b>"), model.glyph("unknown"))
  assert.equal(model.stateKey("busy", true), "state.disconnecting")
  assert.equal(model.stateKey("busy", false), "state.connecting")
  assert.equal(model.stateKey("connected"), "state.connected")
  assert.equal(model.stateKey("missing"), "state.missing")
  assert.equal(model.stateKey("__proto__"), "state.unknown")
  const catalog = JSON.parse(fs.readFileSync(path.join(__dirname, "../i18n/en.json"), "utf8"))
  for (const state of ["connected", "disconnected", "busy", "unknown", "missing"])
    for (const disconnecting of [false, true])
      assert.ok(catalog[model.stateKey(state, disconnecting)], "a string for " + state)
  for (const code of [0, 1, 124, 127])
    for (const after of ["connected", "disconnected"]) {
      const key = model.disconnectOutcome(code, after)
      assert.ok(key === "" || catalog[key], "a string for " + key)
    }
  assert.ok(catalog["error.guiMissing"] && catalog["hint.login"] && catalog["hint.service"])
})

test("every catalog has the English keys and placeholders", () => {
  const dir = path.join(__dirname, "../i18n")
  const english = JSON.parse(fs.readFileSync(path.join(dir, "en.json"), "utf8"))
  for (const file of fs.readdirSync(dir).filter(name => name.endsWith(".json") && name !== "en.json")) {
    const catalog = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"))
    assert.deepEqual(Object.keys(catalog).sort(), Object.keys(english).sort(), file)
    for (const key of Object.keys(english))
      assert.equal(catalog[key].includes("%1"), english[key].includes("%1"), file + " " + key)
  }
})

test("the widget hides without the CLI and, when asked, while disconnected", () => {
  assert.equal(model.widgetVisible("missing", true, false), false)
  assert.equal(model.widgetVisible("missing", true, true), true)
  assert.equal(model.widgetVisible("disconnected", true, false), true)
  assert.equal(model.widgetVisible("disconnected", false, false), false)
  assert.equal(model.widgetVisible("unknown", false, true), true)
  assert.equal(model.widgetVisible("unknown", false, false), false)
  assert.equal(model.widgetVisible("unknown", true, false), true)
  assert.equal(model.widgetVisible("connected", false, false), true)
  assert.equal(model.widgetVisible("busy", false, false), true)
})

test("the IPC status report carries the state only", () => {
  assert.deepEqual(plain(model.stateReport(true, "connected", false, "")), {
    state: "connected", status: "connected", installed: true, disconnecting: false,
    canConnect: false, canDisconnect: true, error: ""
  })
  assert.deepEqual(plain(model.stateReport(true, "connected", true, "error.stillConnected")), {
    state: "busy", status: "connected", installed: true, disconnecting: true,
    canConnect: false, canDisconnect: false, error: "error.stillConnected"
  })
  const missing = plain(model.stateReport(false, "connected", false, null))
  assert.equal(missing.state, "missing")
  assert.equal(missing.status, "unknown")
  assert.equal(missing.error, "")
  assert.equal(plain(model.stateReport(true, "<img src=x>", false, "")).status, "unknown")
})

test("panel bookkeeping", () => {
  let panels = model.withPanel({}, "a", true)
  panels = model.withPanel(panels, "b", false)
  assert.equal(model.openPanelCount(panels), 1)
  panels = model.withPanel(panels, "b", true)
  assert.equal(model.openPanelCount(panels), 2)
  panels = model.withoutPanel(panels, "a")
  assert.deepEqual(Object.keys(panels), ["b"])
  assert.equal(model.openPanelCount(model.withPanel(panels, "b", "yes")), 0)
})
