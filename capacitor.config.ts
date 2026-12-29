import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'io.github.dmzen123.logtogether',
  appName: 'LOG TOGETHER',
  webDir: 'dist',
  android: {
    // Required by the background-geolocation plugin to keep Android callbacks alive.
    useLegacyBridge: true
  },
  plugins: {
    CapacitorSQLite: {
      androidIsEncryption: true,
      iosIsEncryption: true,
      iosKeychainPrefix: 'io.github.dmzen123.logtogether'
    }
  }
};

export default config;
