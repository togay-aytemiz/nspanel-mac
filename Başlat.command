#!/bin/zsh
set -eu
set -o pipefail
umask 077
cd "${0:A:h}"
label=local.masa.nspanel
domain="gui/$(id -u)"
runtime="$HOME/Library/Application Support/MasaPaneli"
log="$HOME/Library/Logs/MasaPaneli.log"
plist="$HOME/Library/LaunchAgents/$label.plist"
url=http://127.0.0.1:47831
healthy() {
  /usr/bin/curl --noproxy '*' -fsS --max-time 2 "$url/api/status" 2>/dev/null | /usr/bin/grep -q '"panelUrl"'
}
loaded() {
  /bin/launchctl print "$domain/$label" >/dev/null 2>&1
}
if [[ -e "$plist" && "$(/usr/libexec/PlistBuddy -c 'Print :ProgramArguments:1' "$plist")" != "$runtime/app/server.mjs" ]]; then
  echo "Aynı adla başka bir başlangıç kaydı var. Mevcut kayda dokunulmadı."
  exit 1
fi
if [[ ! -f "$plist" || "${1:-}" == "--update" ]] || ! loaded; then
  node_bin="$HOME/.nvm/versions/node/v24.15.0/bin/node"
  [[ -x "$node_bin" ]] || node_bin="$(command -v node || true)"
  [[ -x "$node_bin" ]] || { echo "Node.js 24 gerekli."; exit 1; }
  ./build-native.sh
  mkdir -p "$runtime/app" "$HOME/Library/Logs" "${plist:h}"
  if [[ ! -x "$runtime/app/Teams" || Teams.swift -nt "$runtime/app/Teams" ]]; then
    /usr/bin/swiftc -O Teams.swift -o "$runtime/app/Teams.new"
    mv -f "$runtime/app/Teams.new" "$runtime/app/Teams"
  fi
  if [[ ! -x "$runtime/app/Outlook" || Outlook.swift -nt "$runtime/app/Outlook" ]]; then
    /usr/bin/swiftc -O Outlook.swift -o "$runtime/app/Outlook.new"
    mv -f "$runtime/app/Outlook.new" "$runtime/app/Outlook"
  fi
  if [[ ! -x "$runtime/app/Away" || Away.swift -nt "$runtime/app/Away" ]]; then
    /usr/bin/swiftc -O Away.swift -o "$runtime/app/Away.new"
    "$runtime/app/Away.new" --check >/dev/null
    mv -f "$runtime/app/Away.new" "$runtime/app/Away"
  fi
  if [[ ! -x "$runtime/app/Wispr" || Wispr.swift -nt "$runtime/app/Wispr" ]]; then
    /usr/bin/swiftc -O Wispr.swift -o "$runtime/app/Wispr.new"
    "$runtime/app/Wispr.new" --check >/dev/null
    mv -f "$runtime/app/Wispr.new" "$runtime/app/Wispr"
  fi
  tmp="$(mktemp "$runtime/.agent.XXXXXXXX")"
  trap 'rm -f "$tmp"' EXIT
  "$node_bin" - "$label" "$HOME/Applications/Masa Paneli.app/Contents/MacOS/MasaPaneli" "$runtime" "$log" <<'JS' | /usr/bin/plutil -convert xml1 -o "$tmp" -
const [Label,node,dir,log]=process.argv.slice(2)
console.log(JSON.stringify({
 Label, ProgramArguments:[node,dir+'/app/server.mjs'], WorkingDirectory:dir+'/app',
 StandardOutPath:log, StandardErrorPath:log, RunAtLoad:true, KeepAlive:true,
 ThrottleInterval:4, ProcessType:'Interactive'
}))
JS
  /usr/bin/plutil -lint -s "$tmp"
  # The earlier session-only job has the same label. Replace it once.
  if loaded; then
    /bin/launchctl bootout "$domain/$label"
    for i in {1..30}; do
      if ! /usr/sbin/lsof -nP -iTCP:47831 -sTCP:LISTEN >/dev/null 2>&1; then break; fi
      sleep .1
    done
  fi
  if /usr/sbin/lsof -nP -iTCP:47831 -sTCP:LISTEN >/dev/null 2>&1; then
    echo "47831 bağlantı noktası kullanımda. Önce eski servisi kapat."; exit 1
  fi
  cp server.mjs mac.mjs defaults.mjs live.mjs codex-status.mjs activity.mjs agenda.mjs "$runtime/app/"
  /usr/bin/ditto web "$runtime/app/web"
  chmod 600 "$tmp"
  mv -f "$tmp" "$plist"
  /bin/launchctl bootstrap "$domain" "$plist"
fi
for i in {1..50}; do
  if healthy; then
    echo "Masa hazır. Oturum açıldığında otomatik başlar. $url/"
    if [[ "${1:-}" != "--no-browser" && "${2:-}" != "--no-browser" ]]; then /usr/bin/open "$url/"; fi
    exit 0
  fi
  sleep .2
done
echo "Masa açılamadı. Ayrıntılar için $log dosyasına bak."
tail -8 "$log"
exit 1
