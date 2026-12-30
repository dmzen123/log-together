# Local database architecture

## Selected native database

- Native Android/iOS: `@capacitor-community/sqlite` 9.x with SQLCipher.
- Browser preview: keep the existing IndexedDB adapter. Do not silently treat browser storage as encrypted SQLite.
- Encryption: SQLCipher database encryption is enabled in `capacitor.config.ts` for Android and iOS.
- Passphrase: generate 256 bits from the platform cryptographic random source at first launch and pass it directly to the SQLite plugin's secure-secret API. Never place it in source code, localStorage, Preferences, or the app-state row.
- The SQLite plugin stores the passphrase in its native secure store (Android Keystore-backed encrypted preferences; iOS Keychain). No second secure-storage plugin is required for the database key.

## Current implementation

- `src/services/database/schema.ts`: versioned relational schema for accounts, cases, case members, zones, observations, edit history, species catalog, option lists, photos, GPS tracks/points, attendance, sync queue, and field-level conflicts.
- `src/services/database/migrations.ts`: applies schema statements and default habitat/behavior values in a transaction; records the schema version only after success.
- `src/services/storage.ts`: selects IndexedDB in browser builds and the native SQLCipher plugin in Capacitor native builds. On native, it migrates the old `AppData` snapshot into normalized tables and thereafter reads/writes projects, members, zones, observations, history, and selectable options relationally.
- `app_state` remains a deliberate recovery snapshot of the prototype UI state. It is updated in the same transaction as relational writes and is not used as the normal read source after the one-time migration marker is set. GPS point history is intentionally excluded from this snapshot because it is stored in the dedicated point table.

## GPS large-track storage and read strategy

- GPS points are stored independently from workspace metadata: IndexedDB uses the `gps_track_points` store; native SQLite uses the relational `gps_track_points` table.
- Normal app startup loads track metadata and point counts, not every coordinate. IndexedDB counts use a cursor without materializing a full point array; native SQLite uses `GROUP BY track_id`.
- Track pages use keyset pagination by `(track_id, sequence_no, id)` in IndexedDB and the unique `(track_id, sequence_no)` key in SQLite, not repeated `OFFSET` scans. The ID tie-breaker also keeps legacy browser databases with duplicate sequence numbers readable without skipping points. Resume reads only the last point for that track.
- Opening one track reads its pages and retains only a bounded map sample (about 2,500 vertices), the latest eight points, and bounds calculated across every point. The map sample is display-only; it never replaces stored coordinates.
- New GPS points are appended in a serialized storage queue. A permanent write failure blocks later queued points and pauses recording rather than silently continuing with an uncertain sequence. Location callbacks older than the last committed point are ignored so sequence order remains chronological. The live map cache retains regular samples plus the latest endpoint; it does not grow with every recorded coordinate.
- Merge reads each source track in recorded-time order through a dedicated compound index and performs a bounded two-way merge. It compares the number of points written with fresh source counts and verifies the committed destination count before marking the new track completed. The destination remains hidden until all point batches commit; failure cleanup removes only incomplete destination points. Source tracks are never modified. An interrupted merge is marked with a private pending prefix; the next app launch removes its partial points and keeps the failed destination hidden.
- GPX/KML export and JSON backup read keyset pages and include every stored coordinate; a missing page before the backup cutoff aborts the backup instead of silently producing an incomplete file. The map-only sample is never exported. Browser downloads still assemble a Blob for the final file, so very large exports need sufficient temporary device memory. Backup restore explicitly replaces the GPS point store with the validated complete backup; ordinary metadata saves preserve the independent point store.
- Cloud/manual synchronization is not enabled in this build. The `sync_queue` and conflict tables are schema foundations only; no current sync workflow reads or writes GPS points. Future sync must use full-fidelity paged reads, never the map sample.
## Android GPS integration check

- The Android build workflow runs `npm run build` followed by `npx cap sync android` before Gradle compilation so Capacitor registers the SQLCipher, local-notification, and background-geolocation plugins in the native project. After pulling code locally, run `npm install` and `npx cap sync android` before opening/building the Android project; the generated plugin registration files are produced by sync.
- The background-geolocation plugin contributes Android location and foreground-service permissions through its manifest. The app requests notification permission before starting a track; without it, the UI explicitly warns that only foreground location can be relied on.
- Background location is active only while a user-started track is recording. Pause and stop remove the watcher; a permission denial or inability to recover the last point pauses the track rather than leaving a false recording state.

## Native dependency installation milestone

The native plugin must be added to the local project and synced into the Android platform before a device build can use the native adapter:

```bash
npm install @capacitor-community/sqlite@9.0.0
npx cap sync android
```

This dependency installation is intentionally separate from the current browser CI build. The browser build can verify the TypeScript adapter and schema code, but cannot prove that the Android native plugin works on a physical device.

## Safety requirements

- Do not fall back from a failed native SQLite open/write to localStorage. A second store could diverge and hide data loss.
- Do not clear the legacy localStorage key after migration. It remains a recovery copy until a verified migration and backup process is implemented.
- Do not mark the database encrypted unless the plugin reports that the encryption configuration is enabled and a secure secret has been stored.
- A native device test must verify first launch, app restart, offline create/edit, and persistence after force-closing the app before this storage layer is treated as production-ready.


## GPS physical-device acceptance checklist

The automated Android build verifies plugin registration and native compilation, but cannot emulate real GPS hardware or Android power-management behavior. Before treating GPS as production-ready, verify on a physical Android phone:

1. Start a track outdoors and confirm coordinates, timestamps, accuracy, and point count advance.
2. Lock the screen while recording with notification permission granted; confirm the persistent notification remains and points continue to arrive.
3. Pause and confirm the count stops; resume and confirm sequence numbers continue without duplicates.
4. Stop, force-close, reopen, and confirm the completed track and full point count remain.
5. Deny notification/location permission and confirm the app warns or pauses instead of showing a misleading active recording.
6. Export GPX and KML and compare their point totals with the stored count; import a full backup on a separate test profile/device and verify counts and map route.
7. Merge two tracks with overlapping timestamps; verify chronological output, unchanged source tracks, and correct output count.
