import QtQuick
import Quickshell
import Quickshell.Io
import qs.Commons

// Driver for service.smoke.sh: one Service and two bar widgets (two
// monitors). The left bar's shell hands out the service, as the built-in bar
// does; the right bar's shell answers null, as a replacement bar does, so that
// widget reaches the service through ServiceLink.js. A fake FortiClient CLI
// and window program, a fake `ip` whose monitor follows a file, and fake
// omarchy-shell and omarchy-notification-send are used. Prints
// "SMOKE ok - ..." or "SMOKE not ok - ..." per assertion and
// "SMOKE done <failures>" at the end.
ShellRoot {
  id: root

  readonly property string pluginId: "io.github.ltecosta.forticlient-vpn"
  readonly property string fakeDir: Quickshell.env("FAKE_DIR")
  readonly property string cliPath: Quickshell.env("SMOKE_CLI")
  readonly property string guiPath: Quickshell.env("SMOKE_GUI")

  property int failures: 0
  property int step: -1
  property string stepName: ""
  property var waiting: null
  property var waitDeadline: 0
  property var service: null
  property var previous: null

  Component {
    id: serviceComponent
    Service { }
  }

  Component {
    id: barComponent
    QtObject {
      property var target: null
      property QtObject shell: QtObject {
        property var lookup: null
        function serviceFor(id) { return lookup && id === root.pluginId ? lookup.target : null }
      }
      property color foreground: "white"
      property color barForeground: "white"
      property color urgent: "red"
      property string fontFamily: "sans-serif"
      property bool vertical: false
      property int barSize: 30
      property bool foregroundAnimationEnabled: false
      function showTooltip(_item, _text) {}
      function hideTooltip(_item) {}
      function switchPanelFrom(_item, _direction) { return false }
      Component.onCompleted: shell.lookup = this
    }
  }

  Component {
    id: panelComponent
    Panel { }
  }

  // The widgets' parent item: Qt counts an item with no parent item as
  // hidden once its own visibility changes, as a bar's row never is.
  Item { id: host }

  property var leftBar: barComponent.createObject(root, { target: null })
  property var replacementBar: barComponent.createObject(root, { target: null })
  property var left: null
  property var right: null

  // FortiClient's output while connected, with made-up values.
  readonly property string connectedOutput: "Status: Connected\n  VPN name: private-profile\n  Username: someone@example.invalid\n"
    + "  IP: 192.0.2.44\n  Sent bytes: 9857665\n  Recv bytes: 205836704\n  Duration: 06:39:47"

  // The text a widget's panel draws for a detail row, found through the
  // Repeater's delegates (objectName "detail:<key>", value "detailValue").
  function findItem(item, name) {
    if (!item) return null
    if (item.objectName === name) return item
    var children = item.children || []
    for (var i = 0; i < children.length; i++) {
      var found = findItem(children[i], name)
      if (found) return found
    }
    return null
  }

  function shownDetail(widget, key) {
    var value = findItem(findItem(widget, "detail:" + key), "detailValue")
    return value ? String(value.text) : ""
  }

  function clockSeconds(text) {
    var match = /^(\d+):(\d\d):(\d\d)$/.exec(text || "")
    return match ? Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) : -1
  }

  function newService() { return serviceComponent.createObject(root, { cliPath: root.cliPath, guiPath: root.guiPath }) }

  function check(condition, message) {
    if (!condition) failures++
    console.log("SMOKE " + (condition ? "ok" : "not ok") + " - " + stepName + ": " + message)
  }

  function ipc(method) {
    var answer = IpcRegistry.call(pluginId, method, [])
    return answer.ran ? answer.output : null
  }

  function statusIpc() {
    var text = ipc("status")
    try { return JSON.parse(text) } catch (error) { return {} }
  }

  function handlers() {
    return IpcRegistry.handlers.filter(function(handler) { return handler && handler.enabled && handler.target === root.pluginId }).length
  }

  function both(state) { return root.left.vpnState === state && root.right.vpnState === state }

  // then(output) after an argv command; one at a time.
  function exec(argv, then) {
    tool.then = then
    tool.command = argv
    tool.running = true
  }

  // Writes what the fake CLI reports from now on.
  function setStatus(text, then) { exec(["sh", "-c", "printf '%s\\n' \"$1\" > \"$2/status\"", "sh", text, root.fakeDir], then) }

  // Adds a line to what the fake `ip -o monitor link` prints.
  function linkEvent(line, then) { exec(["sh", "-c", "printf '%s\\n' \"$1\" >> \"$2/links\"", "sh", line, root.fakeDir], then) }

  function fakeFlag(name, on, then) {
    exec(["sh", "-c", on ? "touch \"$1/$2\"" : "rm -f \"$1/$2\"", "sh", root.fakeDir, name], then)
  }

  function calls(then) { exec(["sh", "-c", "sleep 0.3; cat \"$1\"", "sh", root.fakeDir + "/calls"], then) }

  function count(text, needle) { return text.split(needle).length - 1 }

  Process {
    id: tool
    property var then: null
    stdout: StdioCollector { id: toolOut; waitForEnd: true }
    onExited: function(_exitCode, _exitStatus) {
      var then = tool.then
      Qt.callLater(function() { if (then) then(toolOut.text) })
    }
  }

  // then() once predicate() holds; a check fails after `ms` otherwise.
  function waitFor(predicate, ms, what, then) {
    waitDeadline = Date.now() + ms
    waiting = { predicate: predicate, what: what, then: then }
  }

  // then() after `ms`, checking that predicate() held all along.
  function holds(predicate, ms, what, then) {
    var start = Date.now()
    waitDeadline = start + ms
    waiting = { predicate: function() {
      if (!predicate()) throw new Error("broke")
      return Date.now() >= start + ms
    }, what: what, then: then, strict: true }
  }

  Timer {
    interval: 25
    running: root.waiting !== null
    repeat: true
    onTriggered: {
      var wait = root.waiting
      var held = false
      var broke = false
      try { held = wait.predicate() } catch (error) { broke = true }
      if (held) { root.waiting = null; wait.then(); return }
      if (!broke && Date.now() < root.waitDeadline + 200) return
      root.waiting = null
      root.check(false, (wait.strict ? "did not hold: " : "timed out waiting for ") + wait.what)
      root.next()
    }
  }

  Timer {
    interval: 90000
    running: true
    onTriggered: { root.check(false, "the run timed out"); console.log("SMOKE done " + root.failures); Qt.quit() }
  }

  Component.onCompleted: Qt.callLater(next)

  function next() {
    step++
    if (step >= steps.length) { console.log("SMOKE done " + failures); Qt.quit(); return }
    stepName = steps[step].name
    steps[step].run()
  }

  property var steps: [
    { name: "start", run: function() {
      root.service = root.newService()
      root.check(root.ipc("status") !== null, "IPC answers as soon as the service is built")
      root.leftBar.target = root.service
      root.left = panelComponent.createObject(host, { bar: root.leftBar })
      root.right = panelComponent.createObject(host, { bar: root.replacementBar })
      var svc = root.service
      root.waitFor(function() { return svc.status === "disconnected" && svc.watching }, 5000,
        "the service to read the status and start the watch", function() {
          root.check(root.left.shellService === svc && root.left.service === svc, "the left widget gets the service from its bar's shell")
          root.check(root.right.shellService === null && root.right.service === svc,
            "the widget under a replacement bar gets it through ServiceLink")
          root.check(root.both("disconnected") && root.left.visible && root.right.visible, "both widgets show disconnected")
          root.check(root.left.canConnect && !root.left.canDisconnect, "Connect… is offered, Disconnect is not")
          root.check(root.handlers() === 1, "one IPC handler for the plugin (" + root.handlers() + ")")
          var state = root.statusIpc()
          root.check(state.state === "disconnected" && state.installed === true && state.canConnect === true,
            "status answers over IPC (" + JSON.stringify(state) + ")")
          root.check(Object.keys(svc.panels).length === 2 && svc.openPanels === 0, "both widgets reported their panel, none open")
          root.next()
        })
    } },

    { name: "a tunnel device appears", run: function() {
      root.setStatus(root.connectedOutput, function() {
        root.linkEvent("9: fctvpn0: <POINTOPOINT,MULTICAST,NOARP,UP,LOWER_UP> mtu 1500 qdisc fq_codel state UNKNOWN", function() {
          root.waitFor(function() { return root.both("connected") }, 3000, "the event to bring a status read", function() {
            root.check(root.left.canDisconnect && !root.left.canConnect, "Disconnect is offered, Connect… is not")
            var details = root.service.details
            root.check(details && details.name === "private-profile" && details.user === "someone@example.invalid"
              && details.ip === "192.0.2.44" && details.recvBytes === 205836704 && details.durationSeconds === 23987,
              "the service keeps the connection's details")
            var text = root.ipc("status") || ""
            var state = {}
            try { state = JSON.parse(text) } catch (error) {}
            root.check(text.indexOf("private-profile") < 0 && text.indexOf("someone") < 0 && text.indexOf("192.0.2.44") < 0,
              "the VPN name, user and IP never leave over IPC")
            root.check(state.sentBytes === 9857665 && state.recvBytes === 205836704 && state.durationSeconds >= 23987,
              "status reports the duration and byte counts (" + text + ")")
            root.next()
          })
        })
      })
    } },

    { name: "connection details", run: function() {
      root.right.open()
      var rows = root.right.detailRows
      root.check(rows.length === 6 && root.left.detailRows.length === 6, "both widgets list six details")
      var shown = rows.map(function(row) { return root.right.detailText(row) })
      root.check(shown[0] === "private-profile" && shown[1] === "192.0.2.44" && shown[2] === "someone@example.invalid"
        && shown[4] === "196.3 MB" && shown[5] === "9.4 MB", "the panel shows them as FortiClient does (" + shown.join(" | ") + ")")
      // What the panel draws: the Repeater delegate's value text.
      var first = root.shownDetail(root.right, "detail.duration")
      var seconds = root.clockSeconds(first)
      root.check(seconds >= 23987 && seconds <= 23987 + 60, "the duration starts from the read (" + first + ")")
      root.check(root.shownDetail(root.right, "detail.received") === "196.3 MB", "the panel draws the byte count")
      root.waitFor(function() { return root.clockSeconds(root.shownDetail(root.right, "detail.duration")) > seconds }, 2500,
        "the duration to tick", function() {
          root.check(true, "the drawn duration ticks while the panel is open (" + root.shownDetail(root.right, "detail.duration") + ")")
          root.right.close()
          root.next()
        })
    } },

    { name: "other devices", run: function() {
      root.setStatus("Status: Disconnected", function() {
        root.linkEvent("3: wlan0: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 qdisc noqueue state UP", function() {
          root.holds(function() { return root.both("connected") }, 1500, "the status while another device changes", function() {
            root.check(true, "an event for another device reads nothing")
            root.setStatus("Status: Connected", function() { root.next() })
          })
        })
      })
    } },

    { name: "disconnect from a panel", run: function() {
      var svc = root.service
      root.right.open()
      root.check(svc.openPanels === 1, "the service counts the open panel")
      root.right.disconnectVpn()
      root.check(root.left.vpnState === "busy" && root.right.vpnState === "busy" && root.right.disconnecting,
        "both widgets show the disconnect under way")
      Style.reduceMotion = true
      root.check(!root.right.motion && root.right.iconAlpha === 0.7 && root.right.heroIconColor.a < 0.75
        && root.right.heroIconColor.a > 0.65, "with animations off, busy holds a steady level (" + root.right.iconAlpha + ")")
      Style.reduceMotion = false
      root.waitFor(function() { return root.both("disconnected") && !svc.disconnecting }, 5000, "the disconnect to finish", function() {
        root.check(svc.errorKey === "", "no error")
        root.check(svc.details === null && root.right.detailRows.length === 0 && root.left.detailRows.length === 0,
          "the details go with the connection")
        root.right.close()
        root.calls(function(text) {
          root.check(text.indexOf("cli vpn disconnect") >= 0, "the CLI was asked to disconnect")
          root.check(root.count(text, "notify ") === 0, "no notification")
          root.next()
        })
      })
    } },

    { name: "a failed disconnect from IPC", run: function() {
      var svc = root.service
      root.fakeFlag("disconnect-fails", true, function() {
        root.setStatus("Status: Connected", function() {
          root.linkEvent("9: fctvpn0: <POINTOPOINT,UP,LOWER_UP> mtu 1500", function() {
            root.waitFor(function() { return root.both("connected") }, 3000, "the tunnel to show", function() {
              var answer = root.ipc("disconnect")
              root.check(answer === "disconnecting", "IPC disconnect starts it (" + answer + ")")
              root.waitFor(function() { return svc.errorKey !== "" && !svc.disconnecting }, 5000, "the error", function() {
                root.check(svc.errorKey === "error.disconnectFailed" && root.right.errorText === "Could not disconnect the VPN",
                  "the error reaches the widgets (" + root.right.errorText + ")")
                root.check(root.both("connected"), "the VPN still shows connected")
                root.check(root.statusIpc().error === "error.disconnectFailed", "status reports the error")
                root.calls(function(text) {
                  root.check(root.count(text, "notify ") === 1 && text.indexOf("Could not disconnect the VPN") >= 0,
                    "with no panel open, a notification tells it")
                  root.next()
                })
              })
            })
          })
        })
      })
    } },

    { name: "a disconnect that leaves the tunnel up", run: function() {
      var svc = root.service
      root.fakeFlag("disconnect-fails", false, function() {
        root.fakeFlag("disconnect-stuck", true, function() {
          root.left.open()
          root.left.disconnectVpn()
          root.check(svc.errorKey === "", "a new action clears the last error")
          root.waitFor(function() { return svc.errorKey !== "" && !svc.disconnecting }, 5000, "the error", function() {
            root.check(svc.errorKey === "error.stillConnected", "the tunnel still up is an error (" + svc.errorKey + ")")
            root.left.close()
            root.calls(function(text) {
              root.check(root.count(text, "notify ") === 1, "with a panel open, the error shows there only")
              root.fakeFlag("disconnect-stuck", false, function() {
                // FortiClient tears the tunnel down a moment after its CLI returned.
                root.setStatus("Status: Disconnected", function() {
                  root.linkEvent("Deleted 9: fctvpn0: <POINTOPOINT,MULTICAST,NOARP> mtu 1500", function() {
                    root.waitFor(function() { return root.both("disconnected") && svc.errorKey === "" }, 3000,
                      "the error to clear once the tunnel is down", function() {
                        root.check(root.left.errorText === "", "the panel no longer says the VPN is still connected")
                        root.next()
                      })
                  })
                })
              })
            })
          })
        })
      })
    } },

    { name: "refused actions", run: function() {
      root.setStatus("Status: Connected", function() {
        root.service.refresh()
        root.waitFor(function() { return root.both("connected") }, 3000, "the connected state", function() {
          var answer = root.ipc("connect")
          root.check(answer === "unavailable: connected", "IPC connect while connected is refused (" + answer + ")")
          root.next()
        })
      })
    } },

    { name: "refused disconnect", run: function() {
      var answer = ""
      root.setStatus("Status: Disconnected", function() {
        root.service.refresh()
        root.waitFor(function() { return root.both("disconnected") }, 3000, "the disconnected state", function() {
          answer = root.ipc("disconnect")
          root.check(answer === "unavailable: disconnected", "IPC disconnect while disconnected is refused (" + answer + ")")
          root.next()
        })
      })
    } },

    { name: "connect", run: function() {
      var svc = root.service
      root.right.open()
      root.right.connectVpn()
      root.waitFor(function() { return svc.awaitingLogin }, 3000, "the login window", function() {
        root.check(root.right.hintText === "Sign in in the FortiClient window.", "the panel asks to sign in")
        root.right.close()
        root.calls(function(text) {
          root.check(root.count(text, "gui ") === 1, "the FortiClient window program was started once")
          root.setStatus("Status: Connecting", function() {
            svc.refresh()
            root.waitFor(function() { return root.both("busy") }, 3000, "the connecting state", function() {
              root.check(!root.left.canConnect && !root.left.canDisconnect, "no action while connecting")
              root.setStatus("Status: Connected", function() {
                root.waitFor(function() { return root.both("connected") && !svc.awaitingLogin }, 5000,
                  "the busy poll to see the tunnel", function() {
                    root.check(true, "the closer poll follows the login to the end")
                    root.next()
                  })
              })
            })
          })
        })
      })
    } },

    { name: "no FortiClient window", run: function() {
      var svc = root.service
      root.setStatus("Status: Disconnected", function() {
        svc.refresh()
        root.waitFor(function() { return root.both("disconnected") }, 3000, "the disconnected state", function() {
          svc.guiPath = root.fakeDir + "/no-such-gui"
          root.right.open()
          root.right.connectVpn()
          root.waitFor(function() { return svc.errorKey !== "" }, 3000, "the error", function() {
            root.check(svc.errorKey === "error.guiMissing" && !svc.awaitingLogin, "a missing window program is an error")
            root.right.close()
            svc.guiPath = root.guiPath
            root.next()
          })
        })
      })
    } },

    { name: "no FortiClient CLI", run: function() {
      var svc = root.service
      svc.cliPath = root.fakeDir + "/no-such-cli"
      svc.refresh()
      root.waitFor(function() { return !svc.installed && !svc.watching }, 3000, "the CLI to count as missing", function() {
        root.check(root.both("missing") && !root.left.visible && !root.right.visible, "both widgets hide")
        var state = root.statusIpc()
        root.check(state.installed === false && state.state === "missing", "status reports it (" + JSON.stringify(state) + ")")
        svc.cliPath = root.cliPath
        svc.refresh()
        root.waitFor(function() { return svc.installed && svc.watching && root.both("disconnected") }, 3000,
          "the CLI to come back", function() {
            root.check(root.left.visible && root.right.visible, "the widgets show again and the watch restarts")
            root.next()
          })
      })
    } },

    { name: "IPC routing", run: function() {
      root.ipc("open"); root.ipc("close"); root.ipc("toggle")
      root.check(root.right.opened === false && root.left.opened === false, "no widget opens itself from IPC")
      root.calls(function(text) {
        root.check(text.indexOf("shell summon " + root.pluginId) >= 0 && text.indexOf("shell hide " + root.pluginId) >= 0
          && text.indexOf("shell toggle " + root.pluginId) >= 0, "panel actions go to the focused monitor through the shell")
        root.next()
      })
    } },

    { name: "an overlapping reload", run: function() {
      var first = root.service
      root.calls(function(before) {
        var notices = root.count(before, "notify ")
        root.setStatus("Status: Connected", function() {
          first.refresh()
          root.waitFor(function() { return first.vpnState === "connected" }, 3000, "the connected state", function() {
            root.fakeFlag("disconnect-slow", true, function() { root.fakeFlag("status-slow", true, function() {
              // A slow status read and a slow disconnect are both in flight when
              // the new service takes over; the read ends after the disconnect
              // wrote a disconnected status.
              first.refresh()
              first.disconnectVpn()
              root.check(first.disconnecting, "the first service starts a slow disconnect")
              // The reloaded plugin's service comes up before the old one is destroyed.
              var second = root.newService()
              root.service = second
              root.leftBar.target = second
              root.check(!first.live && second.live, "the new service is the live one")
              root.check(!first.disconnecting, "the superseded service lets go of its disconnect")
              root.check(root.handlers() === 1 && root.ipc("status") !== null, "one enabled IPC handler, answering at once")
              var targets = IpcRegistry.handlers.filter(function(h) { return h && h.target === root.pluginId }).length
              root.check(targets === 1, "the superseded service leaves its IPC target empty (" + targets + ")")
              root.waitFor(function() { return !first.watching && second.watching }, 3000, "the old watch to stop", function() {
                root.exec(["sh", "-c", "sleep 0.3; pgrep -cf \"^tail -n \\+1 -f $1\"", "sh", root.fakeDir + "/links"], function(count) {
                  root.check(count.trim() === "1", "one ip monitor runs, the new service's (" + count.trim() + ")")
                  // The slow disconnect ends (writing a disconnected status) while
                  // the old service is still alive.
                  root.holds(function() {
                    return !first.disconnecting && first.disconnectCode === null && first.errorKey === ""
                      && first.status === "connected"
                  }, 2500, "the superseded service ignoring its disconnect's end and its last read", function() {
                    root.fakeFlag("status-slow", false, function() {
                      root.linkEvent("Deleted 9: fctvpn0: <POINTOPOINT> mtu 1500", function() {
                        root.waitFor(function() { return second.vpnState === "disconnected" && root.both("disconnected") }, 3000,
                          "the new service to see the tunnel down", function() {
                            root.check(second.errorKey === "" && first.errorKey === "", "no error from either service")
                            root.calls(function(after) {
                              root.check(root.count(after, "notify ") === notices, "no notification from the superseded service")
                              root.fakeFlag("disconnect-slow", false, function() {
                                first.destroy()
                                root.waitFor(function() { return root.handlers() === 1 && root.right.service === second }, 3000,
                                  "the widgets to stay with the new service", function() {
                                    root.check(root.ipc("status") !== null, "IPC still answers after the old service is gone")
                                    root.next()
                                  })
                              })
                            })
                          })
                      })
                    })
                    })
                })
              })
            }) })
          })
        })
      })
    } },

    { name: "a reloaded service", run: function() {
      root.previous = root.service
      root.service = root.newService()
      var svc = root.service
      root.leftBar.target = svc
      root.previous.destroy()
      root.waitFor(function() {
        return root.left.service === svc && root.right.service === svc && svc.status === "disconnected"
          && svc.watching && root.handlers() === 1
      }, 5000, "both widgets to follow the new service", function() {
        root.check(Object.keys(svc.panels).length === 2, "both widgets reported to the new service")
        root.next()
      })
    } },

    { name: "the service gone", run: function() {
      root.leftBar.target = null
      root.service.destroy()
      root.service = null
      root.waitFor(function() { return root.left.service === null && root.right.service === null }, 3000,
        "both widgets to let go", function() {
          root.check(root.both("unknown") && !root.left.canConnect && !root.right.canDisconnect,
            "both widgets show the neutral state and offer nothing")
          root.check(root.right.hintText === "Waiting for the plugin service…", "the panel says why")
          root.check(root.handlers() === 0, "no IPC handler is left")
          root.next()
        })
    } }
  ]
}
