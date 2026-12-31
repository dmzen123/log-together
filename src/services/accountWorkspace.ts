export type AccountWorkspaceDatabaseNames = {
  nativeDatabaseName: string
  browserDatabaseName: string
}

const LEGACY_NATIVE_DATABASE_NAME = 'log_together'
const LEGACY_BROWSER_DATABASE_NAME = 'log-together-local'

/**
 * Selects the legacy workspace for the first account on a device, and a
 * deterministic account-specific workspace for every different account.
 */
export async function resolveAccountWorkspaceDatabaseNames(
  userId: string,
  legacyOwnerUserId: string | null,
): Promise<AccountWorkspaceDatabaseNames> {
  if (!userId.trim()) throw new Error('無法識別登入帳號，未切換本機資料空間')
  if (!legacyOwnerUserId || legacyOwnerUserId === userId) {
    return {
      nativeDatabaseName: LEGACY_NATIVE_DATABASE_NAME,
      browserDatabaseName: LEGACY_BROWSER_DATABASE_NAME,
    }
  }

  const digest = await globalThis.crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(userId),
  )
  const suffix = Array.from(new Uint8Array(digest).slice(0, 16), value =>
    value.toString(16).padStart(2, '0'),
  ).join('')

  return {
    nativeDatabaseName: `log_together_u_${suffix}`,
    browserDatabaseName: `log-together-local-u-${suffix}`,
  }
}
