import QtQuick
import Quickshell
import Quickshell.Io
import qs.Commons
import "Model.js" as Model
import "ServiceLink.js" as ServiceLink

// FortiClient VPN service: the shell creates it once, however many monitors
// show the bar widget. It follows the VPN state, runs Connect… and
// Disconnect, and owns the plugin's IPC target. Widgets bind to its
// properties and call its functions; they reach it through
// bar.shell.serviceFor() under the built-in bar, and through ServiceLink.js
// under a replacement bar, whose shell does not hand out plugin services.
//
// Status detection: `forticlient-cli vpn status` is the source of truth (it
// answers in a few milliseconds). Its first line gives the state; while
// connected, the lines after it give the details the panel lists (VPN name,
// IP, user, duration, bytes), which stay in this service and the panel. What
// triggers a read is cheap: `ip -o monitor link` waits on netlink and prints
// a line when a network device changes, so an SSL VPN tunnel (a device named
// fctvpn*) coming up or going away is read at once, without polling. A slow
// poll covers tunnels without a device of their own (IPsec) and missed
// events; it speeds up while a panel is open, during a login and while
// FortiClient is connecting or disconnecting.
Scope {
  id: root

  readonly property string pluginId: "io.github.ltecosta.forticlient-vpn"
  // The FortiClient VPN package's own paths; tests point them at fakes.
  property string cliPath: "/opt/forticlient/forticlient-cli"
  property string guiPath: "/opt/forticlient/gui/FortiClient"
  property int loginWindowMs: 180000

  // For widgets: read only.
  property bool installed: true
  property string status: "unknown"
  property bool disconnecting: false
  // The connection's details from the last read while connected (see
  // Model.vpnDetails), else null, and when they were read (ms).
  property var details: null
  property real detailsAt: 0
  readonly property string vpnState: Model.displayState(installed, status, disconnecting)
  readonly property bool canConnect: live && !connecting && Model.canConnect(vpnState)
  readonly property bool canDisconnect: live && Model.canDisconnect(vpnState)
  // The FortiClient window was opened and the tunnel is not up yet.
  readonly property bool awaitingLogin: loginTimer.running && vpnState !== "connected"
  // The last error, as a catalog key; `errorText` is its text in the current
  // language, cleared after a while or by the next action.
  property string errorKey: ""
  readonly property string errorText: errorKey !== "" ? strings.t(errorKey) : ""
  // { instanceKey: opened }, one entry per live widget.
  property var panels: ({})
  readonly property int openPanels: Model.openPanelCount(panels)
  // The tunnel device watch runs.
  property bool watching: false

  // Internal.
  // Whether this is the plugin's live service: the one registered in
  // ServiceLink, the newest built. A reloaded plugin can build its new
  // service before the old one is gone; only the live one answers IPC and
  // runs commands.
  property bool live: false
  property var linkListener: null
  property bool refreshAgain: false
  // The GUI check before Connect… runs.
  property bool connecting: false
  // The disconnect's exit code, waiting for the status read that follows it.
  property var disconnectCode: null
  Translations { id: strings; directory: Qt.resolvedUrl("i18n") }

  function refresh() {
    if (!live) return
    if (statusProc.running) {
      refreshAgain = true
      return
    }
    refreshAgain = false
    statusProc.lastCode = -1
    statusProc.running = true
  }

  // Opens the FortiClient window, where the user signs in (SAML included);
  // the tunnel it brings up is picked up by the watch and the closer poll.
  function openLogin() {
    if (!canConnect) return false
    clearError()
    connecting = true
    guiCheck.lastCode = -1
    guiCheck.running = true
    return true
  }

  function guiChecked(exitCode) {
    connecting = false
    if (!live) return
    if (exitCode !== 0) {
      fail("error.guiMissing")
      return
    }
    Quickshell.execDetached([guiPath])
    loginTimer.restart()
    refresh()
  }

  function disconnectVpn() {
    if (!canDisconnect) return false
    clearError()
    loginTimer.stop()
    disconnecting = true
    disconnectCode = null
    disconnectProc.lastCode = -1
    disconnectProc.running = true
    return true
  }

  // A superseded service drops its disconnect (linkChanged); what its
  // command and reads report afterwards is the live service's to tell.
  function disconnectEnded(exitCode) {
    if (!live) return
    disconnectCode = exitCode
    refresh()
  }

  function statusRead(exitCode, text) {
    if (statusProc.running || !live) return
    const read = Model.statusRead(exitCode, text)
    installed = read.installed
    status = read.status
    details = read.details
    detailsAt = Date.now()
    if (vpnState === "connected") loginTimer.stop()
    // A disconnect error is moot once the tunnel is down (FortiClient can
    // tear it down a moment after its CLI returned).
    if (Model.errorResolved(errorKey, status)) clearError()
    if (refreshAgain) {
      refresh()
      return
    }
    if (disconnectCode !== null) {
      const outcome = Model.disconnectOutcome(disconnectCode, status)
      disconnectCode = null
      disconnecting = false
      if (outcome !== "") fail(outcome)
    }
  }

  function fail(key) {
    errorKey = String(key)
    errorTimer.restart()
    // An open panel shows the error inline; otherwise (an action from IPC,
    // or a panel closed meanwhile) a notification tells it.
    if (openPanels === 0)
      Quickshell.execDetached(["omarchy-notification-send", "-g", Model.glyph("disconnected"), "-u", "normal",
        strings.t("title"), strings.t(errorKey)])
  }

  function clearError() {
    errorKey = ""
    errorTimer.stop()
  }

  function reportPanel(key, opened) {
    var before = openPanels
    panels = Model.withPanel(panels, String(key), opened)
    if (before === 0 && openPanels > 0) refresh()
  }

  function forgetPanel(key) { panels = Model.withoutPanel(panels, String(key)) }

  // Panel IPC acts on the focused monitor's widget: the shell routes summon,
  // hide and toggle through the bar, which also prefers an open panel to hide.
  function shellPanel(action) { Quickshell.execDetached(["omarchy-shell", "shell", action, pluginId]) }

  function stateIpc() {
    const duration = details ? Model.durationNow(details.durationSeconds, detailsAt, Date.now()) : null
    return JSON.stringify(Model.stateReport(installed, status, disconnecting, errorKey, details, duration))
  }

  // A newer service took over: this one stops its watch, timers and a
  // disconnect it was following, and leaves the IPC target to the new one.
  function linkChanged(next) {
    live = next === root
    if (live) {
      refresh()
      return
    }
    stopWatch()
    disconnecting = false
    disconnectCode = null
    refreshAgain = false
    loginTimer.stop()
  }

  function stopWatch() {
    watchRetry.stop()
    tunnelSettle.stop()
    watchProc.running = false
  }

  Component.onCompleted: {
    linkListener = function(next) { root.linkChanged(next) }
    ServiceLink.subscribe(linkListener)
    ServiceLink.register(root)
  }
  Component.onDestruction: {
    live = false
    ServiceLink.unsubscribe(linkListener)
    ServiceLink.unregister(root)
  }

  // ShellIpc enables only the first live handler for a target; a superseded
  // service leaves its target empty, so the new one answers at once.
  ShellIpc {
    target: root.live ? root.pluginId : ""
    function status(): string { return root.stateIpc() }
    function connect(): string { return root.openLogin() ? "opening FortiClient" : "unavailable: " + root.vpnState }
    function disconnect(): string { return root.disconnectVpn() ? "disconnecting" : "unavailable: " + root.vpnState }
    function refresh(): void { root.refresh() }
    function open(): void { root.shellPanel("summon") }
    function close(): void { root.shellPanel("hide") }
    function toggle(): void { root.shellPanel("toggle") }
  }

  Timer {
    id: pollTimer
    interval: Model.pollInterval({ installed: root.installed, state: root.vpnState, awaitingLogin: root.awaitingLogin,
      panelOpen: root.openPanels > 0, watching: root.watching })
    running: root.live
    repeat: true
    onTriggered: root.refresh()
  }

  Timer {
    id: loginTimer
    interval: root.loginWindowMs
  }

  Timer {
    id: errorTimer
    interval: 10000
    onTriggered: root.errorKey = ""
  }

  // A tunnel device event comes in a burst (added, up, addresses); read once
  // it settles.
  Timer {
    id: tunnelSettle
    interval: 400
    onTriggered: root.refresh()
  }

  // Restarts the device watch when `ip` exits or could not start.
  Timer {
    id: watchRetry
    interval: 30000
    onTriggered: if (root.live && root.installed) watchProc.running = true
  }

  onLiveChanged: if (live && installed) watchProc.running = true
  onInstalledChanged: {
    if (installed && live && !watchProc.running) watchProc.running = true
    else if (!installed) stopWatch()
  }

  Process {
    id: statusProc
    command: ["timeout", "4s", root.cliPath, "vpn", "status"]
    stdout: StdioCollector { id: statusOut; waitForEnd: true }
    property int lastCode: -1
    onExited: function(exitCode, _exitStatus) { statusProc.lastCode = exitCode }
    onRunningChanged: if (!running) Qt.callLater(function() { root.statusRead(statusProc.lastCode, statusOut.text) })
  }

  Process {
    id: disconnectProc
    command: ["timeout", "15s", root.cliPath, "vpn", "disconnect"]
    property int lastCode: -1
    onExited: function(exitCode, _exitStatus) { disconnectProc.lastCode = exitCode }
    onRunningChanged: if (!running) Qt.callLater(function() { root.disconnectEnded(disconnectProc.lastCode) })
  }

  Process {
    id: guiCheck
    command: ["test", "-x", root.guiPath]
    property int lastCode: -1
    onExited: function(exitCode, _exitStatus) { guiCheck.lastCode = exitCode }
    onRunningChanged: if (!running) Qt.callLater(function() { root.guiChecked(guiCheck.lastCode) })
  }

  Process {
    id: watchProc
    command: ["ip", "-o", "monitor", "link"]
    stdout: SplitParser {
      // A line still buffered when the watch was stopped reads nothing.
      onRead: function(line) { if (root.live && root.installed && Model.isTunnelEvent(line)) tunnelSettle.restart() }
    }
    onStarted: root.watching = true
    onRunningChanged: if (!running) {
      root.watching = false
      if (root.live && root.installed) watchRetry.restart()
    }
  }
}
