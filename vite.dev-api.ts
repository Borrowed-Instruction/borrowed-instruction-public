// `npm run dev` serves BI's API too, on this machine only. Vite's development server hands every
// /api/ request to the same app Vercel runs (api/index.ts), loaded through Vite's module runner so
// its TypeScript runs as it is, and reloaded when a file changes. It's never part of a build
// (apply: 'serve'), so nothing here reaches Vercel or the browser files.
import type { IncomingMessage, ServerResponse } from 'node:http'
import { isRunnableDevEnvironment, loadEnv, type Plugin } from 'vite'

type Api = { fetch(request: Request): Response | Promise<Response> }

/** The largest request body passed on: well above any JSON the API takes. */
export const maxDevBody = 1_000_000

export function devApi(): Plugin {
  return {
    name: 'bi-dev-api',
    apply: 'serve',
    config(_, { mode }) {
      // The API's settings, from .env.local (for the local Supabase), as Vercel gives them to the
      // function. They stay in this process: only VITE_ settings reach the browser, and
      // vite.config.ts checks those against its list.
      for (const [name, value] of Object.entries(loadEnv(mode, process.cwd(), ''))) {
        if (process.env[name] === undefined) process.env[name] = value
      }
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url === undefined || !req.url.startsWith('/api/')) return next()
        const environment = server.environments.ssr
        if (environment === undefined || !isRunnableDevEnvironment(environment)) {
          return next(new Error("Vite's server environment can't run the API."))
        }
        environment.runner
          .import('/api/index.ts')
          .then(async (module) => {
            const api = (module as { default: Api }).default
            await sendResponse(await api.fetch(await toRequest(req)), res)
          })
          .catch(next)
      })
    },
  }
}

/** Node's request as the web Request the API takes. */
export async function toRequest(req: IncomingMessage): Promise<Request> {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`)
  const headers = new Headers()
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined) continue
    for (const one of Array.isArray(value) ? value : [value]) headers.append(name, one)
  }
  const method = req.method ?? 'GET'
  if (method === 'GET' || method === 'HEAD') return new Request(url, { method, headers })
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
    size += bytes.length
    if (size > maxDevBody) throw new Error('That request is larger than the development server passes on.')
    chunks.push(bytes)
  }
  return new Request(url, { method, headers, body: Buffer.concat(chunks) })
}

/** The API's web Response, written to Node's response, every cookie kept. */
export async function sendResponse(response: Response, res: ServerResponse): Promise<void> {
  res.statusCode = response.status
  response.headers.forEach((value, name) => {
    if (name !== 'set-cookie') res.setHeader(name, value)
  })
  const cookies = response.headers.getSetCookie()
  if (cookies.length > 0) res.setHeader('set-cookie', cookies)
  res.end(Buffer.from(await response.arrayBuffer()))
}
