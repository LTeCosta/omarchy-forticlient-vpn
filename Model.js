.pragma library
// Parsing and decisions for the FortiClient VPN plugin. No QML types, so
// tests/model.test.js runs it in Node; Service.qml and Panel.qml bind to it.

// Exit codes of coreutils `timeout`: the command ran too long, could not be
// executed, or was not found.
var TIMEOUT_EXIT = 124
var NOT_EXECUTABLE_EXIT = 126
var NOT_FOUND_EXIT = 127

// FortiClient names its SSL VPN tunnel device fctvpn<suffix>; its
// NetworkManager rule matches `interface-name:fctvpn*`.
var TUNNEL_PREFIX = "fctvpn"

// The state of the VPN as `forticlient-cli vpn status` reports it, read from
// its first line; vpnDetails reads the connection's lines after it.
// "connecting" covers FortiClient's Connecting and Reconnecting; "Not
// Running" means no tunnel process runs.
function vpnStatus(output) {
  if (typeof output !== "string") return "unknown"
  var line = output.slice(0, 128).split("\n", 1)[0].trim()
  var match = /^Status: ([A-Za-z ]{1,24})$/.exec(line)
  if (!match) return "unknown"
  var value = match[1].toLowerCase()
  if (value === "connected") return "connected"
  if (value === "disconnected" || value === "not connected" || value === "not running") return "disconnected"
  if (value === "connecting" || value === "reconnecting") return "connecting"
  return "unknown"
}

// The result of one `timeout <s> forticlient-cli vpn status` run:
// { installed, status, details }, details as vpnDetails gives them while
// connected and null otherwise. A missing or non-executable CLI means FortiClient is
// not installed; a timeout or another failure leaves the status unknown.
function statusRead(exitCode, output) {
  if (exitCode === NOT_FOUND_EXIT || exitCode === NOT_EXECUTABLE_EXIT) return { installed: false, status: "unknown", details: null }
  if (exitCode !== 0) return { installed: true, status: "unknown", details: null }
  var status = vpnStatus(output)
  return { installed: true, status: status, details: status === "connected" ? vpnDetails(output) : null }
}

// The connection details FortiClient prints after "Status: Connected", one
// "  <Label>: <value>" line each:
//   VPN name, Username, IP, Sent bytes, Recv bytes, Duration (HH:MM:SS).
// Each value is validated on its own; one that is missing or malformed is
// null. Only the first of a repeated label counts, and the output is read
// up to 4096 characters and 32 lines. Names are plain text: control
// and bidirectional control characters are dropped and the length capped;
// the panel shows them with
// Text.PlainText.
var MAX_TEXT = 64
var DETAIL_KEYS = {
  "VPN name": "name",
  "Username": "user",
  "IP": "ip",
  "Sent bytes": "sentBytes",
  "Recv bytes": "recvBytes",
  "Duration": "durationSeconds"
}

function vpnDetails(output) {
  if (vpnStatus(output) !== "connected") return null
  var details = { name: null, user: null, ip: null, sentBytes: null, recvBytes: null, durationSeconds: null }
  var seen = {}
  var lines = output.slice(0, 4096).split("\n").slice(1, 33)
  for (var i = 0; i < lines.length; i++) {
    var match = /^[ \t]{0,8}([A-Za-z ]{1,16}): ?([^\n]*?)[ \t\r]*$/.exec(lines[i])
    if (!match || !DETAIL_KEYS.hasOwnProperty(match[1])) continue
    var key = DETAIL_KEYS[match[1]]
    if (seen[key]) continue
    seen[key] = true
    var value = match[2]
    if (key === "name" || key === "user") details[key] = plainText(value)
    else if (key === "ip") details[key] = ipAddress(value)
    else if (key === "durationSeconds") details[key] = durationSeconds(value)
    else details[key] = byteCount(value)
  }
  return details
}

function plainText(value) {
  if (typeof value !== "string") return null
  var text = value.replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/g, "").trim()
  if (text === "") return null
  return text.length > MAX_TEXT ? text.slice(0, MAX_TEXT - 1) + "…" : text
}

function ipAddress(value) {
  if (typeof value !== "string") return null
  var v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(value)
  if (v4) {
    for (var i = 1; i <= 4; i++) if (Number(v4[i]) > 255 || (v4[i].length > 1 && v4[i][0] === "0")) return null
    return value
  }
  // IPv6: hex groups with at most one "::".
  if (value.length > 39 || !/^[0-9A-Fa-f:]+$/.test(value) || value.indexOf(":") < 0) return null
  var halves = value.split("::")
  if (halves.length > 2) return null
  var groups = []
  for (var h = 0; h < halves.length; h++) {
    if (halves[h] === "") continue
    var parts = halves[h].split(":")
    for (var j = 0; j < parts.length; j++) {
      if (parts[j] === "" || parts[j].length > 4) return null
      groups.push(parts[j])
    }
  }
  if (halves.length === 1 ? groups.length !== 8 : groups.length > 7) return null
  return value.toLowerCase()
}

function byteCount(value) {
  if (typeof value !== "string" || !/^\d{1,15}$/.test(value)) return null
  return Number(value)
}

function durationSeconds(value) {
  var match = /^(\d{1,5}):([0-5]\d):([0-5]\d)$/.exec(typeof value === "string" ? value : "")
  if (!match) return null
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3])
}

// The connection's duration now: the last read's, plus the whole seconds
// since it, so the panel's clock ticks between reads.
function durationNow(baseSeconds, readAtMs, nowMs) {
  if (typeof baseSeconds !== "number" || !isFinite(baseSeconds) || baseSeconds < 0) return null
  var since = Math.floor((Number(nowMs) - Number(readAtMs)) / 1000)
  return baseSeconds + (isFinite(since) && since > 0 ? since : 0)
}

function pad2(n) { return (n < 10 ? "0" : "") + n }

// HH:MM:SS, as FortiClient shows it; hours grow past two digits.
function formatDuration(seconds) {
  if (typeof seconds !== "number" || !isFinite(seconds) || seconds < 0) return ""
  var s = Math.floor(seconds)
  return pad2(Math.floor(s / 3600)) + ":" + pad2(Math.floor(s / 60) % 60) + ":" + pad2(s % 60)
}

// A byte count in FortiClient's units (powers of 1024, written B, KB, MB, GB,
// TB): { amount, decimals, unit }, for I18n.formatNumber(amount, decimals).
var BYTE_UNITS = ["B", "KB", "MB", "GB", "TB"]

function byteSize(bytes) {
  if (typeof bytes !== "number" || !isFinite(bytes) || bytes < 0) return null
  var amount = bytes
  var unit = 0
  while (amount >= 1024 && unit < BYTE_UNITS.length - 1) {
    amount /= 1024
    unit++
  }
  // 1023.96 KB rounds to 1024.0 KB: show it as 1.0 MB instead.
  if (unit > 0 && Math.round(amount * 10) / 10 >= 1024 && unit < BYTE_UNITS.length - 1) {
    amount /= 1024
    unit++
  }
  return { amount: unit === 0 ? amount : Math.round(amount * 10) / 10, decimals: unit === 0 ? 0 : 1, unit: BYTE_UNITS[unit] }
}

// The details the panel lists, in FortiClient's order: { key, kind, value }
// with kind text, duration or bytes; rows without a value are left out.
function detailRows(details) {
  if (!details) return []
  var rows = [
    { key: "detail.name", kind: "text", value: details.name },
    { key: "detail.ip", kind: "text", value: details.ip },
    { key: "detail.user", kind: "text", value: details.user },
    { key: "detail.duration", kind: "duration", value: details.durationSeconds },
    { key: "detail.received", kind: "bytes", value: details.recvBytes },
    { key: "detail.sent", kind: "bytes", value: details.sentBytes }
  ]
  return rows.filter(function(row) { return row.value !== null && row.value !== undefined })
}

// Whether a line of `ip -o monitor link` reports a FortiClient tunnel device
// appearing, changing or going away. Lines look like
// "7: fctvpn0: <POINTOPOINT,UP,LOWER_UP> mtu 1500 ..." or
// "Deleted 7: fctvpn0: <...> ...", optionally prefixed by "[LINK]".
function isTunnelEvent(line) {
  if (typeof line !== "string") return false
  var match = /^(?:\[[A-Z]+\]\s*)?(?:Deleted\s+)?\d+:\s+([^\s:@]{1,15})(?:@[^\s:]*)?:/.exec(line.slice(0, 256))
  return !!match && match[1].indexOf(TUNNEL_PREFIX) === 0
}

// The state the bar shows: "missing" when the CLI is not installed, "busy"
// while a disconnect runs or FortiClient is connecting, otherwise the status.
function displayState(installed, status, disconnecting) {
  if (installed === false) return "missing"
  if (disconnecting === true || status === "connecting") return "busy"
  if (status === "connected" || status === "disconnected") return status
  return "unknown"
}

// Connect… opens the FortiClient window; offered unless a tunnel is up or
// being set up, so an unknown status still lets the user reach FortiClient.
function canConnect(state) { return state === "disconnected" || state === "unknown" }

function canDisconnect(state) { return state === "connected" }

// Milliseconds until the next status read. `watching` is true while the
// tunnel device watch runs, which reports SSL VPN tunnels as they come and
// go; the slow poll then only catches tunnels without a device of their own
// (IPsec) and missed events.
function pollInterval(opts) {
  var o = opts || {}
  if (o.installed === false) return 300000
  if (o.state === "busy") return 2000
  if (o.awaitingLogin === true) return 4000
  if (o.panelOpen === true) return 5000
  return o.watching === true ? 60000 : 15000
}

// The disconnect's outcome: "" when it worked, otherwise the catalog key of
// the error. A CLI that exits 0 but leaves the tunnel up also failed.
function disconnectOutcome(exitCode, statusAfter) {
  if (exitCode === TIMEOUT_EXIT) return "error.disconnectTimeout"
  if (exitCode === NOT_FOUND_EXIT || exitCode === NOT_EXECUTABLE_EXIT) return "error.cliMissing"
  if (exitCode !== 0) return "error.disconnectFailed"
  if (statusAfter === "connected") return "error.stillConnected"
  return ""
}

// Whether a status read makes the error shown moot: a disconnect error once
// the tunnel is down.
var DISCONNECT_ERRORS = ["error.stillConnected", "error.disconnectFailed", "error.disconnectTimeout"]

function errorResolved(errorKey, status) {
  return status === "disconnected" && DISCONNECT_ERRORS.indexOf(errorKey) >= 0
}

// Qt.ControlModifier, Qt.AltModifier and Qt.MetaModifier: a key pressed
// with any of them is another panel's or the compositor's shortcut.
var SHORTCUT_MODIFIERS = 0x04000000 | 0x08000000 | 0x10000000

// The panel action a typed key asks for: "connect", "disconnect" or "".
function keyAction(text, modifiers) {
  if ((Number(modifiers) & SHORTCUT_MODIFIERS) !== 0) return ""
  if (text === "c" || text === "C") return "connect"
  if (text === "d" || text === "D") return "disconnect"
  return ""
}

// One symbol (md-shield_lock) for every state; its tone tells them apart.
var GLYPH = "\u{F099D}"

function glyph() { return GLYPH }

// How the symbol is drawn, in the theme's own colors: "full" in the bar's
// foreground while connected, "pulse" (the foreground, fading in and out)
// while connecting or disconnecting, "dim" (faded, as Omarchy's bar shows
// inactive indicators) otherwise.
function iconTone(state) {
  if (state === "connected") return "full"
  if (state === "busy") return "pulse"
  return "dim"
}

// The symbol's opacity for a tone: the bar's inactive fade for "dim", the
// animated `pulse` level for "pulse" while motion is on, and with
// animations off a steady level between the two, so busy still looks
// neither connected nor off.
var DIM_ALPHA = 0.45
var STEADY_BUSY_ALPHA = 0.7

function iconAlpha(tone, motion, pulse) {
  if (tone === "full") return 1
  if (tone !== "pulse") return DIM_ALPHA
  if (motion !== true) return STEADY_BUSY_ALPHA
  var level = Number(pulse)
  return isFinite(level) ? Math.max(0, Math.min(1, level)) : 1
}

// The catalog key that names a state, for the tooltip and the panel.
function stateKey(state, disconnecting) {
  if (state === "busy") return disconnecting === true ? "state.disconnecting" : "state.connecting"
  if (state === "connected" || state === "disconnected" || state === "missing") return "state." + state
  return "state.unknown"
}

// Whether the bar shows the widget: never without the CLI; while
// disconnected only when the setting asks for it or its panel is open.
function widgetVisible(state, showWhenDisconnected, panelOpen) {
  if (state === "missing") return panelOpen === true
  if (state === "disconnected" || state === "unknown") return showWhenDisconnected !== false || panelOpen === true
  return true
}

// The IPC `status` answer: the state only, never profile data.
// `details` and `durationSeconds` add the connection's duration and byte
// counts; the VPN name, user and IP stay out of it.
function stateReport(installed, status, disconnecting, error, details, durationSecondsNow) {
  var state = displayState(installed, status, disconnecting)
  var connected = state === "connected" && !!details
  return {
    state: state,
    status: installed === false ? "unknown" : (status === "connected" || status === "disconnected" || status === "connecting" ? status : "unknown"),
    installed: installed !== false,
    disconnecting: disconnecting === true,
    canConnect: canConnect(state),
    canDisconnect: canDisconnect(state),
    error: typeof error === "string" ? error : "",
    durationSeconds: connected && typeof durationSecondsNow === "number" ? durationSecondsNow : null,
    sentBytes: connected && typeof details.sentBytes === "number" ? details.sentBytes : null,
    recvBytes: connected && typeof details.recvBytes === "number" ? details.recvBytes : null
  }
}

// { instanceKey: opened } bookkeeping of the widgets' panels.
function withPanel(panels, key, opened) {
  var next = {}
  for (var k in panels) if (panels.hasOwnProperty(k)) next[k] = panels[k]
  next[key] = opened === true
  return next
}

function withoutPanel(panels, key) {
  var next = {}
  for (var k in panels) if (panels.hasOwnProperty(k) && k !== key) next[k] = panels[k]
  return next
}

function openPanelCount(panels) {
  var count = 0
  for (var k in panels) if (panels.hasOwnProperty(k) && panels[k] === true) count++
  return count
}
