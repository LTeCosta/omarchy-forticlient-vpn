#!/usr/bin/env bash
# Smoke test of Service.qml and Panel.qml in a headless Quickshell: one
# service and two bar widgets (two monitors) built on the installed Omarchy
# shell kit, with a stand-in KeyboardPanel and stand-in bars, one of whose
# shells has no plugin services (a replacement bar). It checks that both
# widgets bind to the one service and IPC answers at once, that a tunnel device event brings a status
# read and another device's does not, disconnect (working, failing, leaving
# the tunnel up) with its errors inline or as a notification, Connect… and
# the closer poll during a login, a missing window program and CLI, the
# routing of panel IPC through the shell, a reload whose new service comes
# up before the old one goes (one watch, one IPC target, the old service
# dropping its disconnect quietly), a reloaded service and the neutral
# state once it is gone.
#
# Everything runs in a temporary home against fakes: a FortiClient CLI that
# reports a status from a file, a FortiClient window program that only logs,
# an `ip` whose monitor prints the lines added to a file, and
# omarchy-shell and omarchy-notification-send that log. The real FortiClient,
# the live shell and Hyprland are never touched. Skips itself when qs or the
# shell kit is missing.
set -uo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
plugin=$(dirname "$here")
kit=${OMARCHY_SHELL_DIR:-/usr/share/omarchy/shell}

if ! command -v qs >/dev/null; then
  echo "service.smoke.sh: skipped: qs not installed"
  exit 0
fi
if [[ ! -d $kit/Ui || ! -d $kit/Commons ]]; then
  echo "service.smoke.sh: skipped: no Omarchy shell kit at $kit"
  exit 0
fi

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
config="$tmp/config"
fake="$tmp/fake"
mkdir -p "$config/Ui" "$tmp/bin" "$fake" "$tmp/home" "$tmp/run"
chmod 700 "$tmp/run"
cp "$plugin"/*.qml "$plugin"/*.js "$plugin/manifest.json" "$config/"
cp -r "$plugin/i18n" "$config/i18n"
cp "$here/smoke/shell.qml" "$config/shell.qml"
ln -s "$kit/Commons" "$config/Commons"
for file in "$kit"/Ui/*; do
  [[ ${file##*/} == KeyboardPanel.qml ]] || ln -s "$file" "$config/Ui/"
done
cp "$here/smoke/KeyboardPanel.qml" "$config/Ui/KeyboardPanel.qml"

# The fake CLI prints the status file. Disconnect writes a disconnected
# status, unless disconnect-fails (exit 1) or disconnect-stuck (exit 0, the
# tunnel stays up) exists; disconnect-slow makes it take a second, and
# status-slow makes a status read take a second and a half.
cat > "$fake/forticlient-cli" <<'SCRIPT'
#!/usr/bin/env bash
dir=$(dirname "$0")
printf 'cli %s\n' "$*" >> "$dir/calls"
case "$*" in
  "vpn status")
    [[ -e $dir/status-slow ]] && sleep 1.5
    cat "$dir/status" ;;
  "vpn disconnect")
    [[ -e $dir/disconnect-slow ]] && sleep 1
    [[ -e $dir/disconnect-fails ]] && { echo "error: failed" >&2; exit 1; }
    [[ -e $dir/disconnect-stuck ]] && exit 0
    printf 'Status: Disconnected\n' > "$dir/status" ;;
  *) exit 2 ;;
esac
SCRIPT
cat > "$fake/FortiClient" <<'SCRIPT'
#!/usr/bin/env bash
printf 'gui start\n' >> "$(dirname "$0")/calls"
SCRIPT
cat > "$tmp/bin/ip" <<'SCRIPT'
#!/usr/bin/env bash
printf 'ip %s\n' "$*" >> "${FAKE_DIR:?}/calls"
[[ $* == "-o monitor link" ]] || exit 1
exec tail -n +1 -f "$FAKE_DIR/links"
SCRIPT
cat > "$tmp/bin/omarchy-shell" <<'SCRIPT'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "${FAKE_DIR:?}/calls"
SCRIPT
cat > "$tmp/bin/omarchy-notification-send" <<'SCRIPT'
#!/usr/bin/env bash
printf 'notify %s\n' "$*" >> "${FAKE_DIR:?}/calls"
SCRIPT
chmod 755 "$fake/forticlient-cli" "$fake/FortiClient" "$tmp/bin/ip" "$tmp/bin/omarchy-shell" "$tmp/bin/omarchy-notification-send"
: > "$fake/calls"
: > "$fake/links"
printf 'Status: Disconnected\n' > "$fake/status"

output=$(cd "$tmp" && env -u HYPRLAND_INSTANCE_SIGNATURE -u WAYLAND_DISPLAY -u DISPLAY -u QT_QPA_PLATFORMTHEME -u QT_IM_MODULE \
  HOME="$tmp/home" XDG_RUNTIME_DIR="$tmp/run" XDG_STATE_HOME="$tmp/home/.local/state" XDG_CONFIG_HOME="$tmp/home/.config" \
  XDG_CACHE_HOME="$tmp/home/.cache" XDG_DATA_HOME="$tmp/home/.local/share" LANG=C.UTF-8 LANGUAGE= LC_ALL= \
  PATH="$tmp/bin:$PATH" FAKE_DIR="$fake" SMOKE_CLI="$fake/forticlient-cli" SMOKE_GUI="$fake/FortiClient" \
  QT_QPA_PLATFORM=offscreen NO_COLOR=1 \
  timeout 120 qs -p "$config/shell.qml" 2>&1)
status=$?

results=$(printf '%s\n' "$output" | sed 's/\x1b\[[0-9;]*m//g' | grep -o 'SMOKE .*' | sed 's/^SMOKE //')
printf '%s\n' "$results" | grep -v '^done ' | sed 's/^/service.smoke.sh: /'
done_line=$(printf '%s\n' "$results" | grep '^done ' | tail -n 1)
checks=$(printf '%s\n' "$results" | grep -c '^ok')
if [[ $done_line != "done 0" ]] || printf '%s\n' "$results" | grep -q '^not ok'; then
  echo "service.smoke.sh: FAILED (qs exit $status${done_line:+, $done_line})" >&2
  [[ -z $done_line ]] && printf '%s\n' "$output" | tail -n 40 >&2
  exit 1
fi
# The plugin's own QML must run without warnings. The theme's colours do not
# resolve in the headless run (the live shell assigns them), so those are not
# counted.
warnings=$(printf '%s\n' "$output" | sed 's/\x1b\[[0-9;]*m//g' | grep -E 'WARN|ERROR' \
  | grep -E '@(Service|Panel)\.qml\[' | grep -v 'Unable to assign \[undefined\] to QColor' || true)
if [[ -n $warnings ]]; then
  printf '%s\n' "$warnings" | sed 's/^/service.smoke.sh: /' >&2
  echo "service.smoke.sh: FAILED (warnings from the plugin's QML)" >&2
  exit 1
fi
echo "service.smoke.sh: passed ($checks checks)"
