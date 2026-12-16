// Whether a request comes from the scheduler: it sends `Authorization: Bearer <CRON_SECRET>`. Both
// sides are hashed first, so the comparison takes the same time whatever was sent, and gives away
// neither the secret nor its length.
import { createHash, timingSafeEqual } from 'node:crypto'

const digest = (value: string) => createHash('sha256').update(value, 'utf8').digest()

export function isScheduleCall(authorization: string | undefined, secret: string): boolean {
  if (authorization === undefined || secret === '') return false
  return timingSafeEqual(digest(authorization), digest(`Bearer ${secret}`))
}
