// How the upload routes answer the database's refusals: the upload steps' own messages are passed on,
// one Postgres raised itself never is.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { ApiError } from '../../src/server/errors.js'
import { checkBudget, leastMakeTime, refusalsInWords } from '../../src/server/routes/uploads.js'
import { processorTimeouts } from '../../src/server/processor.js'

/** An error shaped as the database driver gives it. */
function refusal(code: string, message: string, routine: string): Error {
  return Object.assign(new Error(message), { code, routine })
}

async function answerFor(error: Error): Promise<unknown> {
  return refusalsInWords(async () => {
    throw error
  }).catch((caught: unknown) => caught)
}

describe('the database\'s refusals', () => {
  it('pass on the upload steps\' own messages', async () => {
    const answer = await answerFor(refusal('22023', 'A link starts with http:// or https://.', 'exec_stmt_raise'))
    expect(answer).toBeInstanceOf(ApiError)
    expect(answer).toMatchObject({ status: 400, message: 'A link starts with http:// or https://.' })
  })

  it('never pass on a message Postgres raised itself', async () => {
    const answer = await answerFor(refusal('22023', 'cannot extract elements from a scalar', 'jsonb_array_elements'))
    expect(answer).toMatchObject({ status: 400, message: 'The request is not valid.' })
    const outOfOrder = await answerFor(refusal('BI409', 'anything', 'somewhere_else'))
    expect(outOfOrder).toMatchObject({ status: 409, message: 'That upload isn\'t ready for that.' })
  })

  it('leave every other error as it was', async () => {
    const other = refusal('23505', 'duplicate key value violates unique constraint', '_bt_check_unique')
    expect(await answerFor(other)).toBe(other)
  })
})

describe('the check route\'s time', () => {
  it('leaves room for a try at making the files, and ends 5 seconds before the API\'s own limit', () => {
    const config = JSON.parse(readFileSync(new URL('../../vercel.json', import.meta.url), 'utf8')) as {
      functions: Record<string, { maxDuration: number }>
    }
    expect(checkBudget + 5_000).toBeLessThanOrEqual((config.functions['api/index.ts']?.maxDuration ?? 0) * 1000)
    expect(processorTimeouts.inspect + leastMakeTime).toBeLessThan(checkBudget)
  })
})
