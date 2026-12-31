export type DownloadableZone = { id: string; [key: string]: unknown }
export type DownloadableProject = {
  id: string
  zones: DownloadableZone[]
  memberAccounts?: unknown[]
  members?: string[]
  [key: string]: unknown
}

/**
 * Merge one cloud project into the local workspace.
 * Cloud membership is authoritative (including an empty list) so removed
 * members cannot retain stale local access. Pending local project/zone edits
 * remain intact until their queued upload is resolved.
 */
export function mergeDownloadedProject<T extends DownloadableProject>(
  local: T,
  cloud: T,
  pendingKeys: ReadonlySet<string>,
): T {
  const base = pendingKeys.has('project:' + local.id)
    ? local
    : { ...local, ...cloud }

  const localZoneIds = new Set(local.zones.map(zone => zone.id))
  const zones = local.zones.flatMap(zone => {
    const remoteZone = cloud.zones.find(candidate => candidate.id === zone.id)
    if (remoteZone) return [pendingKeys.has('zone:' + zone.id) ? zone : remoteZone]
    return pendingKeys.has('zone:' + zone.id) ? [zone] : []
  })
  for (const zone of cloud.zones) {
    if (!localZoneIds.has(zone.id)) zones.push(zone)
  }

  return {
    ...base,
    zones,
    // Do not use truthiness/length as a fallback: an empty cloud roster is
    // still authoritative and must clear stale local membership information.
    memberAccounts: cloud.memberAccounts ?? [],
    members: cloud.members ?? [],
  }
}


/** Hide a previously synced case when it disappears from the authenticated cloud workspace. */
export function revokeDownloadedProjectAccess<T extends DownloadableProject & {
  remoteId?: string
  syncStatus?: string
  accessRevoked?: boolean
}>(local: T, hasSyncedBefore: boolean): T {
  if (!hasSyncedBefore) return local
  return { ...local, accessRevoked: true, memberAccounts: [], members: [] }
}
