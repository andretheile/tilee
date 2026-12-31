#!/usr/bin/env bash
# Builds the installer for macOS, on a Mac: one application for Apple's own processors and Intel's, in a disk image.
#
#   crates/installer/package/mac.sh <version> <folder for Tilee-Server-Mac.dmg>
#
# It is signed only for the machine it runs on ("ad hoc"), which Apple's own processors ask for. Without a developer's
# certificate from Apple, macOS asks whoever opens it for the first time to allow it in the system's settings, which
# the page /selfhost explains.
set -euo pipefail

version="$1"
mkdir -p "$2"
to="$(cd "$2" && pwd)"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$here/../../.."

programs=()
for target in aarch64-apple-darwin x86_64-apple-darwin; do
  rustup target add "$target"
  TILEE_VERSION="$version" cargo build --locked --release -p tilee-installer --target "$target"
  programs+=("target/$target/release/tilee-server")
done

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
app="$work/disk/Tilee Server.app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
lipo -create -output "$app/Contents/MacOS/tilee-server" "${programs[@]}"
cp "$here/tilee.icns" "$app/Contents/Resources/"
cp LICENSE NOTICE THIRD-PARTY-NOTICES.md "$app/Contents/Resources/"
# Its page is on an address of this computer, which has no certificate.
cat >"$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>app.tilee.server</string>
  <key>CFBundleName</key><string>Tilee Server</string>
  <key>CFBundleExecutable</key><string>tilee-server</string>
  <key>CFBundleIconFile</key><string>tilee</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${version%%-*}</string>
  <key>CFBundleVersion</key><string>${version%%-*}</string>
  <key>LSMinimumSystemVersion</key><string>12.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
</dict>
</plist>
PLIST
plutil -lint "$app/Contents/Info.plist"
codesign --force --sign - "$app"
codesign --verify --strict "$app"
ln -s /Applications "$work/disk/Applications"
hdiutil create -quiet -ov -volname "Tilee Server" -srcfolder "$work/disk" -format UDZO "$to/Tilee-Server-Mac.dmg"
