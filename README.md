# FortiClient VPN

An Omarchy bar widget for the FortiClient VPN. The icon is one shield symbol
in the theme's colors: the bar's foreground while the VPN is connected,
faded the way Omarchy's bar shows inactive indicators while it is not (or
its state is unknown), and fading in and out while it connects or
disconnects. The tooltip names the state. Left-click opens a small panel
with the state, the connection's details while connected, and one action:

- **Connect…** opens the FortiClient window, where you sign in (SAML
  included) and connect. The plugin never connects by itself.
- **Disconnect** disconnects with `forticlient-cli vpn disconnect` for the
  current user.

While connected, the panel lists what FortiClient's own window shows: the
VPN name, IP address, username, duration, bytes received and bytes sent. The
duration ticks every second while the panel is open; the other values follow
the status reads (every 5 s while a panel is open). Byte counts use
FortiClient's units (powers of 1024, written KB, MB, GB).

An action that fails (a disconnect that errors, times out or leaves the
tunnel up, or a missing FortiClient window program) shows the error in the
panel, or as a notification when no panel is open. Right-click does nothing,
so a stray click never drops the tunnel.

The widget hides itself when the FortiClient CLI is not installed.

## Requirements

- The FortiClient VPN package, which provides `/opt/forticlient/forticlient-cli`
  and `/opt/forticlient/gui/FortiClient`.
- `ip` from iproute2 for the tunnel device watch (optional: without it the
  plugin polls more often) and `timeout` from coreutils.

## Install

```bash
omarchy plugin add https://github.com/LTeCosta/omarchy-forticlient-vpn.git
omarchy plugin enable io.github.ltecosta.forticlient-vpn
omarchy bar put io.github.ltecosta.forticlient-vpn --section right
```

Update it with `omarchy plugin update io.github.ltecosta.forticlient-vpn`.

## Settings

| Key | Default | Meaning |
| --- | --- | --- |
| `showWhenDisconnected` | `true` | Keep the icon visible while the VPN is down, to connect from it. Off shows the widget only while the VPN is connected or changing. |

```bash
omarchy bar set io.github.ltecosta.forticlient-vpn showWhenDisconnected false --json
```

## Status detection

`forticlient-cli vpn status` is the source of truth. It answers in a few
milliseconds. Its first line gives the state (`Status: Connected`,
`Disconnected`, `Not connected`, `Not Running`, `Connecting` or
`Reconnecting`); anything else counts as unknown. While connected, the lines
after it give the details: `VPN name`, `Username`, `IP`, `Sent bytes`,
`Recv bytes` and `Duration` (`HH:MM:SS`). Each is validated on its own
(names as plain text without control characters, capped at 64 characters;
the IP as an IPv4 or IPv6 address; byte counts as non-negative integers; the
duration as hours, minutes and seconds), and one that is malformed is left
out. Other lines are ignored, and the output is read up to 4096 characters
and 32 lines. The details stay in the plugin's service and its panel. A CLI
that is missing
(`timeout` exits 126 or 127) hides the widget; one that runs longer than 4 s
leaves the state unknown.

What decides when to run it is kept cheap:

- **Tunnel device watch.** FortiClient brings an SSL VPN tunnel up as a
  network device named `fctvpn*` (its NetworkManager rule matches
  `interface-name:fctvpn*`). `ip -o monitor link` waits on netlink and prints
  a line only when a network device changes, so the plugin reads the status
  as soon as such a device appears, changes or goes away, without polling.
  Events for other devices are ignored. If `ip` exits, the watch restarts
  after 30 s.
- **Fallback poll.** An IPsec tunnel has no device of its own, and an event
  can be missed, so the status is also read every 60 s while the watch runs
  (every 15 s without it), every 5 s while a panel is open, every 4 s for
  three minutes after Connect… (while you sign in), every 2 s while
  FortiClient is connecting or a disconnect runs, and every 5 min while the
  CLI is missing. It is also read when the service starts, when a panel
  opens and after every action.

The service (`Service.qml`) runs the watch and the poll once for the whole
machine, however many monitors show the widget. Each monitor's widget binds
to it: through `bar.shell.serviceFor()` under the built-in bar and through
`ServiceLink.js` under a replacement bar. Until the service is there, the
widget shows the unknown state and offers no action.

## IPC

```bash
omarchy-shell io.github.ltecosta.forticlient-vpn status      # JSON state
omarchy-shell io.github.ltecosta.forticlient-vpn connect     # open the FortiClient window
omarchy-shell io.github.ltecosta.forticlient-vpn disconnect
omarchy-shell io.github.ltecosta.forticlient-vpn toggle      # the panel; also open, close
omarchy-shell io.github.ltecosta.forticlient-vpn refresh
```

`status` prints `state` (`connected`, `disconnected`, `busy`, `unknown` or
`missing`), `status` (as the CLI reported it), `installed`, `disconnecting`,
`canConnect`, `canDisconnect`, `error`, the catalog key of the last error
(empty after 10 s), and while connected `durationSeconds`, `sentBytes` and
`recvBytes` (null otherwise). It never includes the VPN name, the username or
the IP address. `connect` and
`disconnect` answer `opening FortiClient` or `disconnecting`, or
`unavailable: <state>` when the state does not allow them. `open`, `close`
and `toggle` act on the focused monitor's panel through
`omarchy-shell shell summon|hide|toggle`.

In the panel, Enter runs the offered action, `c` connects, `d` disconnects
and Escape closes it.

## Development

`scripts/check` validates the manifest and runs the Node tests
(`tests/*.test.js`, for `Model.js` and `ServiceLink.js`), the headless
Quickshell smoke test (`tests/service.smoke.sh`, against a fake FortiClient
CLI, window program and `ip`) and `qmllint`.

## License

MIT.
