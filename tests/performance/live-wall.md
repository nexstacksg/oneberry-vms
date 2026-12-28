# Live View wall measurements

`live-wall.mjs` opens real Live View pages in a browser and measures them from
outside the app: peer connections, decoded frames, relay consumers and process
load. The same script therefore measures any build, before and after a change.

**Use an isolated test instance only.** The fault scenarios stop cameras and kill
the relay of the instance they are pointed at. `--instance` is text that must
appear in the command line of its processes (default `/tmp/lstest/`).

## Set up

1. Start `tools/camera-simulator` (see `quickstart.md`).
2. Start a recorder with its own config, data folder and ports. The defaults are
   web/API `28080` and go2rtc `21984`, both under `/tmp/lstest/`. WebRTC needs
   `LIGHTNVR_GO2RTC_EXTERNAL_IP` set to an address the browser can reach.
3. Inside the dev container:

```bash
export LIVE_WALL_PASSWORD=<password for the test instance>
export LIVE_WALL_CHROME=<path to Chrome>   # H.264 needs Chrome, not Chromium
node tests/performance/live-wall.mjs setup
```

## Scenarios

| Command | Measures |
|---|---|
| `wall --tiles 16 --size 1920x1080` | Streams requested, first picture, traffic, CPU and memory |
| `focus --tiles 16 --hold 9` | One camera alone: when others are released, and the return |
| `outage --target cam01 --outage 5` | Simulator profile stopped: warning and recovery times |
| `fault --kind network\|relay\|relay-hang\|frozen-tab` | Recovery of a whole wall |
| `cycles --cycles 20` | Rapid focus changes with a second viewer: leaked sessions |

Every run prints a summary and writes JSON to `--output` (default
`build/live-wall`). Compare builds on the same quiet machine: other load changes
first-picture times by seconds.
