# Borrowed Instruction

Borrowed Instruction (BI) is a shared image library that everyone curates together: each label opens a visual field of the images people have given it.

This repository is public. It started on 2026-12-16 from BI's earlier private repository, without the design prototype's export.

## Run it

Use Node 24 (`nvm use` reads `.nvmrc`), then:

```bash
npm ci             # exactly what package-lock.json lists; .npmrc stops packages running code as they install
npm run dev        # local dev server at http://localhost:5173, the API included, with .env.local's settings
npm run dev:local  # the same, on the local Supabase (supabase start first), with nothing to set up
npm run lint
npm run typecheck
npm test               # the API's tests, and the repo's rules
npm run build          # type-check, then build into dist/
npm run check:build    # check dist/ for keys and inline scripts
```

The API (`src/server`, started by `api/index.ts`) runs on Vercel. Locally, `npm run dev` serves it too, from Vite's development server (`vite.dev-api.ts`, never part of a build), and its tests run it without a server. `npm run dev:local` gives the local `bi_app` a fresh random password and keeps every setting in memory; pictures load from staging's image address, since the local seed's file keys are staging's (they show once `supabase/README.md`, step 12, has run). Running `npm run test:db` takes that password away again, so start `dev:local` again after it. Its dictionary route asks Wiktionary, whose text is shared under CC BY-SA 4.0; the site credits it once, in the homepage's footer.

## The database

`supabase/` holds the local Supabase's settings and the migrations, the SQL that builds the database, run in order. The database tests need Docker and the Supabase CLI, and run only against the local copy:

```bash
supabase start          # a full local Supabase in Docker; runs every migration the first time
npm run test:db         # the database, sign-in and the email links, against the local Supabase
supabase db reset       # rebuild the local database from the migrations and the seed (the placeholder library) (then supabase stop and supabase start, or Auth's emails lose BI's templates)
supabase stop
```

Make a new migration with `supabase migration new <name>`. Never change one that's already on `main`.

Staging (`bi-staging`) and how Vercel's previews connect to it, and production (`bi-production`, at `borrowedinstruction.com`): [supabase/README.md](supabase/README.md). When something goes wrong: [INCIDENTS.md](INCIDENTS.md).

The local Supabase uses ports 443xx, not Supabase's usual 543xx: macOS lends ports from 49152 up to apps for their outgoing connections, and one taken that way stops Supabase starting. Studio is at http://127.0.0.1:44323, and the test mailbox, where Supabase Auth's emails land, at http://127.0.0.1:44324.

## The picture processor

`processor/` reads, checks and resizes uploaded pictures, in a Vercel project of its own that holds no secrets: see [processor/README.md](processor/README.md). Its packages are installed apart from the app's:

```bash
npm ci --ignore-scripts --prefix processor
npm run typecheck:processor
npm run test:processor
npm run timings:processor
```

Repo rules for people and coding agents are in [CLAUDE.md](CLAUDE.md).
