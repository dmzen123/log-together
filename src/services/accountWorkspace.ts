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
/** Read the persisted workspace selector without silently falling back to another account. */
export function parseActiveWorkspaceUserId(raw: string): string {
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    throw new Error('本機帳號資料索引格式錯誤')
  }
  if (!value || typeof value !== 'object' || typeof (value as { userId?: unknown }).userId !== 'string' || !(value as { userId: string }).userId.trim()) {
    throw new Error('本機帳號資料索引缺少有效帳號')
  }
  return (value as { userId: string }).userId
}


/**
 * Claim identity-less data created before account login by the first account
 * that binds the legacy device workspace. Records with a different named
 * author are left untouched because their identity cannot be safely inferred.
 */
export function claimLegacyWorkspaceOwnership<
  P extends { creatorUserId?: string; memberAccounts?: Array<{ userId: string; nickname: string; role: string }>; members?: string[] },
  R extends { authorUserId?: string; authorNicknameSnapshot?: string },
  T extends { projects: P[]; records: R[] },
>(data: T, userId: string, accountName: string, nickname = accountName): T {
  const displayName = nickname.trim() || accountName
  let changed = false
  const projects = data.projects.map(project => {
    if (project.creatorUserId || project.memberAccounts?.length) return project
    changed = true
    return {
      ...project,
      creatorUserId: userId,
      memberAccounts: [{ userId, nickname: displayName, role: 'owner' }],
      members: [displayName],
    } as P
  })
  const records = data.records.map(record => {
    if (record.authorUserId || (record.authorNicknameSnapshot && record.authorNicknameSnapshot !== '目前使用者' && record.authorNicknameSnapshot !== displayName && record.authorNicknameSnapshot !== accountName)) return record
    changed = true
    return {
      ...record,
      authorUserId: userId,
      authorNicknameSnapshot: displayName,
    } as R
  })
  return changed ? { ...data, projects, records } : data
}
