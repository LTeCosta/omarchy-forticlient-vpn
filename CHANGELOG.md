# Changelog

## 1.0.0

- Show the FortiClient VPN state in the bar: connected, disconnected, connecting or disconnecting, and unknown; hide the widget when the FortiClient CLI is not installed.
- Connect… opens the FortiClient window for the login; Disconnect calls the FortiClient CLI. Errors show in the panel, or as a notification when no panel is open.
- Follow the state with a watch for FortiClient's tunnel device and a slow fallback poll, run once per machine by the plugin's service.
- Add the `status`, `connect`, `disconnect`, `refresh`, `open`, `close` and `toggle` IPC methods and the `showWhenDisconnected` setting.
