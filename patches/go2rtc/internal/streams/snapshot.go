package streams

import "maps"

// snapshot copies the registry, so that it can be listed while streams are added.
// Go ends the whole process when a map is read and written at the same time.
func snapshot() map[string]*Stream {
	streamsMu.Lock()
	defer streamsMu.Unlock()
	return maps.Clone(streams)
}
