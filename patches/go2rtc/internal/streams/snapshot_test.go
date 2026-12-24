package streams

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
)

func TestSnapshotListWhileAdding(t *testing.T) {
	HandleFunc("snapshot", nil)
	var adding, listing sync.WaitGroup
	done := make(chan struct{})
	for _, path := range []string{"/api/streams", "/api/streams.dot", "/api/streams?src=snapshot0"} {
		handler := apiStreams
		if path == "/api/streams.dot" {
			handler = apiStreamsDOT
		}
		listing.Add(1)
		go func() {
			defer listing.Done()
			for {
				select {
				case <-done:
					return
				default:
					handler(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, path, nil))
				}
			}
		}()
	}
	for worker := range 4 {
		adding.Add(1)
		go func() {
			defer adding.Done()
			for i := range 2000 {
				name := fmt.Sprintf("snapshot%d", (i*4+worker)%500)
				if _, err := New(name, "snapshot:"+name); err != nil {
					t.Error(err)
					return
				}
				if i%3 == 0 {
					Delete(name)
				}
			}
		}()
	}
	adding.Wait()
	close(done)
	listing.Wait()
}
