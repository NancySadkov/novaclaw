#!/bin/sh
# Builds the standalone NCM reference driver.
# Usage: ./build.sh [output-path]   (default: ./ncm)
#
# `ncu_opts.h` uses strdup / strndup; the helper provides its own
# strndup behind `#ifdef WINDOWS` because mingw's libc doesn't
# export it.  On Linux we need `-D_GNU_SOURCE` to expose glibc's
# strndup.  We pick the right flag from `uname`.
set -e
HERE=$(cd "$(dirname "$0")" && pwd)
OUT=${1:-./ncm}

case "$(uname -s 2>/dev/null || echo)" in
  MINGW*|MSYS*|CYGWIN*|Windows_NT) PLAT_FLAGS="-DWINDOWS" ;;
  *)                               PLAT_FLAGS="-D_GNU_SOURCE" ;;
esac

cc -std=c99 --pedantic -O2 $PLAT_FLAGS -I"$HERE/src" "$HERE/src/main.c" -o "$OUT"
