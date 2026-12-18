# Phase 3 evidence · 18 December 2026

[Decisions](README.md) · [Checklist](TASKS.md) · [Baseline](SECTION-0.md) · [Phase 1](SECTION-1.md) · [Phase 2](SECTION-2.md)

Use a matching client and server. There is no migration and no new INI key in this phase.

## Design summary

`POST /api/settings/recording/preview` and `POST /api/streams/{name}/retention/preview` report what a draft policy would do without saving it. System Settings, the setup wizard and the camera form share the same fields (`web/js/components/preact/recording/`) and the same confirmation dialog. The server does not rely on the dialog: shorter effective retention is refused with 409 unless the request carries `confirm_retention_reduction`. Lowering a quota is explained separately and never described as deleting footage.

## Checks

Ran a Debug build with sanitizers in a throwaway container with no access to the development volumes. It used a fresh database, a temporary recording drive, two synthetic cameras and disposable files. Browser checks used Chromium against the production web build.

- **UI01** · A missing, read-only or relative path is refused with a specific reason beside the field, and the wizard stays on that step. A warning threshold below the reserve is explained and not saved. The usage breakdown matched the disposable files. Both preview and save need `system.admin`, and the camera preview needs `camera.configure`. A viewer account got 403 from all three, and a request without a login got 401. The wizard and System Settings use the same labels, units and translations (English and Brazilian Portuguese, with recording states also in Spanish; other languages fall back to English). The wizard no longer advances when saving fails.
- **UI02** · Going from 30 to 7 days listed both cameras and the 2 eligible recordings, and left out a protected one. Cancel saved nothing. After confirmation, cleanup deleted those 2 files and kept the protected one. Lowering the server limit opened its own dialog, which says no footage is deleted. The no-expiry warning appeared. The capacity warning is covered by unit tests only.
- **UI03** · The camera update sent no duration, and the Advanced tab shows none. Recording shows the server default in force ("Server default (7 days)"), the camera limit, the recorded stream and audio.
- **UI04** · New cameras and clones start with recording off. A clone kept its Weekdays schedule. Turning recording off and on again left all 168 hours unchanged. The list showed Continuous and Scheduled correctly.
- **UI05** · The presets select 168, 50, 120, 48 and 70 hours, and one changed hour shows Custom. Clear, mouse painting, arrow keys, Space, Enter and a touch tap worked. Touch dragging was not tested. The recorder time zone and weekly total are shown. An empty schedule with recording on was blocked when saving from General, which returned to Recording. The API also returns 400.
- **UI06** · With real video, both cameras went from Recording to "Recording paused · Server limit" while still shown as Running, then recovered when the limit was removed. The same happened with "Disk full" after the free-space reserve was raised. System shows open gaps first with the cause and what to do, then closed gaps with start and end.

The "Force Free Space" button was removed from System because it promised to delete unexpired footage, which D1 forbids.

## Verification commands

```sh
cmake -S . -B "$BUILD" -DCMAKE_BUILD_TYPE=Debug -DBUILD_TESTS=ON
cmake --build "$BUILD" --parallel 5
ctest --test-dir "$BUILD" -j5 --timeout 240
(cd web && TZ=America/New_York npx jest --config=jest.config.cjs --testPathIgnorePatterns e2e node_modules)
(cd web && npx vite build --outDir "$WEB_OUT" --emptyOutDir)
python3 scripts/generate_embedded_migrations.py --check db/migrations include/database/db_embedded_migrations.h
git diff --check
```

- CTest: 236 of 238 passed. `test_sod_unified` and `test_sod_voc` fail because CTest starts them without the image and model arguments they require.
- Jest: 241 of 242 passed. The daylight-saving case in `timeline-utils.spec.js` also fails on the commit before this phase.
- The web build, migration check and whitespace check passed. Clang-tidy completed with warnings and no errors.

Run CTest in a container without the development volumes. Some tests start go2rtc with the default `/etc/lightnvr/go2rtc` directory and rewrite `go2rtc.yaml` there.

## Remaining work

- **Not run** · The API contract suite, the Playwright integration suite and the Selenium tests. The environment for them has not been confirmed. `docs/api/openapi.json` and the embedded API header were updated, but not checked by the contract suite.
- **Stale specs** · `tests/contracts/mediaLifecycle.api.spec.ts` still sends `max_storage_mb`, which Phase 1 removed. Some fixtures in `tests/integration/specs/streams.ui.spec.ts` still carry it and `segment_duration`. Update them when those suites can be run.
- **Route inventory** · The two new routes are listed in `docs/api/contracts/coverage.json`. Its checker still fails because older routes, such as `/api/streams/#/rename`, have no API documentation.
- **Load (E02)** · With a quota set, usage is remeasured from the whole recordings table as often as every 5 seconds. Measure this on a large archive.
