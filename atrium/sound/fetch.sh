#!/bin/sh
# Saves the takes of one sound: sh fetch.sh <sound id> <generation id>=<signed url> ...
# The takes go to raw/<sound id>/, which git ignores; manifest.tsv keeps every generation id, as the shadow game does.
id=$1; shift
mkdir -p "raw/$id"
for take in "$@"; do
  gen=${take%%=*}; url=${take#*=}
  [ -s "raw/$id/$gen.mp3" ] || curl -sSf -o "raw/$id/$gen.mp3" "$url" || exit 1
  seconds=$(ffmpeg -hide_banner -i "raw/$id/$gen.mp3" 2>&1 | sed -n 's/.*Duration: 00:\([0-9]*\):\([0-9.]*\),.*/\1 \2/p' | awk '{ printf "%.2f", $1 * 60 + $2 }')
  grep -q "$gen" manifest.tsv 2>/dev/null || printf '%s\t%s\t%s\n' "$id" "$gen" "$seconds" >> manifest.tsv
  echo "$id $gen $seconds s"
done
