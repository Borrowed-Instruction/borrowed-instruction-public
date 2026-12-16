# The picture processor

Reads, checks and resizes the pictures people upload. Reading picture files is the riskiest code BI runs (a crafted WebP ran code in libwebp in 2023), so it runs here, in a Vercel project of its own that holds no database, Auth or R2 credentials. BI's API hands it signed links: one to read the upload, and one to write each file it makes. A flaw in the image library could reach only that one upload's links.

It's its own npm package (`sharp` is its only package) and its own Vercel project, `bi-processor`, built from this folder (Root Directory `processor`). One deployment, from `main`, serves staging's previews and production alike. It builds from the public repository, `borrowed-instruction-public`, since 2026-12-16.

## What it does

Every route is a POST that needs `Authorization: Bearer <secret>`. The shapes are in [src/contract.ts](src/contract.ts), which BI's API builds its calls from.

- **`/api/wake`** answers at once, so the processor is warm by the time the upload arrives. The API calls it as an upload starts.
- **`/api/inspect`** reads the upload (`tmp/{key}/upload`) and checks it:
  - its type from its first bytes (JPEG, PNG or WebP), which sharp must agree with. GIF isn't taken for now (Sahor, 2026-12-13). AVIF isn't taken (Sahor, 2026-11-17): a large one needs nearly all of a function's 2 GB to make. It's refused as `type`, and the upload panel says so.
  - its size, its pixels and its frames, from its header, before any pixel is decoded
  - then its two hashes, from the first frame the right way up: a 64-bit difference hash for duplicates, and PDQ for blocked files ([src/dhash.ts](src/dhash.ts), [src/pdq.ts](src/pdq.ts))

  It answers the facts, the hashes and the file's SHA-256, and writes nothing.
- **`/api/make`**, once the duplicate check has passed, reads the upload again. If its SHA-256 isn't the one inspect answered, it writes nothing: the uploader's link could still have written a different file. Otherwise it writes:
  - the original, re-encoded in its own format, the right way up, in sRGB, with no metadata (location included), at `f/{key}/original.{ext}` in the originals bucket
  - the web sizes as WebP, 320, 640, 1280 and 2048 pixels wide but never wider than the original, animated where the original is, at `w{version}/{key}/{width}.webp` in the web bucket, kept for a year
  - and it answers the stored original's facts and the main colour (`tone`, `hue`), worked out as Justin's prototype does

A file it won't take answers 422 with `{ "ok": false, "refused": … }`: `type`, `bytes`, `pixels`, `frames`, `unreadable`, `missing` or `changed`. Other answers:
- 400: a malformed call
- 401: no secret, or the wrong one
- 502: R2 failing. Every write is waited for before answering, but some files may have been written; the API treats them as not there, and the draft's erasing deletes them.
- 503: not set up, sharp's readers not locked, or time running out before writing (`make` writes nothing after 45 seconds)
- 500: anything unexpected, with the details only in the logs. Vercel cutting a call off (60 seconds, or out of memory) also comes back as a 5xx.

The API treats every answer but 200 and 422 as a failure to retry or give up on, never as a refusal. Logs never carry a link or a file key.

## Precautions

- sharp may read only BI's three formats. Every other reader it has (GIF, AVIF and HEIC, SVG, TIFF, PDF and the rest) is switched off as the processor starts ([src/image.ts](src/image.ts)), so a file that fools the first-bytes check still can't reach them. It then checks that an SVG, a TIFF and an AVIF are refused, and answers 503 to everything if they aren't: switching readers off fails silently if a later sharp renames them.
- Limits: the caller's (the database's settings: 25 MB, 40 megapixels a frame, 200 frames), under the processor's own ceilings (50 MB, 100 megapixels, 1,000 frames, and 50 megapixels across an animation's frames, such as 100 frames of 800 x 600). sharp is told them again.
- sharp's strictest setting for damaged files, and no cache kept between requests.
- Links must be signed links at R2's address for BI's account, to BI's own paths, all for one file key, and only the four web widths. The original can only go beside the upload, never to the web bucket. No redirects are followed, and every read and write has a time limit. Bucket names aren't checked: only BI's API holds the keys that sign links, and its token reaches only BI's four buckets.
- Lint keeps the processor's own code from Node's file, process and network modules.
- Fluid compute is off (`vercel.json`), so each copy of the function handles one picture at a time.

## Settings (in the `bi-processor` Vercel project)

| Name | What | Where |
|---|---|---|
| `STAGING_SECRET` | The secret staging's previews send: 64 hex digits, from `openssl rand -hex 32` | Production only, sensitive |
| `PRODUCTION_SECRET` | The secret production sends, from the alpha | Production only, sensitive |
| `R2_ACCOUNT_ID` | BI's Cloudflare account id (32 hex digits), not secret | Production only |

Only the processor's production deployment (from `main`) is ever called, by staging's previews and production alike, so its own previews get no settings and answer 503. That keeps the secrets out of every branch's build. Until there's a secret and the account id, every route answers 503. A setting that's there but malformed stops the processor starting.

## Setting up the Vercel project (Sahor, once, after this folder is on `main`)
- **Create it** from the repo, named `bi-processor`, with Root Directory `processor` and no framework.
- **Settings:** the table above, for Production only.
- **Deployment protection:** Standard. Previews need a Vercel login; the production address answers only callers with a secret.
- **Security** (Settings, then Security): Build Logs and Source Protection on, so its source and logs stay private; Git Fork Protection on; Protected Sourcemaps on. Both of the first two were off on the new project (2026-11-18).
- **Function CPU:** Standard (2 GB, one processor). At 40 megapixels, the most BI takes, a JPEG takes about 0.4 GB to make, a PNG 0.3 GB and a WebP 0.8 GB (measured 2026-11-17).
- **Skip builds** unless `processor/` changed: Ignored Build Step, Custom, `git diff HEAD^ HEAD --quiet -- .` (it runs inside `processor/`; the folder preset would look for `processor/processor`). Every push to the repo would otherwise build both projects.
- **Firewall:** a rule that denies every request but a POST to `/api/wake`, `/api/inspect` or `/api/make`, so stray requests are turned away before they start the function.

## Set up (2026-11-17 to 2026-11-20)
`bi-processor` is at https://bi-processor.vercel.app, in the team "borrowed instruction core", with the steps above. Staging's previews call it with `PROCESSOR_URL` and `PROCESSOR_SECRET` (BI's project, Preview only). Its type definitions (`@types/node`, a dev package at the app's version) are there so Vercel's own type check of the function passes.

## Run it

From the repo's root, with the app's packages installed (for TypeScript and Vitest):

```bash
npm ci --ignore-scripts --prefix processor
npm run typecheck:processor
npm run test:processor
npm run timings:processor                          # photo-like pictures made in memory
SAMPLES=/path/to/photos npm run timings:processor  # real files; nothing is written to the folder
```

GitHub runs the type check, the tests and a package audit on every pull request (the Processor job), and the timings when `processor/` changes.

## Not yet

- PDQ is written from Meta's published algorithm. It has to agree with Meta's own examples (`facebook/ThreatExchange`, `pdq/data`) before any outside hash list is used; until then BI's hashes only have to agree with each other.
- PDQ's eight turned and flipped versions, so a blocked picture uploaded on its side still matches.
