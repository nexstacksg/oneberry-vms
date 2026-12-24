#!/usr/bin/env bash
# Run from the repo root inside the dev container with camera-simulator up.
set -euo pipefail
scripts="$PWD/tools/media-review"
scratch=$(mktemp -d build/media-test.XXXXXX)
trap 'rm -rf -- "$scratch"' EXIT
results=$(mktemp -d "$PWD"/build/media-results.XXXXXX)
echo "Saving CSVs in $results"
(
  cd "$scratch"
  cc -Wall -Wextra -O2 "$scripts/close.c" -o worker -lavformat -lavcodec -lavutil
  ffmpeg -nostdin -loglevel error -rtsp_transport tcp -i rtsp://camera-simulator:8554/cam01_main \
    -an -c:v copy -t 60 capture.mp4
  ffmpeg -v error -stream_loop 1 -i capture.mp4 -vf 'setpts=N/(25*TB)' -r 25 -frames:v 1500 \
    -c:v libx264 -threads 4 -preset veryfast -g 50 -sc_threshold 0 -b:v 4M -maxrate 4M \
    -bufsize 8M -x264-params nal-hrd=cbr source.mp4
  ffprobe -v error -show_entries stream=duration,nb_frames,bit_rate source.mp4
  python3 "$scripts/benchmark.py" 1 16 > "$results"/low.csv
  mkdir high
  cd high
  ln -s ../worker worker
  ffmpeg -v error -stream_loop 1 -i ../capture.mp4 -c copy -frames:v 1500 source.mp4
  ffprobe -v error -show_entries stream=duration,nb_frames,bit_rate source.mp4
  python3 "$scripts/benchmark.py" 1 > "$results"/high.csv
)
