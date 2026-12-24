#!/bin/sh
# Applies LightNVR's changes to a go2rtc source tree before it is built.
# Usage: apply.sh <go2rtc source dir>
# Safe to run twice; fails if go2rtc changed so that a change no longer fits.
set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
SRC=${1:?usage: apply.sh <go2rtc source dir>}
cd "$SRC"

# 1. Include the camera's RTSP status in "wrong response on <METHOD>" so the
#    live view can say why (e.g. 404 = wrong path, 453/5XX = camera full).
sed -i 's/fmt.Errorf("wrong response on %s", req.Method)/fmt.Errorf("wrong response on %s: %s", req.Method, res.Status)/' pkg/rtsp/client.go
grep -q 'wrong response on %s: %s' pkg/rtsp/client.go

# 2. Camera clock repair (pkg/rtsp/timefix.go): timestamps of packets from a
#    camera pass through fixTime before they reach viewers and the recorder.
cp "$HERE/pkg/rtsp/timefix.go" "$HERE/pkg/rtsp/timefix_test.go" pkg/rtsp/

grep -q 'timeFix timeFixer' pkg/rtsp/conn.go ||
    sed -i 's/^\(\s*\)udpAddr \[\]\*net\.UDPAddr$/&\n\n\1timeFix timeFixer/' pkg/rtsp/conn.go
grep -q 'timeFix timeFixer' pkg/rtsp/conn.go

grep -q 'c.fixTime(receiver, packet)' pkg/rtsp/conn.go ||
    sed -i 's/^\(\s*\)receiver\.WriteRTP(packet)$/\1c.fixTime(receiver, packet)\n&/' pkg/rtsp/conn.go
[ "$(grep -c 'c.fixTime(receiver, packet)' pkg/rtsp/conn.go)" = 1 ]

#    ...and what it did shows on the stream's receiver in /api/streams.
grep -q 'ClockFixes' pkg/core/track.go ||
    sed -i '/^type Receiver struct {$/,/^}$/ s/^\(\s*\)Packets int .*$/&\n\n\1\/\/ Camera clock repair (rtsp\/timefix.go): jumps taken out, clock not trustworthy\n\1ClockFixes int  `json:"clock_fixes,omitempty"`\n\1ClockBad   bool `json:"clock_bad,omitempty"`\n\1\/\/ Packets the camera numbered but that never arrived\n\1Lost int `json:"packets_lost,omitempty"`/' pkg/core/track.go
grep -q 'ClockBad   bool `json:"clock_bad,omitempty"`' pkg/core/track.go

grep -q 'ClockFixes: r.ClockFixes,' pkg/core/track.go ||
    sed -i '/^func (r \*Receiver) MarshalJSON/,/^}$/ {
        s/^\(\s*\)Packets int .*$/&\n\1ClockFixes int `json:"clock_fixes,omitempty"`\n\1ClockBad bool `json:"clock_bad,omitempty"`\n\1Lost int `json:"packets_lost,omitempty"`/
        s/^\(\s*\)Packets: *r\.Packets,$/&\n\1ClockFixes: r.ClockFixes,\n\1ClockBad: r.ClockBad,\n\1Lost: r.Lost,/
    }' pkg/core/track.go
[ "$(grep -c 'ClockFixes: r.ClockFixes,' pkg/core/track.go)" = 1 ]
[ "$(grep -c 'clock_bad,omitempty' pkg/core/track.go)" = 2 ]
[ "$(grep -c 'packets_lost,omitempty' pkg/core/track.go)" = 2 ]

# 3. List streams from a copy (internal/streams/snapshot.go). Listing them while
#    one is added ended the whole process.
cp "$HERE/internal/streams/snapshot.go" "$HERE/internal/streams/snapshot_test.go" internal/streams/
sed -i -e 's/api\.ResponseJSON(w, streams)$/api.ResponseJSON(w, snapshot())/' \
    -e 's/api\.ResponsePrettyJSON(w, streams\[src\])$/api.ResponsePrettyJSON(w, stream)/' \
    -e 's/stream := streams\[name\]; stream != nil/stream := Get(name); stream != nil/' \
    -e 's/for _, stream := range streams {$/for _, stream := range snapshot() {/' internal/streams/api.go
[ "$(grep -c 'snapshot()' internal/streams/api.go)" = 2 ]
# Only DELETE still uses the registry itself, under its lock.
[ "$(grep -cE 'streams\[|range streams|, streams\)' internal/streams/api.go)" = 1 ]

echo "go2rtc: LightNVR changes applied"
