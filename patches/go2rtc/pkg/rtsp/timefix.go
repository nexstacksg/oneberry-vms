package rtsp

// Camera clock repair (LightNVR patch, see patches/go2rtc/README.md).
//
// Viewers and the recorder play video by the RTP timestamps the camera puts
// on its frames. Some cameras get these wrong: the timestamps advance slower
// (or faster) than real time and then jump by many seconds to catch up. A
// browser then holds the last picture until the jumped-to time arrives, so
// the live view freezes for as long as the jump.
//
// The repair follows the rule of binding camera time to local time: the
// camera clock gives the spacing of the frames, the arrival time on this
// machine says whether that clock can be believed.
//
//   - a camera whose clock agrees with the arrival times is passed through
//     with its timestamps untouched;
//   - once a clock has drifted half a second from real time, or has jumped,
//     it is not trusted for the rest of the connection: every frame is moved
//     a little towards real time, so the output runs at real pace;
//   - a jump of the camera clock is taken out, so the output continues as if
//     the jump had not happened.
//
// The usual cause, seen on site, is not the camera's clock but its network: a
// camera that cannot send its video fast enough discards seconds of it, and
// its timestamps jump over what it left out. That shows as lost packets
// (countLost), which are reported next to the clock state.
//
// Frames can arrive late (a network stall, then a burst), but never early, so
// "behind" is judged over a window of arrivals and "ahead" at once.

import (
	"os"
	"sync"
	"time"

	"github.com/AlexxIT/go2rtc/pkg/core"
	"github.com/pion/rtp"
)

const (
	timeFixBucket    = 250 * time.Millisecond // one slot of the arrival window
	timeFixBuckets   = 16                     // window = 4 s
	timeFixReady     = 4                      // slots with frames needed to judge
	timeFixCalibrate = 7                      // slots with frames that set the baseline
	timeFixGain      = 16                     // share of the error taken out per frame
)

// Limits, as fractions of a second of the track clock (see ticks()).
const (
	timeFixDetectDiv = 2 // 0.5 s off real time: the clock is not trusted any more
	timeFixAheadDiv  = 1 // 1 s ahead of real time in one frame: take the jump out
	timeFixJumpDiv   = 1 // 1 s backwards in one frame: take the jump out
	timeFixAudioDiv  = 4 // audio follows video in steps of 250 ms
)

// timeFixOff turns the repair off: GO2RTC_FIX_CAMERA_TIME=0
var timeFixOff = func() bool {
	switch os.Getenv("GO2RTC_FIX_CAMERA_TIME") {
	case "0", "false", "off", "no":
		return true
	}
	return false
}()

type timeFixer struct {
	mu     sync.Mutex
	tracks map[byte]*timeTrack
	start  time.Time

	video    *timeTrack // the track whose clock is judged
	offsetNs int64      // its correction, for the audio tracks
}

type timeTrack struct {
	rate    int64 // clock rate, ticks per second
	isVideo bool

	started  bool
	lastIn   uint32 // camera timestamp of the previous frame
	cam      int64  // camera clock: ticks since the first frame
	lastWall int64  // local clock at the previous frame
	lastOut  int64  // output time of the previous frame

	offset int64 // ticks added to the camera clock

	// lead of the best (least delayed) frame in each slot of the window;
	// lead = output time - local time
	win     [timeFixBuckets]int64
	winSet  [timeFixBuckets]bool
	winSlot int64

	calibrated bool
	bias       int64 // lead of the least delayed frame while calibrating
	adjusting  bool

	fixes     int   // jumps and steps taken out
	slewed    int64 // total slew, ticks
	slewSince int64 // local clock when slewing began

	applied int64 // audio: correction in use

	seqSet  bool
	lastSeq uint16
	lost    int // packets the camera numbered but that never arrived
}

// fixTime counts the packets a camera left out and repairs the timestamp of
// a packet received from it.
func (c *Conn) fixTime(receiver *core.Receiver, packet *rtp.Packet) {
	if c.mode != core.ModeActiveProducer || receiver.Codec == nil {
		return
	}
	c.timeFix.fix(receiver, packet, time.Now())
}

// countLost adds up the gaps in the camera's packet numbering: video the
// camera made but that never arrived. Over TCP that is the camera discarding
// what it could not send in time, because the network between it and this
// machine is too slow or loses packets.
func (t *timeTrack) countLost(seq uint16) {
	if t.seqSet {
		gap := seq - t.lastSeq
		if gap == 0 || gap >= 0x8000 {
			return // a repeated or late packet, not a loss
		}
		t.lost += int(gap) - 1
	}
	t.seqSet = true
	t.lastSeq = seq
}

func (f *timeFixer) fix(receiver *core.Receiver, packet *rtp.Packet, now time.Time) {
	f.mu.Lock()
	defer f.mu.Unlock()

	t := f.tracks[receiver.ID]
	if t == nil {
		if f.tracks == nil {
			f.tracks = map[byte]*timeTrack{}
			f.start = now
		}
		t = &timeTrack{
			rate:    int64(receiver.Codec.ClockRate),
			isVideo: core.GetKind(receiver.Codec.Name) == core.KindVideo,
		}
		f.tracks[receiver.ID] = t
		if t.isVideo && f.video == nil && t.rate > 0 {
			f.video = t
		}
	}
	t.countLost(packet.SequenceNumber)
	receiver.Lost = t.lost

	if t.rate <= 0 || timeFixOff {
		return
	}

	if t == f.video {
		t.onVideo(packet.Timestamp, now.Sub(f.start))
		f.offsetNs = t.offset * int64(time.Second) / t.rate
		receiver.ClockFixes = t.fixes
		receiver.ClockBad = t.bad()
	} else if f.video != nil {
		// keep the other tracks in step with the video, in coarse steps so
		// audio is not stretched on every packet
		want := f.offsetNs * t.rate / int64(time.Second)
		if abs64(want-t.applied) >= t.rate/timeFixAudioDiv {
			t.applied = want
		}
		t.offset = t.applied
	}

	if t.offset != 0 {
		packet.Timestamp += uint32(t.offset)
	}
}

// onVideo takes the camera timestamp of a packet and the local time since
// the connection began, and updates t.offset.
func (t *timeTrack) onVideo(ts uint32, since time.Duration) {
	local := int64(since) * t.rate / int64(time.Second)

	if !t.started {
		t.started = true
		t.lastIn = ts
		t.lastWall = local
		t.record(since, 0)
		return
	}
	if ts == t.lastIn {
		return // same frame
	}

	step := int64(int32(ts - t.lastIn)) // survives the 32-bit wrap
	t.lastIn = ts
	wallStep := local - t.lastWall
	t.lastWall = local
	t.cam += step

	// The camera clock went back by a second or more in one frame (B-frames
	// reorder by far less): continue from the previous frame at real pace.
	if step <= -t.rate/timeFixJumpDiv {
		t.offset -= step - wallStep
		t.fixed()
	}

	// lead = output time - local time, if this frame were passed as it is
	lead := t.cam + t.offset - local - t.bias

	if !t.calibrated {
		// The first frames set the baseline: cameras often open with a burst.
		t.record(since, lead)
		if n, best := t.window(); n >= timeFixCalibrate {
			t.calibrated = true
			t.bias = best
		}
		t.lastOut = t.cam + t.offset
		return
	}

	// The camera clock ran ahead of real time in one frame. A frame cannot
	// arrive before it was made, so the clock jumped: continue from the
	// previous frame at real pace.
	if excess := step - wallStep; excess >= t.rate/timeFixAheadDiv && lead >= t.rate/timeFixAheadDiv {
		t.offset -= excess
		if d := t.lastOut + t.rate/1000 - (t.cam + t.offset); d > 0 {
			t.offset += d
		}
		t.fixed()
		t.lastOut = t.cam + t.offset
		return
	}

	if !t.adjusting {
		// A good clock stays untouched. Frames can be late (a network stall,
		// then a burst) but not early, so the clock is judged by the least
		// delayed frame of the last seconds.
		t.record(since, lead)
		if n, best := t.window(); n >= timeFixReady && abs64(best) >= t.rate/timeFixDetectDiv {
			t.adjusting = true
			t.slewSince = local
		}
		t.lastOut = t.cam + t.offset
		return
	}

	// The clock cannot be trusted: keep the camera's frame spacing, and move
	// every frame a sixteenth of the way to real time. A clock that runs slow
	// or fast is followed without steps, and frames that arrive in a burst
	// are not bunched together.
	if step > 0 {
		s := -lead / timeFixGain
		if s > t.rate/4 {
			s = t.rate / 4
		} else if s < -step/2 {
			s = -step / 2 // slower, but never backwards
		}
		t.offset += s
		t.slewed += abs64(s)
	}
	t.lastOut = t.cam + t.offset
}

func (t *timeTrack) fixed() {
	t.fixes++
	if !t.adjusting {
		t.adjusting = true
		t.slewSince = t.lastWall
	}
}

// bad reports a clock that cannot be trusted: it jumped, or it runs more
// than 0.5 % off real time (an ordinary camera crystal is within 0.01 %).
func (t *timeTrack) bad() bool {
	if t.fixes > 0 {
		return true
	}
	if !t.adjusting {
		return false
	}
	elapsed := t.lastWall - t.slewSince
	return elapsed > 10*t.rate && t.slewed*200 > elapsed
}

// record keeps the best lead of the current window slot.
func (t *timeTrack) record(since time.Duration, lead int64) {
	slot := int64(since / timeFixBucket)
	if slot != t.winSlot {
		// forget the slots that passed without a frame
		for i := t.winSlot + 1; i <= slot && i <= t.winSlot+timeFixBuckets; i++ {
			t.winSet[i%timeFixBuckets] = false
		}
		t.winSlot = slot
	}
	i := slot % timeFixBuckets
	if !t.winSet[i] || lead > t.win[i] {
		t.win[i] = lead
		t.winSet[i] = true
	}
}

// window returns how many slots have frames and the best lead among them.
func (t *timeTrack) window() (n int, best int64) {
	for i, ok := range t.winSet {
		if !ok {
			continue
		}
		if n == 0 || t.win[i] > best {
			best = t.win[i]
		}
		n++
	}
	return
}

func abs64(v int64) int64 {
	if v < 0 {
		return -v
	}
	return v
}
