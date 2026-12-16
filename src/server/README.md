Server code: the Hono API run by Vercel Functions, the only part that talks to the database, storage and email. Browser code never imports anything here.

- `app.ts` builds the API from the route table, and runs the checks every request passes.
- `routes/define-route.ts` makes a route; `routes/index.ts` is the route table, the list of every route.
- `cross-site.ts` is the check that a write comes from BI itself.
- `settings.ts` declares and checks every setting the API reads, as it starts.
- `errors.ts` holds `ApiError`, for answers a route gives on purpose.
- `auth/` is sign-in. `auth/supabase-auth.ts` is the only link to Supabase Auth; `auth/session.ts` is the session step, which checks and refreshes the session for routes that need it; `auth/cookies.ts` makes the two session cookies.
- `dictionary.ts` looks a word up on Wiktionary for `GET /api/define` (`routes/define.ts`), the first route Vercel's CDN caches. A route caches by declaring `cache` in `defineRoute`; `app.ts` adds the headers.
- `visitor.ts` reads the visitor's own address, which goes to Supabase Auth with every call.
- `routes/auth.ts` signs people in and out, from a password or an email link, and asks for a password-reset email (`POST /api/auth/reset`, one answer whatever the address); `routes/me.ts` says who the caller is, draws a new username, and changes one thing at a time (`PATCH /api/me`: a typed username, or a new password).
- `data/` holds the data functions: each takes the request's transaction and returns named fields. `data/account.ts` reads the caller's account, draws or sets a username, and asks whether the session just came from an email link; `data/library.ts`, `data/home.ts` and `data/articles.ts` read the library, Home's rankings and the articles as anyone, for the read routes in `routes/library.ts`.
- `storage/` is Cloudflare: `storage/r2.ts` is the only R2 client, `storage/storage.ts` says where every file lives, and `storage/image-cache.ts` clears Cloudflare's cached copies at the image address. `jobs/` is the outbox runner's work: `jobs/files.ts` moves pictures' files and then clears those copies.
- `db/database.ts` is the database wrapper, the only way to the database. It logs in as `bi_app` and runs each piece of work as one transaction, as `anon` (`asAnonCached`, `asAnonAction`) or `authenticated` (`asUser`). `db/sql.ts` is the `sql` tag every query is written with. `GET /api/me` is the first route that uses it.

`api/index.ts` is Vercel's entry point. `vercel.json` sends every `/api/...` address there. Relative imports end in `.js`, because Vercel runs the compiled files as Node modules.
