# Simulator media manifest

Place authorized local files in `media/` using the filenames in `cameras.yaml`.
Missing clips use generated test patterns and a tone where audio is enabled.
The hashes identify the original downloads used for verification. Replacing
a file changes the cache key on the next simulator start.

| Camera | Source and credit | Licence | SHA-256 |
| --- | --- | --- | --- |
| cam01 | [Shibuya Crossing, Tokyo, Japan](https://commons.wikimedia.org/wiki/File:Shibuya_Crossing,_Tokyo,_Japan_\(video\).webm) by Basile Morin | [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) | `b002bee56f416eddcc4dc3fb78079fe1ef4b13d47bf925930ee20a22a7487cde` |
| cam02 | [Traffic on bridge at night](https://commons.wikimedia.org/wiki/File:Traffic_on_bridge_at_night.webm) by [Editor](https://www.youtube.com/user/Editor) | [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/) | `d6a77ef780b7de1de06a6ef3fce017e1a9d79ed33170b6209abee5892f85c76d` |
| cam03 | [Escalator](https://commons.wikimedia.org/wiki/File:Escalator_video.webm) by Todd Van Hoosear | [CC BY-SA 2.0](https://creativecommons.org/licenses/by-sa/2.0/) | `21fa2d1749b3e1867d0c34e4d441fd2c3c710a97f014d3ac6f1ac558d5931a23` |
| cam04 | [Inbound train arriving at Orient Heights station](https://commons.wikimedia.org/wiki/File:Inbound_train_arriving_at_Orient_Heights_station.webm) by Beantowndude316 | [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/) | `4bc6d8d4018be0c1dffdd39f253c089f7e66bb038aa31504a2cfd78af8c958c6` |

The simulator loops each complete clip by default. Set `SIMULATOR_MODE=test`
on the Compose up command to encode only the first eight seconds for tests.
Each mode has its own cache. Missing sources use eight-second patterns in both modes.

Video is scaled and re-encoded at the configured frame rates with profile,
frame number and time overlays. The cam01 and cam04 main tracks use mono AAC.
The cam04 low track uses G.711 μ-law. All other tracks are video only.
The Shibuya and escalator adaptations retain their respective share-alike
licences. Clips and encodes stay local.
