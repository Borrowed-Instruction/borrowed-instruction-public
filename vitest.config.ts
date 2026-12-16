import { defineConfig } from 'vitest/config'

// Five sets of tests:
// - "unit" runs before the build (npm test), the browser code's helpers (tests/web) included
// - "build" checks the built browser files in dist/ after it (npm run check:build)
// - "db" runs against the local Supabase, started with `supabase start` (npm run test:db): the
//   database, sign-in and the email links. Its files run one at a time, because they share it.
// - "processor" tests the picture processor (npm run test:processor), once its own packages are
//   installed (npm ci --ignore-scripts --prefix processor)
// - "timings" measures it on sample pictures (npm run timings:processor); never part of a check
export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          environment: 'node',
          include: ['tests/api/**/*.test.ts', 'tests/config/**/*.test.ts', 'tests/server/**/*.test.ts', 'tests/web/**/*.test.ts'],
        },
      },
      { test: { name: 'build', environment: 'node', include: ['tests/build/**/*.test.ts'] } },
      {
        test: {
          name: 'db',
          environment: 'node',
          include: ['tests/db/**/*.test.ts'],
          globalSetup: ['tests/db/global-setup.ts'],
          fileParallelism: false,
        },
      },
      {
        test: { name: 'processor', environment: 'node', include: ['processor/tests/**/*.test.ts'], testTimeout: 30_000 },
      },
      {
        test: {
          name: 'timings',
          environment: 'node',
          include: ['processor/bench/**/*.test.ts'],
          testTimeout: 1_800_000,
          fileParallelism: false,
        },
      },
    ],
  },
})
