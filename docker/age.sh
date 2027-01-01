#!/bin/sh
# Puts `age` into an image, where it encrypts and opens the archive of a workspace (scripts/export-workspace,
# scripts/import-workspace: the image of a workspace) and the copies of the backups (scripts/copies: that of the hub).
# It is scrypt and ChaCha20-Poly1305 in pieces (https://age-encryption.org/v1), with its plugin batchpass, which takes
# the passphrase from a file descriptor that AGE_PASSPHRASE_FD names, so that no passphrase is ever an argument, in the
# environment or in a file. Those scripts alone run it, in short-lived containers; nothing that runs all the time does.
#
# The release's own archives, fixed by their SHA-256 as GitHub's release page gives them (v1.4.0, 2026-12-01). Run as
# root, with curl and the certificate authorities there.
set -eu

AGE_VERSION=1.4.0
AGE_SHA256_AMD64=63d2f666efd5456eff86c956449ecb322f2b6eb6c5a5af4714ebb318650867cd
AGE_SHA256_ARM64=2d6f8a8c3eb30f365103993601a71fce71e57eeccf6a4c43c42192f899eab436

arch="$(dpkg --print-architecture)"
case "$arch" in
  amd64) sum="$AGE_SHA256_AMD64" ;;
  arm64) sum="$AGE_SHA256_ARM64" ;;
  *) echo "no age for $arch" >&2; exit 1 ;;
esac
work="$(mktemp -d)"
curl -fsSL "https://github.com/FiloSottile/age/releases/download/v$AGE_VERSION/age-v$AGE_VERSION-linux-$arch.tar.gz" -o "$work/age.tar.gz"
echo "$sum  $work/age.tar.gz" | sha256sum -c --quiet -
tar -xzf "$work/age.tar.gz" -C "$work"
install -m 0755 -o root -g root "$work/age/age" "$work/age/age-plugin-batchpass" /usr/local/bin/
rm -rf "$work"
age --version | grep -q "$AGE_VERSION"
printf 'x' | AGE_PASSPHRASE=build-check-only age -e -j batchpass | AGE_PASSPHRASE=build-check-only age -d -j batchpass | grep -qx x
