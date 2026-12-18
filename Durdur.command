#!/bin/zsh
set -eu
label=local.masa.nspanel
service="gui/$(id -u)/$label"
plist="$HOME/Library/LaunchAgents/$label.plist"
if [[ -e "$plist" ]]; then
  target="$(/usr/libexec/PlistBuddy -c 'Print :ProgramArguments:1' "$plist")"
  if [[ "$target" != "$HOME/Library/Application Support/MasaPaneli/app/server.mjs" ]]; then
    echo "Aynı adla başka bir başlangıç kaydı var. Mevcut kayda dokunulmadı."
    exit 1
  fi
  rm -f "$plist"
fi
if /bin/launchctl print "$service" >/dev/null 2>&1; then
  /bin/launchctl bootout "$service"
fi
echo "Masa durduruldu. Otomatik başlangıç kapatıldı. Eşleme bilgileri korundu."
