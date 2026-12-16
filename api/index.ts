// Vercel's entry point for the API. vercel.json sends every /api/... address here, and Vercel runs
// this file as one function, in London. The settings are checked as it starts: if one is wrong, it
// throws here and the API doesn't start.
import { waitUntil } from '@vercel/functions'
import { buildApp, type Services } from '../src/server/app.js'
import { createAuth } from '../src/server/auth/supabase-auth.js'
import { deleteCachedByTag } from '../src/server/cache-purge.js'
import { createDatabase, createRunnerDatabase } from '../src/server/db/database.js'
import { routes } from '../src/server/routes/index.js'
import { createProcessorClient } from '../src/server/processor.js'
import { loadSettings } from '../src/server/settings.js'
import { createImageCache } from '../src/server/storage/image-cache.js'
import { createR2Storage, createUploadLinks } from '../src/server/storage/r2.js'

const settings = loadSettings(process.env)

// Until a deployment has Supabase's settings, sign-in and the database are off: routes that need
// them answer 503, and everything else works. The outbox runner, likewise, until it has its own.
const services: Services = {
  auth: settings.supabase == null ? null : createAuth({ url: settings.supabase.url, secretKey: settings.supabase.secretKey }),
  db: settings.supabase == null ? null : createDatabase({ connectionString: settings.supabase.databaseUrl }),
  runner: settings.runner == null ? null : createRunnerDatabase({ connectionString: settings.runner.databaseUrl }),
  cronSecret: settings.runner?.cronSecret ?? null,
  deleteCached: deleteCachedByTag,
  // Cloudflare R2: until its settings exist, file jobs and the record of changes wait.
  storage: settings.storage == null ? null : createR2Storage(settings.storage),
  // Cloudflare's cache at the image address: set up with R2 (settings.ts makes sure), and cleared by
  // every file job.
  imageCache: settings.images == null ? null : createImageCache(settings.images),
  // Uploads: signed links (from R2's settings) and the picture processor. Without both, they answer 503.
  uploadLinks: settings.storage == null ? null : createUploadLinks(settings.storage),
  processor: settings.processor == null ? null : createProcessorClient(settings.processor),
  // Work after the answer, such as making an upload's files: Vercel keeps the function running for it.
  background: (work) => waitUntil(work),
}

const app = buildApp(routes, settings, services)

export default {
  fetch(request: Request): Response | Promise<Response> {
    return app.fetch(request)
  },
}
