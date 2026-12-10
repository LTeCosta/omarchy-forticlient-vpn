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

// FortiClient's output while connected, with made-up values.
const CONNECTED = [
  "Status: Connected",
  "  VPN name: Example VPN",
  "  Username: jane.doe",
  "  IP: 10.0.0.12",
  "  Sent bytes: 9857665",
  "  Recv bytes: 205836704",
  "  Duration: 06:39:47",
  ""
].join("\n")
const SAMPLE = {
  name: "Example VPN", user: "jane.doe", ip: "10.0.0.12",
  sentBytes: 9857665, recvBytes: 205836704, durationSeconds: 6 * 3600 + 39 * 60 + 47
}
const withLine = (label, value) => CONNECTED.replace(new RegExp("  " + label + ": .*"), "  " + label + ": " + value)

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
  const none = { name: null, user: null, ip: null, sentBytes: null, recvBytes: null, durationSeconds: null }
  assert.deepEqual(plain(model.statusRead(0, "Status: Connected\n")), { installed: true, status: "connected", details: none })
  assert.deepEqual(plain(model.statusRead(0, CONNECTED)).details, SAMPLE)
  assert.deepEqual(plain(model.statusRead(0, "Status: Disconnected\n  VPN name: Example VPN")), { installed: true, status: "disconnected", details: null })
  assert.deepEqual(plain(model.statusRead(127, "")), { installed: false, status: "unknown", details: null })
  assert.deepEqual(plain(model.statusRead(126, "")), { installed: false, status: "unknown", details: null })
  assert.deepEqual(plain(model.statusRead(124, CONNECTED)), { installed: true, status: "unknown", details: null })
  assert.deepEqual(plain(model.statusRead(1, CONNECTED)), { installed: true, status: "unknown", details: null })
  assert.deepEqual(plain(model.statusRead(-1, "")), { installed: true, status: "unknown", details: null })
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

test("one symbol, told apart by its tone", () => {
  assert.equal(model.glyph(), "\u{F099D}")
  assert.equal(model.iconTone("connected"), "full")
  assert.equal(model.iconTone("busy"), "pulse")
  for (const state of ["disconnected", "unknown", "missing", "toString", "<b>"]) assert.equal(model.iconTone(state), "dim", state)
})

test("the symbol's opacity for each tone, with and without motion", () => {
  assert.equal(model.iconAlpha("full", true, 0.4), 1)
  assert.equal(model.iconAlpha("full", false, 0.4), 1)
  assert.equal(model.iconAlpha("dim", true, 1), 0.45)
  assert.equal(model.iconAlpha("dim", false, 1), 0.45)
  assert.equal(model.iconAlpha("pulse", true, 0.4), 0.4)
  assert.equal(model.iconAlpha("pulse", true, 2), 1)
  assert.equal(model.iconAlpha("pulse", true, -1), 0)
  assert.equal(model.iconAlpha("pulse", true, NaN), 1)
  const steady = model.iconAlpha("pulse", false, 1)
  assert.equal(steady, 0.7, "animations off: a steady level")
  assert.ok(steady !== model.iconAlpha("full", false, 1) && steady !== model.iconAlpha("dim", false, 1),
    "busy stays distinct from connected and from off")
})

test("state names", () => {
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
  for (const row of model.detailRows(SAMPLE)) assert.ok(catalog[row.key], "a string for " + row.key)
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

test("the IPC status report carries the state and counters, never name, user or IP", () => {
  assert.deepEqual(plain(model.stateReport(true, "connected", false, "")), {
    state: "connected", status: "connected", installed: true, disconnecting: false,
    canConnect: false, canDisconnect: true, error: "", durationSeconds: null, sentBytes: null, recvBytes: null
  })
  const details = plain(model.vpnDetails(CONNECTED))
  const report = plain(model.stateReport(true, "connected", false, "", model.vpnDetails(CONNECTED), 24000))
  assert.deepEqual(report, {
    state: "connected", status: "connected", installed: true, disconnecting: false,
    canConnect: false, canDisconnect: true, error: "", durationSeconds: 24000, sentBytes: 9857665, recvBytes: 205836704
  })
  const text = JSON.stringify(report)
  for (const secret of [details.name, details.user, details.ip]) assert.ok(!text.includes(secret), secret)
  assert.deepEqual(plain(model.stateReport(true, "connected", true, "error.stillConnected", model.vpnDetails(CONNECTED), 5)), {
    state: "busy", status: "connected", installed: true, disconnecting: true,
    canConnect: false, canDisconnect: false, error: "error.stillConnected", durationSeconds: null, sentBytes: null, recvBytes: null
  })
  assert.equal(plain(model.stateReport(true, "disconnected", false, "", model.vpnDetails(CONNECTED), 5)).sentBytes, null)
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

test("connection details from FortiClient's status", () => {
  assert.deepEqual(plain(model.vpnDetails(CONNECTED)), SAMPLE)
  assert.deepEqual(plain(model.vpnDetails(CONNECTED.replace(/\n/g, "\r\n"))), SAMPLE, "CRLF line ends")
  assert.deepEqual(plain(model.vpnDetails(CONNECTED.replace(/  /g, "\t"))), SAMPLE, "tab indents")
  assert.equal(model.vpnDetails(CONNECTED.replace("Status: Connected", "Status: Disconnected")), null)
  assert.equal(model.vpnDetails(CONNECTED.replace("Status: Connected", "Status: Connecting")), null)
  assert.equal(model.vpnDetails(null), null)
  const reordered = ["Status: Connected", "  Duration: 00:00:05", "  IP: 192.0.2.7", "  Unknown field: x"].join("\n")
  assert.deepEqual(plain(model.vpnDetails(reordered)), {
    name: null, user: null, ip: "192.0.2.7", sentBytes: null, recvBytes: null, durationSeconds: 5
  })
  const repeated = CONNECTED + "  VPN name: Other VPN\n  Sent bytes: 1\n"
  assert.equal(model.vpnDetails(repeated).name, "Example VPN", "the first of a repeated label counts")
  assert.equal(model.vpnDetails(repeated).sentBytes, 9857665)
})

test("names and users are bounded plain text", () => {
  assert.equal(model.vpnDetails(withLine("VPN name", "<img src='https://example.invalid/x'>")).name, "<img src='https://example.invalid/x'>",
    "markup stays literal text, shown as PlainText")
  assert.equal(model.vpnDetails(withLine("Username", "jane\u0007.doe\u202e")).user, "jane.doe", "control and bidi characters dropped")
  assert.equal(model.vpnDetails(withLine("Username", "a\u0000b\u001bc\u2028d")).user, "abcd")
  assert.equal(model.vpnDetails(withLine("VPN name", "   ")).name, null)
  assert.equal(model.vpnDetails(withLine("VPN name", "")).name, null)
  const long = model.vpnDetails(withLine("VPN name", "x".repeat(500))).name
  assert.equal(long.length, 64)
  assert.ok(long.endsWith("…"))
  assert.equal(model.vpnDetails(CONNECTED.replace("VPN name:", "VPN name")).name, null, "no colon, no value")
  assert.equal(model.vpnDetails("Status: Connected\n" + "  Filler: x\n".repeat(40) + "  VPN name: Late VPN\n").name, null,
    "only the first 32 lines are read")
  assert.equal(model.vpnDetails("Status: Connected\n  Filler: " + "x".repeat(5000) + "\n  VPN name: Late VPN\n").name, null,
    "only the first 4096 characters are read")
})

test("the IP address is validated", () => {
  for (const ip of ["10.0.0.12", "192.0.2.255", "0.0.0.0", "2001:db8::1", "fe80::1:2:3:4", "2001:db8:0:0:0:0:0:1", "::1"])
    assert.ok(model.vpnDetails(withLine("IP", ip)).ip, ip)
  assert.equal(model.vpnDetails(withLine("IP", "2001:DB8::A")).ip, "2001:db8::a")
  for (const ip of ["256.1.1.1", "10.0.0", "10.0.0.1.2", "010.0.0.1", "10.0.0.1/24", "<b>10.0.0.1</b>", "example.invalid",
    "2001:db8:::1", "1::2::3", ":1:2:3:4:5:6:7", "1:2:3:4:5:6:7:", "1:2::3:", "12345::1", "1:2:3:4:5:6:7", "1:2:3:4:5:6:7:8:9", "gggg::1", "-1.0.0.0", ""])
    assert.equal(model.vpnDetails(withLine("IP", ip)).ip, null, ip)
})

test("byte counts and durations are validated", () => {
  assert.equal(model.vpnDetails(withLine("Sent bytes", "0")).sentBytes, 0)
  for (const bytes of ["-5", "1.5", "1e9", "12 MB", "9".repeat(16), "<b>1</b>", ""])
    assert.equal(model.vpnDetails(withLine("Sent bytes", bytes)).sentBytes, null, bytes)
  assert.equal(model.vpnDetails(withLine("Duration", "00:00:00")).durationSeconds, 0)
  assert.equal(model.vpnDetails(withLine("Duration", "123:04:05")).durationSeconds, 123 * 3600 + 245)
  for (const duration of ["6:39", "06:60:00", "06:39:60", "1d 06:39:47", "-1:00:00", "06:39:47.5", "<i>06:39:47</i>", ""])
    assert.equal(model.vpnDetails(withLine("Duration", duration)).durationSeconds, null, duration)
})

test("the duration ticks between reads", () => {
  assert.equal(model.durationNow(100, 1000, 1000), 100)
  assert.equal(model.durationNow(100, 1000, 1999), 100)
  assert.equal(model.durationNow(100, 1000, 4500), 103)
  assert.equal(model.durationNow(100, 5000, 1000), 100, "a clock behind the read never counts back")
  assert.equal(model.durationNow(null, 0, 0), null)
  assert.equal(model.durationNow(-1, 0, 0), null)
  assert.equal(model.formatDuration(23987), "06:39:47")
  assert.equal(model.formatDuration(0), "00:00:00")
  assert.equal(model.formatDuration(360000), "100:00:00")
  assert.equal(model.formatDuration(null), "")
  assert.equal(model.formatDuration(-3), "")
})

test("byte sizes in FortiClient's units", () => {
  assert.deepEqual(plain(model.byteSize(205836704)), { amount: 196.3, decimals: 1, unit: "MB" })
  assert.deepEqual(plain(model.byteSize(9857665)), { amount: 9.4, decimals: 1, unit: "MB" })
  assert.deepEqual(plain(model.byteSize(0)), { amount: 0, decimals: 0, unit: "B" })
  assert.deepEqual(plain(model.byteSize(1023)), { amount: 1023, decimals: 0, unit: "B" })
  assert.deepEqual(plain(model.byteSize(1024)), { amount: 1, decimals: 1, unit: "KB" })
  assert.deepEqual(plain(model.byteSize(1048575)), { amount: 1, decimals: 1, unit: "MB" }, "1023.999 KB rounds up a unit")
  assert.deepEqual(plain(model.byteSize(5 * 1024 ** 3)), { amount: 5, decimals: 1, unit: "GB" })
  assert.deepEqual(plain(model.byteSize(3 * 1024 ** 5)), { amount: 3072, decimals: 1, unit: "TB" })
  assert.equal(model.byteSize(-1), null)
  assert.equal(model.byteSize(null), null)
  assert.equal(model.byteSize(NaN), null)
})

test("the details the panel lists", () => {
  assert.deepEqual(plain(model.detailRows(SAMPLE)).map(row => row.key),
    ["detail.name", "detail.ip", "detail.user", "detail.duration", "detail.received", "detail.sent"])
  assert.deepEqual(plain(model.detailRows(SAMPLE))[4], { key: "detail.received", kind: "bytes", value: 205836704 })
  assert.deepEqual(plain(model.detailRows({ name: null, user: null, ip: "10.0.0.12", sentBytes: 0, recvBytes: null, durationSeconds: null })),
    [{ key: "detail.ip", kind: "text", value: "10.0.0.12" }, { key: "detail.sent", kind: "bytes", value: 0 }])
  assert.deepEqual(plain(model.detailRows(null)), [])
})
