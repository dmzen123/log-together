import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'io.github.dmzen123.logtogether',
  appName: 'LOG TOGETHER',
  webDir: 'dist',
  plugins: {
    CapacitorSQLite: {
      androidIsEncryption: true,
      iosIsEncryption: true,
      iosDatabaseLocation: 'Library/CapacitorDatabase',
      iosKeychainPrefix: 'io.github.dmzen123.logtogether'
    }
  }
};

export default config;
