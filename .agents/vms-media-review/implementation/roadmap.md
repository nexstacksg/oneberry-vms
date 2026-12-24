# Implementation roadmap

[Review home](../README.md) · [Architecture](../architecture/overview.md)

Phases 0 to 8 are complete. Limits that still need other hardware are listed in the [Phase 8 results](../benchmarks/results/phase-8-2026-12-24.md). The review README tracks completion. Each phase links to its dependencies, existing source, proposed work, memory checks, acceptance evidence and rollback.

- [0 · Establish the baseline](phase-0-baseline.md)
- [1 · Bound memory and define ownership](phase-1-memory.md)
- [2 · Reduce shared recording contention](phase-2-contention.md)
- [3 · Prototype progressive MP4](phase-3-recording.md)
- [4 · Coordinate storage writes](phase-4-storage.md)
- [5 · Index recordings and persist metadata](phase-5-indexing.md)
- [6 · Unify recent and historical playback](phase-6-playback.md)
- [7 · Improve recovery and concurrency](phase-7-concurrency.md)
- [8 · Establish single-server capacity](phase-8-validation.md)

## Shared release criteria

1. Compare one change at a time with a matching release control. Preserve the workload, source sequence and durability policy. Keep benchmark and diagnostic overhead visible.
2. Apply the [memory contract](../architecture/memory-management.md) from the first instrumentation change through endurance testing. Verify bounds before enabling asynchronous work.
3. Add focused regression tests. For C changes use the project debug build, clang-tidy with its compilation database and relevant CTest subsets. Use frontend Jest and Playwright for changed browser workflows. Run separate sanitizer and release measurements.
4. Require independently verified media continuity under healthy continuous recording. Treat an unexplained gap, unsafe memory use, unauthorised access or silent corruption as a failed run. Quantify unavoidable fault losses separately.
5. Test old archives, interrupted upgrades, rollback and recovery before changing defaults. Keep new formats opt-in until compatible playback and export paths pass.
6. Attach [results](../benchmarks/results/README.md), record the [decision](../decisions/README.md) and update the active phase. Document failed candidates and retain the simpler implementation when benefits are unproven.
