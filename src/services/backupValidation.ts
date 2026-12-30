/**
 * Validate globally unique non-empty IDs before importing a structured backup.
 * IDs are global primary keys in the relational local database.
 */
export function hasUniqueIds(items: readonly unknown[]): boolean {
  const ids: string[] = []
  for (const item of items) {
    if (!item || typeof item !== 'object' || !('id' in item)) return false
    const id = (item as { id?: unknown }).id
    if (typeof id !== 'string' || !id.trim()) return false
    ids.push(id)
  }
  return new Set(ids).size === ids.length
}
