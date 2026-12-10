import QtQuick
import qs.Commons
import qs.Commons as Commons
import qs.Ui
import "Model.js" as Model
import "ServiceLink.js" as ServiceLink

// FortiClient VPN bar widget, one per monitor. The VPN state, the actions
// and the IPC target belong to the plugin's service (Service.qml); this
// widget shows the state on the bar and in a small keyboard panel, and hands
// Connect… and Disconnect back to the service.
Panel {
  id: root
  moduleName: "io.github.ltecosta.forticlient-vpn"
  manageIpc: false

  // Previews only (offscreen renders): `preview` names a made-up state the
  // widget shows in place of the service's (connected, disconnected, busy,
  // unknown, missing, error); `previewOpen` shows the panel without opening it.
  property string preview: ""
  property bool previewOpen: false

  // The shell's answer under the built-in bar; under a replacement bar, whose
  // shell has no plugin services, the service ServiceLink.js holds.
  readonly property var shellService: bar && bar.shell && typeof bar.shell.serviceFor === "function"
    ? bar.shell.serviceFor(moduleName) : null
  property var linkedService: null
  readonly property var liveService: shellService ? shellService : linkedService
  readonly property var service: preview !== "" ? previewService(preview) : liveService
  // Kept so the same function can be unsubscribed.
  property var serviceListener: null
  // Identifies this widget's panel in the service's count of open panels.
  readonly property string instanceKey: String(Math.random()).slice(2) + "-" + Date.now()

  // Until the service is there, a neutral unknown state that offers nothing.
  readonly property bool ready: service !== null
  readonly property string vpnState: service && service.vpnState ? String(service.vpnState) : "unknown"
  readonly property bool disconnecting: !!(service && service.disconnecting)
  readonly property bool canConnect: !!(service && service.canConnect)
  readonly property bool canDisconnect: !!(service && service.canDisconnect)
  readonly property bool awaitingLogin: !!(service && service.awaitingLogin)
  readonly property string errorText: service && service.errorText ? String(service.errorText) : ""
  readonly property var details: service && service.details && vpnState === "connected" ? service.details : null
  readonly property real detailsAt: service ? Number(service.detailsAt) || 0 : 0
  readonly property var detailRows: Model.detailRows(details)
  // The panel's clock, ticking each second while it shows a duration.
  property real nowMs: Date.now()

  readonly property bool panelOpen: opened || previewOpen
  // A host that hides its widgets until hovered reads this to keep the
  // widget showing while the VPN is up or changing.
  readonly property bool active: vpnState === "connected" || vpnState === "busy"
  readonly property bool showWhenDisconnected: setting("showWhenDisconnected", true) !== false
  readonly property color foreground: bar ? bar.foreground : Commons.Color.foreground
  readonly property color urgent: bar ? bar.urgent : Commons.Color.urgent
  // Secondary text: the foreground faded toward the panel's background, so it
  // reads as secondary in light themes as well as dark ones.
  readonly property color dim: Commons.Util.alpha(foreground, 0.6)
  readonly property color barForeground: bar ? bar.barForeground : Commons.Color.foreground
  readonly property string fontFamily: bar ? bar.fontFamily : Style.font.family
  readonly property string glyph: Model.glyph()
  // One symbol in the theme's colors: the bar's foreground while connected,
  // dimmed as Omarchy's bar shows inactive indicators (WidgetButton.dimmed)
  // otherwise, and a slow fade of the foreground while connecting or
  // disconnecting. Fading rather than darkening keeps it right in light
  // themes too.
  readonly property string iconTone: Model.iconTone(vpnState)
  property real pulse: 1
  // Animations off: busy holds a steady level instead of the fade.
  readonly property bool motion: Style.duration(700) > 0
  readonly property real iconAlpha: Model.iconAlpha(iconTone, motion, pulse)
  // The bar fades "dim" itself (WidgetButton.dimmed); the other tones fade the color.
  readonly property color barIconColor: iconTone === "dim" ? barForeground : Commons.Util.alpha(barForeground, iconAlpha)
  readonly property color heroIconColor: Commons.Util.alpha(foreground, iconAlpha)
  readonly property string stateText: strings.t(Model.stateKey(vpnState, disconnecting))
  readonly property string hintText: !ready ? strings.t("hint.service")
    : (awaitingLogin && vpnState !== "connected" ? strings.t("hint.login") : "")

  Translations { id: strings; directory: Qt.resolvedUrl("i18n") }

  function detailText(row) {
    if (row.kind === "duration") return Model.formatDuration(Model.durationNow(row.value, detailsAt, nowMs))
    if (row.kind === "bytes") {
      const size = Model.byteSize(row.value)
      return size ? Commons.I18n.formatNumber(size.amount, size.decimals) + " " + size.unit : ""
    }
    return String(row.value)
  }

  function previewService(name) {
    var states = {
      connected: { installed: true, status: "connected", disconnecting: false, errorKey: "" },
      disconnected: { installed: true, status: "disconnected", disconnecting: false, errorKey: "" },
      busy: { installed: true, status: "connected", disconnecting: true, errorKey: "" },
      unknown: { installed: true, status: "unknown", disconnecting: false, errorKey: "" },
      missing: { installed: false, status: "unknown", disconnecting: false, errorKey: "" },
      error: { installed: true, status: "connected", disconnecting: false, errorKey: "error.stillConnected" }
    }
    var s = states.hasOwnProperty(name) ? states[name] : states.unknown
    var shown = Model.displayState(s.installed, s.status, s.disconnecting)
    // Made-up values, for the look of the details only.
    var sample = Model.vpnDetails("Status: Connected\n  VPN name: Example VPN\n  Username: jane.doe\n  IP: 10.0.0.12\n"
      + "  Sent bytes: 9857665\n  Recv bytes: 205836704\n  Duration: 06:39:47\n")
    return {
      vpnState: shown, disconnecting: s.disconnecting, awaitingLogin: false,
      details: s.status === "connected" ? sample : null, detailsAt: Date.now(),
      canConnect: Model.canConnect(shown), canDisconnect: Model.canDisconnect(shown),
      errorText: s.errorKey !== "" ? strings.t(s.errorKey) : "",
      openLogin: function() { return false }, disconnectVpn: function() { return false },
      refresh: function() {}, reportPanel: function() {}, forgetPanel: function() {}
    }
  }

  function reportPanel() { if (liveService) liveService.reportPanel(instanceKey, opened) }

  function connectVpn() { if (canConnect && service) service.openLogin() }

  function disconnectVpn() { if (canDisconnect && service) service.disconnectVpn() }

  function primaryAction() {
    if (canDisconnect) disconnectVpn()
    else if (canConnect) connectVpn()
  }

  visible: Model.widgetVisible(vpnState, showWhenDisconnected, panelOpen)
  implicitWidth: button.implicitWidth
  implicitHeight: button.implicitHeight

  onOpenedChanged: {
    nowMs = Date.now()
    reportPanel()
  }
  onDetailsAtChanged: nowMs = Date.now()
  onLiveServiceChanged: reportPanel()
  Component.onCompleted: {
    serviceListener = function(next) { root.linkedService = next }
    ServiceLink.subscribe(serviceListener)
    linkedService = ServiceLink.current()
  }
  Component.onDestruction: {
    ServiceLink.unsubscribe(serviceListener)
    if (liveService) liveService.forgetPanel(instanceKey)
  }

  Timer {
    interval: 1000
    repeat: true
    running: root.panelOpen && root.details !== null && root.details.durationSeconds !== null
    onTriggered: root.nowMs = Date.now()
  }

  // The fade while connecting or disconnecting; none with animations off.
  SequentialAnimation {
    running: root.iconTone === "pulse" && root.visible && root.motion
    loops: Animation.Infinite
    onRunningChanged: if (!running) root.pulse = 1
    NumberAnimation { target: root; property: "pulse"; to: 0.4; duration: Style.duration(700); easing.type: Easing.OutCubic }
    NumberAnimation { target: root; property: "pulse"; to: 1; duration: Style.duration(700); easing.type: Easing.OutCubic }
  }

  BarIconButton {
    id: button
    anchors.fill: parent
    bar: root.bar
    text: root.glyph
    foreground: root.barIconColor
    dimmed: root.iconTone === "dim"
    tooltipText: strings.t("tooltip").arg(root.stateText)
    // Only a left click acts, so only it gives press feedback.
    pressFeedbackButtons: Qt.LeftButton
    onPressed: function(buttonCode) { if (buttonCode === Qt.LeftButton) root.toggle() }
  }

  KeyboardPanel {
    id: panel
    anchorItem: button
    owner: root
    bar: root.bar
    open: root.panelOpen
    focusTarget: keyCatcher
    contentWidth: panel.fittedContentWidth(Style.space(300))
    contentHeight: panel.fittedContentHeight(body.implicitHeight)

    PanelKeyCatcher {
      id: keyCatcher
      anchors.fill: parent
      onActivateRequested: function(_modifiers) { root.primaryAction() }
      onCloseRequested: root.close()
      onTabRequested: function(direction) { root.switchPanel(direction) }
      onTextKey: function(value, modifiers) {
        const action = Model.keyAction(value, modifiers)
        if (action === "connect") root.connectVpn()
        else if (action === "disconnect") root.disconnectVpn()
      }

      Column {
        id: body
        width: parent.width
        spacing: Style.space(10)

        PanelHero {
          width: parent.width
          title: strings.t("title")
          meta: root.stateText
          foreground: root.foreground
          fontFamily: root.fontFamily
          iconComponent: Component {
            Text {
              textFormat: Text.PlainText
              text: root.glyph
              color: root.heroIconColor
              font.family: root.fontFamily
              font.pixelSize: Style.font.display
            }
          }
        }

        Text {
          textFormat: Text.PlainText
          visible: text !== ""
          width: parent.width
          text: root.errorText !== "" ? root.errorText : root.hintText
          color: root.errorText !== "" ? root.urgent : root.dim
          font.family: root.fontFamily
          font.pixelSize: Style.font.bodySmall
          wrapMode: Text.WordWrap
        }

        // The connection, as FortiClient's own window lists it.
        Column {
          id: detailList
          visible: root.detailRows.length > 0
          width: parent.width
          spacing: Style.space(4)

          PanelSeparator { foreground: root.foreground }

          Repeater {
            model: root.detailRows
            delegate: Item {
              id: detailRow
              required property var modelData
              objectName: "detail:" + modelData.key
              width: detailList.width
              implicitHeight: Math.max(label.implicitHeight, valueText.implicitHeight)

              Text {
                id: label
                anchors.left: parent.left
                anchors.verticalCenter: parent.verticalCenter
                width: Math.min(implicitWidth, parent.width * 0.45)
                textFormat: Text.PlainText
                text: strings.t(detailRow.modelData.key)
                color: root.dim
                font.family: root.fontFamily
                font.pixelSize: Style.font.bodySmall
                elide: Text.ElideRight
              }
              Text {
                id: valueText
                objectName: "detailValue"
                anchors.right: parent.right
                anchors.verticalCenter: parent.verticalCenter
                width: Math.max(0, Math.min(implicitWidth, parent.width - label.width - Style.space(12)))
                horizontalAlignment: Text.AlignRight
                textFormat: Text.PlainText
                text: root.detailText(detailRow.modelData)
                color: root.foreground
                font.family: root.fontFamily
                font.pixelSize: Style.font.bodySmall
                elide: Text.ElideRight
              }
            }
          }

          PanelSeparator { foreground: root.foreground }
        }

        Button {
          id: action
          visible: root.vpnState !== "missing"
          width: parent.width
          readonly property bool available: root.canConnect || root.canDisconnect
          enabled: available
          // The kit's Button looks the same disabled; dim it so it reads as unavailable.
          opacity: available ? 1 : 0.45
          bordered: true
          hasCursor: available
          text: root.canDisconnect ? strings.t("action.disconnect")
            : (root.vpnState === "busy" ? root.stateText : strings.t("action.connect"))
          foreground: root.foreground
          fontFamily: root.fontFamily
          onClicked: root.primaryAction()
        }
      }
    }
  }
}
