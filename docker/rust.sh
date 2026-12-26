#!/bin/sh
# Compiles the Rust programs of an image, in three steps of its Dockerfile, so that the libraries of others are a
# layer of their own. They are the same for as long as no Cargo.toml and not Cargo.lock says something else, and
# Docker then takes that layer from its cache instead of compiling them again after every change of ours.
#
#   rust.sh outline <folder>      makes this folder: of our crates only what says which libraries they need
#   rust.sh libraries <package>…  compiles the libraries of these packages, in a copy of the outline
#   rust.sh programs <package>…   compiles the packages themselves
#
# Run in the folder of the workspace, by the shell that the image has: of Debian or of Alpine.
set -eu

# A compiler takes up to 1 GB, and other people's workspaces may run beside this: so no more of them at once
# than there are GB free, or processors.
build() {
  free="$(awk '/^MemAvailable:/ {print int($2 / 1000000)}' /proc/meminfo)"
  jobs="$(nproc)"
  if [ "$free" -lt "$jobs" ]; then jobs="$free"; fi
  if [ "$jobs" -lt 1 ]; then jobs=1; fi
  packages=""
  for package in "$@"; do packages="$packages --package $package"; done
  # shellcheck disable=SC2086 # one word for each
  cargo build --release --locked --jobs "$jobs" $packages
}

step="$1"
shift
case "$step" in
  outline)
    outline="$1"
    mkdir "$outline"
    cp Cargo.toml Cargo.lock rust.sh "$outline"
    # Cargo sees by the files that begin a library or a program what a crate has: they are there, and empty.
    for file in crates/*/Cargo.toml crates/*/src/lib.rs crates/*/src/main.rs crates/*/src/bin/*.rs crates/*/src/bin/*/main.rs; do
      if [ ! -f "$file" ]; then continue; fi
      mkdir -p "$outline/${file%/*}"
      case "$file" in
        */Cargo.toml) cp "$file" "$outline/$file" ;;
        */src/lib.rs) : >"$outline/$file" ;;
        *) echo 'fn main() {}' >"$outline/$file" ;;
      esac
    done
    ;;
  libraries)
    build "$@"
    # Cargo goes by the time of a file, and those that come next may be older than what was made of the empty ones:
    # nothing of our crates stays that could pass for the real one.
    cargo clean --release --locked --workspace
    ;;
  programs)
    build "$@"
    ;;
  *)
    echo "rust.sh: no step \"$step\"" >&2
    exit 1
    ;;
esac
