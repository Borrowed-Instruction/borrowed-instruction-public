// The job runner's clock: a Cloudflare Worker that calls production's GET /api/jobs/run every minute,
// since Vercel Hobby runs crons once a day at most. Plain JavaScript, so it can be pasted into
// Cloudflare's editor as it is. It has no fetch handler: nothing can call it from outside.
//
// Its settings, both Cloudflare secrets:
//   CRON_SECRET    production's CRON_SECRET, the same value as in Vercel
//   VERCEL_BYPASS  only while production is behind Vercel's login: the project's bypass secret

// Written here, not a setting, so the secret can't be sent anywhere else by changing one.
const runnerAddress = 'https://borrowedinstruction.com/api/jobs/run'

export async function callRunner(env) {
  if (!env.CRON_SECRET) throw new Error('CRON_SECRET is not set')
  const headers = { Authorization: `Bearer ${env.CRON_SECRET}` }
  if (env.VERCEL_BYPASS) headers['x-vercel-protection-bypass'] = env.VERCEL_BYPASS

  // A redirect isn't followed: it would carry the secrets to another address.
  const response = await fetch(runnerAddress, { headers, redirect: 'manual', signal: AbortSignal.timeout(100_000) })
  // Throwing marks the run as failed in Cloudflare. The status only: never the answer or a header.
  if (response.status !== 200) throw new Error(`The runner answered ${response.status}`)
}

export default {
  async scheduled(_controller, env) {
    await callRunner(env)
  },
}
