#!/usr/bin/env bash
# Builds the Open Media Transport libraries (libomt.so + libvmx.so) for Linux
# from pinned source commits and puts them in vendor/omt/linux-<arch>/, where
# src/omt-binding.cjs looks for them. OMT publishes no Linux binaries.
#
# Needs: git, clang, the .NET 10 SDK, and the Native AOT prerequisites
# (on Debian/Ubuntu: sudo apt-get install clang zlib1g-dev).
#
# Usage: scripts/build-omt-linux.sh [x64|arm64]
set -euo pipefail

LIBVMX_COMMIT=31724bb96530325a989bc157c8e07538d6f1c4db
LIBOMTNET_COMMIT=27aa7ee00ec7cf237a83911c7f9a13e260941e0f
LIBOMT_COMMIT=b573b0d51243bd94034036a1486932a74a9a5243

arch="${1:-}"
if [ -z "$arch" ]; then
  case "$(uname -m)" in
    x86_64) arch=x64 ;;
    aarch64 | arm64) arch=arm64 ;;
    *) echo "Unsupported architecture $(uname -m)" >&2; exit 1 ;;
  esac
fi

root="$(cd "$(dirname "$0")/.." && pwd)"
dest="$root/vendor/omt/linux-$arch"
stamp="$LIBVMX_COMMIT-$LIBOMTNET_COMMIT-$LIBOMT_COMMIT"

if [ -f "$dest/VERSION" ] && [ "$(cat "$dest/VERSION")" = "$stamp" ]; then
  echo "[build-omt] linux-$arch already built from the pinned commits"
  exit 0
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

fetch() { # repo commit
  git init -q "$work/$1"
  git -C "$work/$1" fetch -q --depth 1 "https://github.com/openmediatransport/$1.git" "$2"
  git -C "$work/$1" checkout -q FETCH_HEAD
}

fetch libvmx "$LIBVMX_COMMIT"
fetch libomtnet "$LIBOMTNET_COMMIT"
fetch libomt "$LIBOMT_COMMIT"

echo "[build-omt] Building libvmx ($arch)"
(cd "$work/libvmx/build" && bash "./buildlinux$arch.sh")

# libomt.sln holds only libomt, which references the built libomtnet.dll by
# path (../libomtnet/bin/Release/netstandard2.0/), so build that first. Only
# netstandard2.0: its other target, net40, is a .NET Framework build
echo "[build-omt] Building libomtnet"
dotnet build "$work/libomtnet/libomtnet.csproj" -c Release -f netstandard2.0

echo "[build-omt] Building libomt ($arch) with Native AOT"
(cd "$work/libomt/build" && bash "./buildlinux$arch.sh")

# Native AOT writes it to .../native/ and copies it to .../publish/
libomt_so="$(find "$work/libomt/bin/Release" -path "*linux-$arch*" -name libomt.so | head -n 1)"
if [ -z "$libomt_so" ]; then
  echo "[build-omt] libomt.so not found in the build output" >&2
  exit 1
fi

rm -rf "$dest"
mkdir -p "$dest"
cp "$work/libvmx/build/libvmx.so" "$dest/"
cp "$libomt_so" "$dest/"
cp "$work/libomt/LICENSE.txt" "$dest/LICENSE.txt"
echo "$stamp" > "$dest/VERSION"
echo "[build-omt] linux-$arch: installed libomt.so, libvmx.so in $dest"
