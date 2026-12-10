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
// the first line only: the lines after it name the profile, the gateway and
// the user, and are never looked at. "connecting" covers FortiClient's
// Connecting and Reconnecting; "Not Running" means no tunnel process runs.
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
// { installed, status }. A missing or non-executable CLI means FortiClient is
// not installed; a timeout or another failure leaves the status unknown.
function statusRead(exitCode, output) {
  if (exitCode === NOT_FOUND_EXIT || exitCode === NOT_EXECUTABLE_EXIT) return { installed: false, status: "unknown" }
  if (exitCode !== 0) return { installed: true, status: "unknown" }
  return { installed: true, status: vpnStatus(output) }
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

var GLYPHS = {
  connected: "\u{F099D}",
  disconnected: "\u{F099C}",
  busy: "\u{F11A3}",
  unknown: "\u{F0499}",
  missing: "\u{F099C}"
}

function glyph(state) { return GLYPHS.hasOwnProperty(state) ? GLYPHS[state] : GLYPHS.unknown }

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
function stateReport(installed, status, disconnecting, error) {
  var state = displayState(installed, status, disconnecting)
  return {
    state: state,
    status: installed === false ? "unknown" : (status === "connected" || status === "disconnected" || status === "connecting" ? status : "unknown"),
    installed: installed !== false,
    disconnecting: disconnecting === true,
    canConnect: canConnect(state),
    canDisconnect: canDisconnect(state),
    error: typeof error === "string" ? error : ""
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
