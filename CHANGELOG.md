# Changelog

## 1.1.0

- Show the connection's details in the panel while connected: VPN name, IP address, username, duration (ticking every second), bytes received and bytes sent, so the FortiClient window is no longer needed to see them.
- Draw the bar icon as one shield symbol in the theme's colors: the bar's foreground while connected, faded while not connected or unknown, fading in and out while connecting or disconnecting. The panel uses theme colors only, and its secondary text fades instead of darkening, which keeps it readable in light themes.
- Add `durationSeconds`, `sentBytes` and `recvBytes` to the `status` IPC answer; the VPN name, username and IP address stay out of it.

## 1.0.0

- Show the FortiClient VPN state in the bar: connected, disconnected, connecting or disconnecting, and unknown; hide the widget when the FortiClient CLI is not installed.
- Connect… opens the FortiClient window for the login; Disconnect calls the FortiClient CLI. Errors show in the panel, or as a notification when no panel is open.
- Follow the state with a watch for FortiClient's tunnel device and a slow fallback poll, run once per machine by the plugin's service.
- Add the `status`, `connect`, `disconnect`, `refresh`, `open`, `close` and `toggle` IPC methods and the `showWhenDisconnected` setting.
