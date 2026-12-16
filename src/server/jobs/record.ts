// Copies the record of changes (visibility_events) out of the database, to the locked record bucket:
// one object per change, named by its sequence number, never overwritten. After a restore from
// backup, the changes made since can be applied again from there (architecture doc, foundation 11).
import { sql } from '../db/database.js'
import type { ScheduleDatabase } from '../routes/define-route.js'
import { eventKey, type Storage } from '../storage/storage.js'

type EventRow = {
  seq: string
  kind: string
  target_type: string
  target_id: string
  old_value: string | null
  new_value: string | null
  created_at: Date | string
}

export const recordLimits = { batch: 100 } as const

/** Copies waiting changes, oldest first, while there's time. Answers how many were copied. */
export async function copyRecord(db: ScheduleDatabase, storage: Storage, timeLeft: () => boolean): Promise<number> {
  let copied = 0
  while (timeLeft()) {
    const events = await db.asRunner((tx) =>
      tx.query<EventRow>(
        sql`select seq, kind, target_type, target_id, old_value, new_value, created_at
            from private.events_to_copy(${recordLimits.batch})`,
      ),
    )
    const written: string[] = []
    try {
      for (const event of events) {
        if (!timeLeft()) break
        const body = JSON.stringify({
          seq: String(event.seq),
          kind: event.kind,
          targetType: event.target_type,
          targetId: String(event.target_id),
          oldValue: event.old_value,
          newValue: event.new_value,
          createdAt: new Date(event.created_at).toISOString(),
        })
        const key = eventKey(String(event.seq))
        if ((await storage.putNew('record', key, body, 'application/json')) === 'exists') {
          // A copy made by a run that stopped before marking it is the same change, word for word.
          // Anything else means the numbers were reused, as after a restore from backup: stop, so
          // /api/health alerts, rather than mark a change copied that isn't in the record.
          if ((await storage.read('record', key)) !== body) {
            throw new Error(`The record bucket already holds a different change numbered ${String(event.seq)}.`)
          }
        }
        written.push(String(event.seq))
      }
    } finally {
      // What was written is marked even if a later one failed, so it isn't written again.
      if (written.length > 0) {
        await db.asRunner((tx) => tx.query(sql`select private.mark_events_copied(${written}::bigint[])`))
        copied += written.length
      }
    }
    if (written.length < recordLimits.batch) break
  }
  return copied
}
