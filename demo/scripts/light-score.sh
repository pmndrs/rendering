#!/bin/sh
# How far each picture of light-test.mjs is from the path-traced one, as root mean square error. Lower is better.
#   sh scripts/light-score.sh "8cm-%-baked 8cm-%-flat %-live"      % is the view
cd "$(dirname "$0")/../../sponza/dist/light/shots" || exit 1
for v in ${VIEWS:-0 1 2 5}; do
  for k in %-truth $1; do
    f=$(echo "$k" | sed "s/%/$v/").png
    echo "$f brightness $(magick "$f" -alpha off -colorspace Gray -format '%[fx:mean]' info:) error $(magick compare -metric RMSE \( "$f" -alpha off \) \( "$v-truth.png" -alpha off \) null: 2>&1 | sed 's/.*(\(.*\))/\1/')"
  done
done
