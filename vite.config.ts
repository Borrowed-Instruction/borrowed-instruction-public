import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'
import { devApi } from './vite.dev-api.ts'

// The only VITE_ settings the browser build may use. Vite builds every VITE_ setting into the
// browser files, where anyone can read it, so a setting goes here only once Sahor agrees it's
// safe to publish, such as the Turnstile site key. None yet.
const browserSafeSettings: readonly string[] = []

// Vercel adds its own VITE_VERCEL_ settings to every build of a Vite project: the deployment's
// address, branch and commit. They aren't secret, and reach the browser files only if code reads them.
const isVercelsOwn = (name: string) => name.startsWith('VITE_VERCEL_')

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const unlisted = Object.keys(loadEnv(mode, process.cwd(), 'VITE_')).filter(
    (name) => !browserSafeSettings.includes(name) && !isVercelsOwn(name),
  )
  if (unlisted.length > 0) {
    throw new Error(
      `These VITE_ settings aren't on the browser-safe list in vite.config.ts: ${unlisted.join(', ')}`,
    )
  }

  return {
    // devApi serves /api/ from the development server only (npm run dev), never in a build.
    plugins: [react(), devApi()],
    build: {
      // Never inline assets as data: addresses; the Content Security Policy in vercel.json doesn't allow them.
      assetsInlineLimit: 0,
    },
  }
})
