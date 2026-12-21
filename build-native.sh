#!/bin/zsh
set -eu
cd "${0:A:h}"
app="$HOME/Applications/Masa Paneli.app"
scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT
if [[ -e "$app" && "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$app/Contents/Info.plist")" != "local.masa.paneli" ]]; then
  echo "Aynı isimde farklı bir uygulama var."; exit 1
fi
if [[ -e "$app/Contents/MacOS/MasaPaneli" ]] && /usr/bin/codesign --verify --deep "$app" 2>/dev/null; then
  # Earlier installs also bundled Teams. Keep their signed host intact
  # when only the separately installed toolbar helper has changed.
  if [[ -f "$app/Contents/Resources/Sources" ]] &&
     diff -q <(shasum -a 256 Host.swift Calendar.swift Info.plist) \
             <(grep -v '  Teams.swift$' "$app/Contents/Resources/Sources") >/dev/null; then exit 0; fi
fi
target="$scratch/Masa Paneli.app/Contents"
mkdir -p "$target/MacOS" "$target/Helpers" "$target/Resources" "$HOME/Applications"
cp Info.plist "$target/Info.plist"
shasum -a 256 Host.swift Calendar.swift Info.plist > "$target/Resources/Sources"
for source in Host Calendar; do
  file="$target/Helpers/$source"
  if [[ "$source" = Host ]]; then file="$target/MacOS/MasaPaneli"; fi
  /usr/bin/swiftc -O "$source.swift" -o "$file"
  /usr/bin/codesign -f -s - "$file"
done
/usr/bin/codesign -f -s - "$scratch/Masa Paneli.app"
/usr/bin/codesign --verify --deep --strict "$scratch/Masa Paneli.app"
/usr/bin/ditto "$scratch/Masa Paneli.app" "$app"
