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
- `app_state` remains a deliberate recovery snapshot of the prototype UI state. It is updated in the same transaction as relational writes and is not used as the normal read source after the one-time migration marker is set.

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
