# LightNVR changes to go2rtc

go2rtc is a submodule (`go2rtc/`) that is built unchanged apart from the
changes here. `apply.sh <go2rtc source dir>` applies them; the Dockerfile runs
it before `go build`. It is safe to run twice and fails the build if go2rtc
changed so that a change no longer fits.

| Change | Files | Why |
|--------|-------|-----|
| RTSP status in errors | `pkg/rtsp/client.go` (edited in place) | "wrong response on SETUP: 453 Not Enough Bandwidth" lets the live view say the camera is full, the path is wrong, ... |
| Camera clock repair | `pkg/rtsp/timefix.go` (added), hooks in `pkg/rtsp/conn.go` and `pkg/core/track.go` | Cameras whose RTP timestamps drift and jump froze the live view for the length of the jump |
| Safe stream list | `internal/streams/snapshot.go` (added), `internal/streams/api.go` (edited in place) | Listing the streams while one was added ended the whole process. More cameras made it more likely |

## Camera clock repair

Every RTP packet received from a camera passes through `Conn.fixTime` before
it reaches viewers and the recorder.

- A camera whose timestamps agree with the arrival times is passed through
  untouched.
- Once the timestamps are half a second off real time, or jump, the camera
  clock is not trusted for the rest of the connection. The camera's frame
  spacing is kept and every frame is moved a little towards real time, so the
  output runs at real pace. A jump is taken out.
- Audio follows the correction made to the video, in steps of 250 ms.
- Cameras below about 4 frames per second are not judged and pass through.

`/api/streams` reports it on the video receiver of a producer:

| Field | Meaning |
|-------|---------|
| `clock_fixes` | Jumps of the camera clock taken out since the connection began |
| `clock_bad` | The camera clock jumped, or runs more than 0.5 % off real time |
| `packets_lost` | Packets the camera numbered but that never arrived, since the connection began |

`packets_lost` is counted for every track, also with the repair turned off.
Over RTSP/TCP nothing is lost in transit, so a gap in the camera's packet
numbering is video the camera itself discarded because it could not send it in
time: the network between the camera and this machine is too slow or loses
packets. The camera's timestamps then jump over what it left out, which is the
usual reason for `clock_bad`.

Set `GO2RTC_FIX_CAMERA_TIME=0` in the environment of go2rtc (the LightNVR
container) to turn the repair off.

## Tests

The tests are copied next to the code, and the Docker build runs them. To run
them by hand:

```bash
cp -r go2rtc /tmp/go2rtc-patched && rm -f /tmp/go2rtc-patched/.git
sh patches/go2rtc/apply.sh /tmp/go2rtc-patched
docker run --rm -v /tmp/go2rtc-patched:/src -w /src -e GOFLAGS=-buildvcs=false golang:1.26 \
    go test ./pkg/rtsp/ ./internal/streams/ -run 'TimeFix|Snapshot' -v
```
