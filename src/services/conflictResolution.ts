export type ConflictResolutionChoice = 'local' | 'remote' | 'merged'
export type ConflictQueueStatus = 'pending' | 'conflict'

/** Requeue an entity only after its final unresolved field conflict is handled. */
export function nextQueueStatusAfterConflictResolution(
  resolution: ConflictResolutionChoice,
  remainingUnresolved: number,
): ConflictQueueStatus {
  return resolution !== 'merged' && remainingUnresolved <= 0 ? 'pending' : 'conflict'
}
