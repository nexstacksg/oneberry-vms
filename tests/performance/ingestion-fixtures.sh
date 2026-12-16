#!/usr/bin/env bash
# Generate loopable camera inputs for a private test relay. Never overwrite a capture.
set -euo pipefail
output=${1:?Supply a new directory for the ingestion fixtures}
mkdir -- "$output"

make_profile() {
    local file=$1 size=$2 fps=$3 audio=$4
    shift 4
    ffmpeg -nostdin -v error -n \
        -f lavfi -i "testsrc2=size=$size:rate=$fps:duration=10" \
        -f lavfi -i "sine=frequency=440:sample_rate=48000:duration=10" \
        -g "$((fps * 2))" -threads 2 -pix_fmt yuv420p -preset ultrafast \
        -c:a "$audio" "$@" "$output/$file.mkv"
    ffprobe -v error -count_frames -show_entries \
        stream=codec_name,width,height,avg_frame_rate,nb_read_frames,sample_rate \
        -of compact "$output/$file.mkv"
}

if [[ ${2:-} == --variable ]]; then
    # Keep two of every three frames, alternating 33 and 67 ms intervals.
    make_profile single 1280x720 30 aac -c:v libx264 -vf "select='mod(n+1,3)'" -fps_mode vfr
else
    make_profile single 1280x720 25 aac -c:v libx264
fi
make_profile dual 1920x1080 15 aac -c:v libx265 -x265-params pools=none:frame-threads=2:log-level=error
make_profile dual__low 640x360 10 pcm_mulaw -ar 8000 -c:v libx264
