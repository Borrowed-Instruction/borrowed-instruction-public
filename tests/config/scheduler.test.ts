// scheduler/worker.js holds the runner's secret outside Vercel: where it sends it is pinned here.
import { afterEach, describe, expect, it, vi } from 'vitest'
import worker, { callRunner } from '../../scheduler/worker.js'

const secret = 'a'.repeat(32)

function answering(status: number) {
  const send = vi.fn(async (_address: string, _init: RequestInit) => new Response(null, { status }))
  vi.stubGlobal('fetch', send)
  return send
}

describe('the scheduler', () => {
  afterEach(() => vi.unstubAllGlobals())

  it("calls production's runner with the secret, and follows no redirect", async () => {
    const send = answering(200)
    await worker.scheduled({}, { CRON_SECRET: secret })
    expect(send).toHaveBeenCalledTimes(1)
    const [address, init] = send.mock.calls[0]!
    expect(address).toBe('https://borrowedinstruction.com/api/jobs/run')
    expect(init.redirect).toBe('manual')
    expect(init.headers).toEqual({ Authorization: `Bearer ${secret}` })
  })

  it("adds Vercel's bypass secret only when it's set", async () => {
    const send = answering(200)
    await callRunner({ CRON_SECRET: secret, VERCEL_BYPASS: 'b'.repeat(32) })
    expect(send.mock.calls[0]![1].headers).toEqual({
      Authorization: `Bearer ${secret}`,
      'x-vercel-protection-bypass': 'b'.repeat(32),
    })
  })

  it('sends nothing without the secret', async () => {
    const send = answering(200)
    await expect(callRunner({})).rejects.toThrow('CRON_SECRET is not set')
    expect(send).not.toHaveBeenCalled()
  })

  it.each([302, 401, 500])('fails the run on a %i, naming only the status', async (status) => {
    answering(status)
    await expect(callRunner({ CRON_SECRET: secret })).rejects.toThrow(new Error(`The runner answered ${status}`))
  })
})
