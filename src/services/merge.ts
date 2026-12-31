export type SyncFieldConflict = {
  fieldName: string
  localValue: unknown
  remoteValue: unknown
  localUpdatedAt?: string
  remoteUpdatedAt?: string
}

export type ThreeWayMergeResult<T extends Record<string, unknown>> = {
  merged: T
  conflicts: SyncFieldConflict[]
}

/**
 * Compare JSON-compatible sync values independent of object key insertion order.
 * Arrays remain order-sensitive because their order is meaningful in records.
 */
function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    return a.every((value, index) => sameValue(value, b[index]))
  }
  const aRecord = a as Record<string, unknown>
  const bRecord = b as Record<string, unknown>
  const aKeys = Object.keys(aRecord).sort()
  const bKeys = Object.keys(bRecord).sort()
  if (aKeys.length !== bKeys.length || aKeys.some((key, index) => key !== bKeys[index])) return false
  return aKeys.every(key => sameValue(aRecord[key], bRecord[key]))
}

/** Merge independent field edits and report only fields changed on both sides. */
export function mergeThreeWay<T extends Record<string, unknown>>(
  base: T,
  local: T,
  remote: T,
  timestamps: { localUpdatedAt?: string; remoteUpdatedAt?: string } = {},
): ThreeWayMergeResult<T> {
  const merged: Record<string, unknown> = { ...remote }
  const conflicts: SyncFieldConflict[] = []
  const fields = new Set([...Object.keys(base), ...Object.keys(local), ...Object.keys(remote)])
  for (const fieldName of fields) {
    const before = base[fieldName]
    const localValue = local[fieldName]
    const remoteValue = remote[fieldName]
    const localChanged = !sameValue(localValue, before)
    const remoteChanged = !sameValue(remoteValue, before)
    if (localChanged && remoteChanged && !sameValue(localValue, remoteValue)) {
      conflicts.push({ fieldName, localValue, remoteValue, ...timestamps })
    } else if (localChanged) {
      merged[fieldName] = localValue
    }
  }
  return { merged: merged as T, conflicts }
}

/** Import remote rows by stable ID without overwriting an existing local copy. */
export function mergeByIdPreservingLocal<T extends { id: string }>(local: T[], remote: T[]): T[] {
  const merged = [...local]
  const knownIds = new Set(local.map(item => item.id))
  for (const item of remote) {
    if (!knownIds.has(item.id)) {
      merged.push(item)
      knownIds.add(item.id)
    }
  }
  return merged
}


/** Fail closed when an update's cloud row is missing or hidden by RLS. */
export function requireRemoteRowForUpdate<T>(rows: T[]): T {
  if (!rows.length) {
    throw new Error('雲端資料已不存在或目前帳號已失去存取權；為避免重新建立已刪除資料或覆蓋權限變更，已停止這筆更新。請重新下載案件確認。')
  }
  return rows[0]
}
