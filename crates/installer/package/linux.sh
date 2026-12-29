#!/usr/bin/env bash
# Builds the installer for Debian, Ubuntu and what is made of them, as a package for the architecture it runs on.
#
#   crates/installer/package/linux.sh <version> <folder for Tilee-Server-Linux-<architecture>.deb>
#
# The program holds everything it needs (musl), so that it runs on a system of any age.
set -euo pipefail

version="$1"
mkdir -p "$2"
to="$(cd "$2" && pwd)"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$here/../../.."

target="$(uname -m)-unknown-linux-musl"
rustup target add "$target"
TILEE_VERSION="$version" cargo build --locked --release -p tilee-installer --target "$target"

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
install -D -m 0755 "target/$target/release/tilee-installer" "$work/usr/bin/tilee-installer"
install -D -m 0644 shell/public/favicon.svg "$work/usr/share/icons/hicolor/scalable/apps/tilee-server.svg"
install -D -m 0644 LICENSE "$work/usr/share/doc/tilee-installer/copyright"
install -D -m 0644 THIRD-PARTY-NOTICES.md "$work/usr/share/doc/tilee-installer/THIRD-PARTY-NOTICES.md"
install -D -m 0644 /dev/stdin "$work/usr/share/applications/app.tilee.server.desktop" <<'DESKTOP'
[Desktop Entry]
Type=Application
Name=Tilee Server
Comment=Your own Tilee, on this computer
Comment[de]=Dein eigenes Tilee, auf diesem Rechner
Exec=tilee-installer
Icon=tilee-server
Terminal=false
Categories=Network;Utility;
DESKTOP
chmod 0755 "$work"
architecture="$(dpkg --print-architecture)"
install -D -m 0644 /dev/stdin "$work/DEBIAN/control" <<CONTROL
Package: tilee-installer
Version: ${version/-/\~}
Architecture: $architecture
Maintainer: Tilee <noreply@tilee.app>
Depends: curl, xdg-utils, pkexec | policykit-1
Section: net
Priority: optional
Homepage: https://github.com/andretheile/tilee
Description: Sets up a Tilee of your own on this computer
 Opens a page in the browser that installs Docker where it is missing, asks a few
 questions, sets a Tilee server up and looks after it.
CONTROL
dpkg-deb --root-owner-group --build "$work" "$to/Tilee-Server-Linux-$architecture.deb"
