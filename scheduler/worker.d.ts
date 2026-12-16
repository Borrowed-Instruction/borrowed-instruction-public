export type SchedulerEnv = { CRON_SECRET?: string; VERCEL_BYPASS?: string }
export function callRunner(env: SchedulerEnv): Promise<void>
declare const worker: { scheduled(controller: unknown, env: SchedulerEnv): Promise<void> }
export default worker
