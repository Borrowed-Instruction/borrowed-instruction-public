// Vercel's entry point for the processor. vercel.json sends every /api/... address here, and Vercel
// runs this file as one function, in London, so a wake call warms the same function that then does
// the work. The settings are checked as it starts: a malformed one throws here, and it doesn't start.
import { createApp } from '../src/app.js'
import { loadSettings } from '../src/settings.js'

const app = createApp({
  settings: loadSettings(process.env),
  fetch: (request) => fetch(request),
  log: (entry) => console.log(JSON.stringify(entry)),
})

export default {
  fetch(request: Request): Promise<Response> {
    return app(request)
  },
}
