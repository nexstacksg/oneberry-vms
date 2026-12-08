package rtsp

import (
	"math/rand"
	"testing"
	"time"

	"github.com/AlexxIT/go2rtc/pkg/core"
	"github.com/pion/rtp"
)

const testRate = 90000

// feed sends one frame through the fixer and returns the output timestamp.
func feed(f *timeFixer, r *core.Receiver, start time.Time, at time.Duration, ts uint32) uint32 {
	p := &rtp.Packet{Header: rtp.Header{Timestamp: ts}}
	f.fix(r, p, start.Add(at))
	return p.Timestamp
}

func videoReceiver() *core.Receiver {
	return &core.Receiver{Node: core.Node{Codec: &core.Codec{Name: core.CodecH264, ClockRate: testRate}}}
}

func ms(ticks int64) int64 { return ticks * 1000 / testRate }

// A camera with a good clock is passed through untouched, with network
// jitter and a stall followed by a burst.
func TestTimeFixHealthyUntouched(t *testing.T) {
	f, r, start := &timeFixer{}, videoReceiver(), time.Now()
	rnd := rand.New(rand.NewSource(1))

	const frame = 40 * time.Millisecond
	for i := 0; i < 25*120; i++ {
		sent := time.Duration(i) * frame
		at := sent + time.Duration(rnd.Intn(30))*time.Millisecond
		// the network stalls for 1.8 s at 0:30 and for 4 s at 1:00; the frames
		// held back arrive together when it recovers
		for _, stall := range []struct{ from, len time.Duration }{{30 * time.Second, 1800 * time.Millisecond}, {60 * time.Second, 4 * time.Second}} {
			if sent >= stall.from && sent < stall.from+stall.len {
				at = stall.from + stall.len + time.Duration(i%50)*time.Millisecond
			}
		}
		ts := uint32(1000 + int64(sent)*testRate/int64(time.Second))
		out := feed(f, r, start, at, ts)
		if d := int64(int32(out - ts)); abs64(d) > testRate/4 {
			t.Fatalf("frame %d at %v: healthy camera moved by %d ms", i, sent, ms(d))
		}
	}
	if r.ClockBad || r.ClockFixes != 0 {
		t.Fatalf("healthy camera reported bad=%v fixes=%d", r.ClockBad, r.ClockFixes)
	}
}

// The camera measured on site: frames stamped 20 ms apart arrive about 33 ms
// apart, and the camera clock jumps forward to catch up. The output must run
// at real pace without jumps.
func TestTimeFixSlowClockWithJumps(t *testing.T) {
	f, r, start := &timeFixer{}, videoReceiver(), time.Now()
	rnd := rand.New(rand.NewSource(2))

	var ts uint32 = 4294960000 // wraps during the test
	var at time.Duration
	var first, last uint32
	var maxStep, jumps int64
	const frames = 30 * 180 // 3 minutes
	for i := 0; i < frames; i++ {
		at += 33*time.Millisecond + time.Duration(rnd.Intn(8)-4)*time.Millisecond
		ts += 20 * testRate / 1000
		// when the camera clock is 10 s behind real time, it jumps
		camElapsed := time.Duration(i+1) * 20 * time.Millisecond
		_ = camElapsed
		if i > 0 && i%770 == 0 {
			ts += 10 * testRate
			jumps++
		}
		out := feed(f, r, start, at, ts)
		if i == 0 {
			first = out
		} else {
			step := int64(int32(out - last))
			if step <= 0 {
				t.Fatalf("frame %d: output went back by %d ms", i, ms(-step))
			}
			// the first seconds calibrate and detect; after that no step may
			// be large enough to freeze a viewer
			if at > 15*time.Second && step > maxStep {
				maxStep = step
			}
		}
		last = out
	}
	if jumps < 3 {
		t.Fatalf("test made only %d jumps", jumps)
	}
	if ms(maxStep) > 500 {
		t.Fatalf("output stepped by %d ms", ms(maxStep))
	}
	// over the whole run the output clock must match real time
	outSpan := time.Duration(int64(last-first)) * time.Second / testRate
	if diff := outSpan - at; diff < -2*time.Second || diff > 2*time.Second {
		t.Fatalf("output ran %v over %v of real time", outSpan, at)
	}
	if !r.ClockBad || r.ClockFixes < int(jumps)-1 {
		t.Fatalf("bad clock not reported: bad=%v fixes=%d", r.ClockBad, r.ClockFixes)
	}
}

// A camera clock that jumps back (reset) must not send time backwards.
func TestTimeFixBackwardJump(t *testing.T) {
	f, r, start := &timeFixer{}, videoReceiver(), time.Now()

	var ts uint32 = 500000
	var last uint32
	for i := 0; i < 25*30; i++ {
		at := time.Duration(i) * 40 * time.Millisecond
		ts += 40 * testRate / 1000
		if i == 400 {
			ts -= 3600 * testRate // an hour back
		}
		out := feed(f, r, start, at, ts)
		if i > 0 {
			if step := int64(int32(out - last)); step <= 0 || ms(step) > 200 {
				t.Fatalf("frame %d: output step %d ms", i, ms(step))
			}
		}
		last = out
	}
	if r.ClockFixes != 1 || !r.ClockBad {
		t.Fatalf("fixes=%d bad=%v", r.ClockFixes, r.ClockBad)
	}
}

// B-frames: the camera sends frames out of display order. Small backward
// steps are not a fault and must stay as they are.
func TestTimeFixBFramesUntouched(t *testing.T) {
	f, r, start := &timeFixer{}, videoReceiver(), time.Now()

	order := []int64{0, 3, 1, 2} // I/P first, then the B-frames before it
	for i := 0; i < 25*60; i++ {
		at := time.Duration(i) * 40 * time.Millisecond
		pts := int64(i/4*4) + order[i%4]
		ts := uint32(7000 + pts*40*testRate/1000)
		if out := feed(f, r, start, at, ts); out != ts {
			t.Fatalf("frame %d: B-frame stream changed by %d ms", i, ms(int64(int32(out-ts))))
		}
	}
	if r.ClockBad || r.ClockFixes != 0 {
		t.Fatalf("bad=%v fixes=%d", r.ClockBad, r.ClockFixes)
	}
}

// A clock a little fast or slow (1 %) is followed smoothly, without steps.
func TestTimeFixDriftIsSlewed(t *testing.T) {
	for _, percent := range []int64{-1, 1} {
		f, r, start := &timeFixer{}, videoReceiver(), time.Now()
		var last uint32
		var worst time.Duration
		for i := 0; i < 25*600; i++ { // 10 minutes
			at := time.Duration(i) * 40 * time.Millisecond
			ts := uint32(int64(i) * 40 * testRate / 1000 * (100 + percent) / 100)
			out := feed(f, r, start, at, ts)
			if i > 0 {
				if step := int64(int32(out - last)); step <= 0 || ms(step) > 120 {
					t.Fatalf("%d%%: frame %d: output step %d ms", percent, i, ms(step))
				}
			}
			last = out
			if at > 30*time.Second {
				off := time.Duration(int64(int32(out))) * time.Second / testRate
				if d := off - at; d > worst {
					worst = d
				} else if -d > worst {
					worst = -d
				}
			}
		}
		if worst > time.Second {
			t.Fatalf("%d%%: output drifted %v from real time", percent, worst)
		}
		if r.ClockFixes != 0 {
			t.Fatalf("%d%%: %d steps for a drifting clock", percent, r.ClockFixes)
		}
		if !r.ClockBad {
			t.Fatalf("%d%%: 1%% off not reported as a bad clock", percent)
		}
	}
}

// Gaps in the camera's packet numbering are counted as lost packets, also
// across the 16-bit wrap; late and repeated packets are not.
func TestTimeFixCountsLostPackets(t *testing.T) {
	f, r, start := &timeFixer{}, videoReceiver(), time.Now()
	seqs := []uint16{65533, 65534, 65535, 0, 1, 5, 6, 4, 7, 7, 108}
	for i, seq := range seqs {
		p := &rtp.Packet{Header: rtp.Header{SequenceNumber: seq, Timestamp: uint32(i * 3600)}}
		f.fix(r, p, start.Add(time.Duration(i)*40*time.Millisecond))
	}
	// 2,3,4 missing; 4 arrives late (not counted back); 8..107 missing
	if r.Lost != 3+100 {
		t.Fatalf("lost %d packets, want 103", r.Lost)
	}
}

// Audio follows the correction made to the video of the same camera.
func TestTimeFixAudioFollowsVideo(t *testing.T) {
	f, v, start := &timeFixer{}, videoReceiver(), time.Now()
	a := &core.Receiver{Node: core.Node{Codec: &core.Codec{Name: core.CodecPCMA, ClockRate: 8000}}}
	a.ID = 2

	var ts uint32
	var videoOut, audioOut uint32
	for i := 0; i < 25*60; i++ {
		at := time.Duration(i) * 40 * time.Millisecond
		ts += 40 * testRate / 1000
		if i == 500 {
			ts -= 100 * testRate
		}
		videoOut = feed(f, v, start, at, ts)
		audioOut = feed(f, a, start, at, uint32(i*320))
	}
	videoShift := time.Duration(int64(int32(videoOut-ts))) * time.Second / testRate
	audioShift := time.Duration(int64(int32(audioOut-uint32((25*60-1)*320)))) * time.Second / 8000
	if videoShift < 99*time.Second {
		t.Fatalf("video shift %v", videoShift)
	}
	if d := videoShift - audioShift; d > 300*time.Millisecond || d < -300*time.Millisecond {
		t.Fatalf("audio shift %v, video shift %v", audioShift, videoShift)
	}
}
