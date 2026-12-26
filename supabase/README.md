# Supabase: local, staging and production

`config.toml` sets up the local Supabase, `migrations/` builds the database, and `templates/` holds Auth's emails. The repo's [README](../README.md) says how to run it locally. This runbook sets up staging (below) and production ("Production", after it), and the services around them: Vercel, Cloudflare and Resend.

## Staging (`bi-staging`)

Only Vercel's previews use staging. Production has its own project, `bi-production` ("Production", below).

Until the GitHub organization moves to Team, staging and production get their migrations by hand, from Sahor's own Terminal (decided 2026-11-07, and for production on 2026-12-12). Claude never runs these steps and never sees the passwords.

Do the steps in a Terminal window of their own, and close it when you're done. Type or paste the commands there yourself: a password prompt only works in a real terminal.

### What you need from Supabase's dashboard
- **The project ref:** the letters in the dashboard's address, after `/project/`.
- **The pooler host:** in the dashboard's **Connect** dialog, under the shared pooler, such as `aws-0-eu-west-2.pooler.supabase.com`.
- **The database password** for `postgres`, from your password manager. If it's lost, reset it in Database settings. Nothing else uses it yet.

In the commands below, replace `REF` and `POOLER-HOST` with yours.

### 1. Keep Supabase's certificate, and check it (once, and whenever it changes)
Every connection below checks that the server really is Supabase's, against this certificate. In **Database settings → SSL Configuration**, download the certificate (`prod-ca-2021.crt`), then copy it to a fixed place. (Copy, not move: macOS may refuse to let Terminal move files out of Downloads.)
```bash
mkdir -p ~/.postgresql && cp ~/Downloads/prod-ca-2021.crt ~/.postgresql/supabase-root-2021.crt
```
```bash
openssl x509 -in ~/.postgresql/supabase-root-2021.crt -noout -fingerprint -sha256
```
It must print `80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA`, the fingerprint in `src/server/db/supabase-root-certificate.ts`. If it doesn't, stop.

### 2. Run the migrations (after each merge that adds one)
```bash
cd "/Users/sahor/Borrowed Instruction/code" && git switch main && git pull
```
Type the `postgres` password at a hidden prompt. It stays in this window only, never on screen or in your shell's history:
```bash
read -rs "STAGING_PASSWORD?Staging database password: "; echo
```
First see what would run, then run it:
```bash
PGPASSWORD="$STAGING_PASSWORD" supabase db push --remote="postgresql://postgres.REF@POOLER-HOST:5432/postgres?sslmode=verify-full&sslrootcert=$HOME/.postgresql/supabase-root-2021.crt" --dry-run
```
```bash
PGPASSWORD="$STAGING_PASSWORD" supabase db push --remote="postgresql://postgres.REF@POOLER-HOST:5432/postgres?sslmode=verify-full&sslrootcert=$HOME/.postgresql/supabase-root-2021.crt"
```
```bash
unset STAGING_PASSWORD
```
Port 5432 is the pooler's session mode, which migrations need. `verify-full` refuses any server that can't prove it's Supabase's.

**From the library migration on, add `--include-seed` to both push commands** (after `--remote="…"`). It also loads the placeholder data in `seeds/` (pictures, labels, readings, articles, and five placeholder people nobody can sign in as). The dry run lists each seed file. **Each seed file runs only the first time staging sees it:** a file that changed since shows `(hash update)`, and the push only records the change without running it (found on 2026-11-09). So seed files are never changed once on `main`; new placeholder data goes in a new file. Staging only, never production.

### 3. Give `bi_app` its password (once)
Make a new password in your password manager, 32 or more letters and digits with no symbols, so it fits in an address unchanged. Start the local Supabase (`supabase start`), give its `psql` the certificate, and reach staging with it:
```bash
docker cp ~/.postgresql/supabase-root-2021.crt supabase_db_borrowed-instruction:/tmp/supabase-root-2021.crt
```
```bash
docker exec -it supabase_db_borrowed-instruction psql "postgresql://postgres.REF@POOLER-HOST:5432/postgres?sslmode=verify-full&sslrootcert=/tmp/supabase-root-2021.crt&require_auth=scram-sha-256"
```
It asks for the `postgres` password. Then, at the `postgres=>` prompt:
```
\password bi_app
```
Paste the new password twice. `\password` sends only a scrambled form of it, so it's never stored in plain text or in a history. While you're there, check the version (it should start with `PostgreSQL 17`), then leave with `\q`:
```
select version();
```

Then check that `bi_app` can sign in the way the API will, through the pooler's port 6543. It asks for `bi_app`'s password:
```bash
docker exec -it supabase_db_borrowed-instruction psql "postgresql://bi_app.REF@POOLER-HOST:6543/postgres?sslmode=verify-full&sslrootcert=/tmp/supabase-root-2021.crt&require_auth=scram-sha-256" -P pager=off -c "select current_user as logged_in_as" -c "select rolname from pg_roles where rolname in ('bi_app', 'bi_jobs', 'metrics_reader') order by 1"
```
It should answer `bi_app`, then the three roles. **Right after a password changes, the pooler keeps refusing it for a few minutes** (it remembers the old one; Supabase's troubleshooting page says so). If it says `password authentication failed`, wait five minutes and try once more. Don't retry repeatedly: too many failures can lock the pooler for a while.

### 4. Let Auth count each visitor separately (once)
In Supabase's dashboard: **Authentication → Rate Limits → IP Address Forwarding**, turn it on.

### 5. Make a secret key for the API (once)
In **Project Settings → API Keys**, create a secret key (it starts `sb_secret_`) named `bi-api-previews`. It goes only into Vercel, in the next step. It can do anything in staging's Auth, so make a new one, and delete the old, whenever someone with access to Vercel leaves.

### 6. Connect Vercel's previews (once)
In Vercel: **Project → Settings → Environment Variables**. Add each one for **Preview** only, and mark it **Sensitive**:

| Name | Value |
|---|---|
| `SUPABASE_URL` | `https://REF.supabase.co` |
| `SUPABASE_SECRET_KEY` | the `sb_secret_…` key from step 5 |
| `DATABASE_URL` | `postgresql://bi_app.REF:BI_APP_PASSWORD@POOLER-HOST:6543/postgres` |

**The Environments box starts on Production: change it to Preview only before saving.** Production isn't meant to have these. With them, production's API refuses to start on its next deploy (this happened on 2026-11-07, and was fixed by moving the settings to Preview and redeploying production).

Port 6543 is the pooler's transaction mode, which the API uses. Leave nothing after the address: the API refuses a `?` there, and sets the encryption itself. Also check that **Settings → Git → Git Fork Protection** is on, so a pull request from someone else's copy of the repo can't build with these settings. New settings reach only new deployments, so redeploy the preview afterwards.

### 7. Make a test person (once)
In **Authentication → Users → Add user → Create new user**: an email, and a password from your password manager used for nothing else, with **Auto Confirm User** ticked. Sign-ups stay off. (From step 13, a password needs 12 characters or more.)

### 8. The outbox runner (once)
The runner (`GET /api/jobs/run`) logs in as `bi_jobs`, which can only switch to `outbox_runner`, and a scheduler calls it every minute with a secret. The scheduler calls production only, so on a preview you run it by hand. `vercel.json` has no cron, since Vercel Hobby runs one once a day at most: a Cloudflare Worker (`scheduler/worker.js`) calls production every minute ("Production", step P9b); until that's set up, nothing calls the runner.

1. **Give `bi_jobs` its password.** Make a new one in your password manager, 32 or more letters and digits. In psql, as in step 3, at the `postgres=>` prompt:
   ```
   \password bi_jobs
   ```
2. **Check it signs in** through port 6543, as in step 3, with `bi_jobs.REF` in place of `bi_app.REF`. It should answer `bi_jobs`. Wait five minutes first if it refuses: the pooler remembers old passwords for a while.
3. **Make the secret:** 64 letters and digits from your password manager, or in a terminal:
   ```bash
   openssl rand -hex 32
   ```
4. **Add both to Vercel,** for **Preview** only, each marked **Sensitive**. Check the Environments box before saving: it starts on Production.

   | Name | Value |
   |---|---|
   | `JOBS_DATABASE_URL` | `postgresql://bi_jobs.REF:BI_JOBS_PASSWORD@POOLER-HOST:6543/postgres` |
   | `CRON_SECRET` | the secret from 3 |

5. **Redeploy the preview,** then, in its browser console, run the runner by hand. It asks for the secret in a box, so the secret never goes into the console's history:
   ```js
   await (await fetch('/api/jobs/run', { headers: { Authorization: 'Bearer ' + prompt('Cron secret') } })).json()
   ```
   It should answer counts, such as `{done: 0, failed: 0, readingsErased: 0, drawsDeleted: 0, limitsPruned: 0, eventsCopied: 0}`. Then `/api/health` should answer `{status: "ok"}`.
6. **Prove it really deletes from Vercel's cache,** with the dictionary's cached answers. In the preview's console, run this twice: it should say `MISS`, then `HIT`.
   ```js
   (await fetch('/api/define?term=mirror')).headers.get('x-vercel-cache')
   ```
   In Supabase's SQL editor, on `bi-staging`, queue its deletion:
   ```sql
   select ops.delete_cached(array['define:mirror'], 'Proving the runner.', 'sahor');
   ```
   Back in the console, run the runner by hand again, as in 5. It should answer `done: 1`. Then the first line again should say `REVALIDATED` or `MISS`, not `HIT`. If it still says `HIT`, the deletion didn't happen: tell Claude before relying on takedowns.

Production gets its own `JOBS_DATABASE_URL` and `CRON_SECRET` ("Production", step P3 and P9).

### 9. Cloudflare R2, for pictures' files (once)
The runner moves and deletes pictures' files in R2, and copies the record of changes there. Only previews use staging's buckets.

1. **Create four buckets** in Cloudflare (**R2 object storage → Create bucket**), each with Location **Western Europe**, no jurisdiction, and the Public Development URL left off: `bi-staging-originals`, `bi-staging-web`, `bi-staging-evidence` and `bi-staging-record`. A location sticks to a bucket's name for good.
2. **Lock two of them:** on the evidence and record buckets, **Settings → Bucket lock rules → Add rule**, with a name, no prefix, and 1 day (staging only; production's lengths come from legal advice). A lock stops deleting and overwriting.
3. **Create one token** (**Manage API tokens → Create Account API token**), named `bi-staging-runner`: one policy, limited to those four buckets, with only **Workers R2 Storage Bucket Item** Read and Edit. No account-wide policy. Its Access Key ID and Secret Access Key are shown once.
4. **Add seven settings to Vercel,** for **Preview** only, each **Sensitive**. Check the Environments box before saving.

   | Name | Value |
   |---|---|
   | `R2_ACCOUNT_ID` | the account's id, from the dashboard's address |
   | `R2_ACCESS_KEY_ID` | from the token |
   | `R2_SECRET_ACCESS_KEY` | from the token |
   | `R2_BUCKET_ORIGINALS` | `bi-staging-originals` |
   | `R2_BUCKET_WEB` | `bi-staging-web` |
   | `R2_BUCKET_EVIDENCE` | `bi-staging-evidence` |
   | `R2_BUCKET_RECORD` | `bi-staging-record` |

   All seven, or none: with only some, the API refuses to start. Make a new token, and delete the old, whenever someone with access to Vercel leaves.
5. **Prove it on a preview.** Staging's placeholder pictures have no files, so put one test file in place first. In Supabase's SQL editor, find a placeholder picture's file key:
   ```sql
   select i.id, f.key from public.images i join public.image_files f on f.image_id = i.id where i.status = 'live' order by i.id limit 1;
   ```
   In Cloudflare, open `bi-staging-web`, make the folders `w1` and, inside it, one named with that key (**Add folder**), and upload a small picture there. Give the picture a plain name first, such as `test.jpg`: only letters, digits, dots, hyphens and underscores, with no spaces. Then hide the picture (with its id in place of 1):
   ```sql
   select ops.hide_picture(1, 'Proving the file work.', 'sahor');
   ```
   In the preview's console, run the runner by hand, as in step 8. It should answer `done: 2` or more, `failed: 0`, and `eventsCopied` of 1 or more. In Cloudflare, the file is gone from `bi-staging-web` and is in `bi-staging-originals` under `hidden/w1/…`, and `bi-staging-record` has an `events/` folder. Then restore it, run the runner again, and the file is back in `bi-staging-web`:
   ```sql
   select ops.restore_picture(1, 'Proving the file work.', 'sahor');
   ```
   If a job fails, `select kind, last_error from public.outbox where status in ('pending', 'failed') and last_error is not null;` says what R2 answered. `403 AccessDenied` means the token or a bucket's name is wrong. `a name BI doesn't use` names a file the job won't touch: rename or delete it in Cloudflare. A job that failed waits before it's tried again, 2 minutes at first and longer each time. When you're done, delete the test file and the folders you made: untick **View prefixes as folders** to see the empty folder objects, which the jobs never move or delete.

6. **Prove quarantine** (once, after step 11, and before production takes real uploads). Removal was proven in step 11.8; this proves the rest of a child-safety takedown: the files leave public view, are kept in the evidence bucket, and come back only if the picture is restored. **Use a picture you made, never a real report.** On a preview, signed in as the test person (Check it on a preview, below):
   - **Upload a picture** with the five commands in step 10.5, and get its key as in step 11.8. Check `https://img-staging.borrowedinstruction.com/w1/KEY/640.webp` answers `200` (the first `curl` in step 11.8).
   - **Quarantine it** in the SQL editor, with its id (`up.id`):
     ```sql
     select ops.quarantine_picture(123, 'Proving quarantine.', 'sahor');
     ```
     Run the runner by hand (step 8.5): `done` of 1 or more, `failed: 0`. Then:
     - the address answers `404`, and not `HIT`
     - in Cloudflare, `bi-staging-evidence` holds `f/KEY/original.jpg` and `w1/KEY/` with its four WebP files; `bi-staging-web` and `bi-staging-originals` no longer do
     - `bi-staging-record` has a new object under `events/`
     - in the SQL editor, `select status, legal_hold from public.images where id = 123;` says `quarantined` and `true`
     - removing it is refused: `select ops.remove_picture(123, 'other', 'Proving quarantine.', 'sahor');` raises an error about the hold
   - **Restore it** (`select ops.restore_picture(123, 'Proving quarantine.', 'sahor');`) and run the runner again: the address answers `200`, the files are back in `bi-staging-web` and `bi-staging-originals`, and the evidence bucket keeps its copies (its lock holds them a day on staging).
   - **Take it down for good:** lift the hold (`select ops.set_legal_hold(123, false, 'Proving quarantine.', 'sahor');`), remove it (`select ops.remove_picture(123, 'other', 'Proving quarantine.', 'sahor');`) and run the runner: `404`, and its files are gone from the web and originals buckets. The evidence copies go once their lock runs out; delete them then.
   - If a job fails, the query in step 5 says why. Tell Claude what it answered before production takes real uploads.

`bi-staging-web` is public only at its image address, `img-staging.borrowedinstruction.com` (step 11).

### 10. Uploads (once)
The browser sends a picture straight to `bi-staging-originals` with a signed link, and the picture processor (`bi-processor`, `processor/README.md`) makes its files. Only previews use staging's buckets.

1. **A CORS rule on `bi-staging-originals`,** so previews may send files to it: in Cloudflare, the bucket's **Settings → CORS Policy → Add CORS policy**, then the **JSON** tab; paste this, then save. The `*` stands for any preview of BI's project (read from Vercel's comment on #24); nothing else may send.
   ```json
   [
     {
       "AllowedOrigins": ["https://borrowed-instruction-*-borrowed-instruction-team.vercel.app"],
       "AllowedMethods": ["PUT"],
       "AllowedHeaders": ["content-type"],
       "MaxAgeSeconds": 3600
     }
   ]
   ```
2. **A clean-up rule on `bi-staging-originals`:** the bucket's **Settings → Object lifecycle rules → Add rule**, named `tmp after a day`, prefix `tmp/`, deleting objects 1 day after they're made. The API erases an ended draft's files itself; this catches anything left.
3. **One setting in Vercel** (BI's own project), for **Preview** only: `PROCESSOR_URL` = `https://bi-processor.vercel.app`. `PROCESSOR_SECRET` is already there (2026-11-18). Then rebuild the pull request's preview.
4. **The two migrations,** step 2: one takes AVIF out of the database's types, the other caps each draft at three checks. The dry run should list both, `…_uploads_without_avif.sql` and `…_upload_check_tries.sql`.
5. **Prove it on a preview,** signed in as the test person (Check it on a preview, below). In the console, one at a time, unchanged:
   ```js
   const picture = await new Promise((done) => { const c = document.createElement('canvas'); c.width = 900; c.height = 600; const g = c.getContext('2d'); for (let i = 0; i < 60; i++) { g.fillStyle = `hsl(${Math.random() * 360} 60% 50%)`; g.fillRect(Math.random() * 900, Math.random() * 600, 160, 110) } c.toBlob(done, 'image/jpeg', 0.9) })
   ```
   ```js
   const up = await (await fetch('/api/uploads', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'image/jpeg', size: picture.size }) })).json(); up
   ```
   ```js
   (await fetch(up.link, { method: 'PUT', headers: { 'Content-Type': up.contentType }, body: picture })).status
   ```
   ```js
   await (await fetch(`/api/uploads/${up.id}/check`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).json()
   ```
   ```js
   await (await fetch(`/api/uploads/${up.id}/complete`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'Proof of uploading', creator: null, year: null, location: null, unknown: ['creator', 'year', 'location'], link: null, labels: ['test'] }) })).json()
   ```
   They should answer the draft (an `id` and a `link`), `200`, `{verdict: 'ok'}`, and `{state: 'live'}` or `{state: 'waiting'}` (live a few seconds later). Then:
   - **In the SQL editor,** with the id: `select status, ratio, tone, hue from public.images where id = 123;` says `live`.
   - **In Cloudflare,** `bi-staging-originals` has `f/<key>/original.jpg`, and `bi-staging-web` has `w1/<key>/` with four WebP files.
   - **In Vercel,** the preview's logs for the API function have lines starting `{"upload":true`: the processor's real timings, `inspect` and `make`, in milliseconds.

   If the PUT answers `403`, the CORS rule or the link is wrong; if the check answers 503, the processor's settings are. Then take the proof picture down for good: `select ops.remove_picture(123, 'other', 'Proof of uploading.', 'sahor');` (its file is then blocked, so the same canvas can't be added again; a new one differs every time).

### 11. The image address (once)
Visitors' browsers load pictures' web sizes from `img-staging.borrowedinstruction.com`, a custom domain on `bi-staging-web`, through Cloudflare's cache, which keeps each one for up to a year. So when a picture is hidden, removed or quarantined, the runner moves its files, then clears Cloudflare's copies with a token that can do nothing else. **Do steps 1 to 6 before rebuilding any preview made from this code:** with R2's seven settings and not these three, the API refuses to start.

1. **Connect the domain:** in Cloudflare, **R2 object storage → `bi-staging-web` → Settings → Custom Domains → Add**. Type `img-staging.borrowedinstruction.com`, set **Minimum TLS version** to **1.2**, **Continue**, check the DNS record it will add, then **Connect Domain**. Wait until it says **Active** (a few minutes). The Public Development URL (`r2.dev`) stays off.
2. **Keep it out of search engines:** **Rules → Overview → Create rule → Response Header Transform Rule**, named `noindex on img-staging`. Under **When incoming requests match**, a custom filter expression: **Hostname** **equals** `img-staging.borrowedinstruction.com`. Under **Then**, **Set static**: header name `X-Robots-Tag`, value `noindex`. Then **Deploy**.
3. **Plain addresses only.** Cloudflare keeps a copy for each way of writing an address, and clearing by folder reaches only the plain ones. So refuse the rest:
   - **HTTPS only:** **Domains → borrowedinstruction.com → SSL/TLS → Edge Certificates**, turn on **Always Use HTTPS**. Without it the domain also answers plain `http://` addresses, and Cloudflare keeps those copies apart from the `https://` ones. It changes only addresses that go through Cloudflare, so not BI's site on Vercel.
   - **No disguised addresses:** **Domains → borrowedinstruction.com → Security → Security rules** (or **WAF → Custom rules**) **→ Create rule → Custom rule**, named `refuse disguised image addresses`. **Edit expression**, paste the line below unchanged, action **Block**, then **Deploy**. Real image addresses are only letters, digits and slashes, so nothing real has `%`, `/.` or `\`. Without it, a hidden picture went on loading at `/w%31/…` (`%31` is `1`), which R2 reads as `/w1/…` but Cloudflare kept as a copy of its own, out of the clearing's reach, and the same at `/w1\…` (found in the proof, 2026-11-25). The rule is checked before the cache, so it also refuses a disguised copy already kept.
     ```text
     (http.host eq "img-staging.borrowedinstruction.com" and (raw.http.request.uri.path contains "%" or raw.http.request.uri.path contains "/." or raw.http.request.uri.path contains "\\"))
     ```
4. **The zone's id:** **Domains → borrowedinstruction.com → Overview**, the **API** section near the bottom: copy **Zone ID** (32 letters and digits; not a secret).
5. **A token that can only clear the cache:** **Manage account → Account API tokens → Create token**. Name it `bi-staging-cache-purge`, then **Start from scratch** (none of the templates). At the top of the policy, **Specified Domains** and **borrowedinstruction.com**; in the list, under **Cache & Performance**, tick only **Cache · Purge** (that group shows 1, every other group 0). **No expiration** (an expiry would quietly stop the clearing) and no IP filter (Vercel's addresses change). **Review token**, check it lists only that, then **Create token**. It's shown once, so keep its page open and paste it straight into Vercel (step 6). It never goes in a message, a note or a file.
6. **Three settings in Vercel** (BI's own project), for **Preview** only. Check the Environments box before saving.

   | Name | Value |
   |---|---|
   | `IMAGE_HOST` | `img-staging.borrowedinstruction.com` |
   | `CLOUDFLARE_ZONE_ID` | the Zone ID from 4 |
   | `CLOUDFLARE_PURGE_TOKEN` | the token from 5, marked **Sensitive** |

   All three, and only with R2's seven. Make a new token, and delete the old, whenever someone with access to Vercel leaves.
7. **Rebuild the pull request's preview,** without the build cache.
8. **Prove it on that preview,** signed in as the test person (Check it on a preview, below):
   - **Upload a picture,** with the five commands in step 10.5. Then its file key, in the console:
     ```js
     new URL(up.link).pathname.split('/')[3]
     ```
   - **Check Cloudflare holds copies,** from a terminal (Claude can do this, given the key): each of these twice. The first time each should answer `200` with `cf-cache-status: MISS`, the second `HIT`, and every one `x-robots-tag: noindex`. The second is a copy of its own in Cloudflare's cache, asked for with a query string. They ask with `GET` and show only the headers: Cloudflare doesn't cache a `HEAD` request, so `curl -I` always says `DYNAMIC` (found 2026-11-25). The last two are disguised, one with a letter written in code (`%31` is `1`) and one with a backslash, and should answer `403` every time: step 3's rule.
     ```bash
     curl -s -o /dev/null -D - https://img-staging.borrowedinstruction.com/w1/KEY/640.webp
     ```
     ```bash
     curl -s -o /dev/null -D - 'https://img-staging.borrowedinstruction.com/w1/KEY/640.webp?x=1'
     ```
     ```bash
     curl -s --path-as-is -o /dev/null -D - https://img-staging.borrowedinstruction.com/w%31/KEY/640.webp
     ```
     ```bash
     curl -s --path-as-is -o /dev/null -D - 'https://img-staging.borrowedinstruction.com/w1\KEY/640.webp'
     ```
   - **Hide it** in the SQL editor, with its id (`up.id`):
     ```sql
     select ops.hide_picture(123, 'Proving the image address.', 'sahor');
     ```
     Run the runner by hand (step 8.5): `done` of 1 or more, `failed: 0`. Then the first two addresses answer `404`, and the first time neither says `HIT`: Cloudflare's copies are gone, not only the file. The last two still answer `403`.
   - **Restore it** (`ops.restore_picture(123, 'Proving the image address.', 'sahor')`), run the runner again: `200` again.
   - **Take it down for good** (`ops.remove_picture(123, 'other', 'Proof of the image address.', 'sahor')`), run the runner again: `404`, and its files are gone from both buckets.

   If a job fails, `select kind, last_error from public.outbox where last_error is not null order by id desc limit 5;` says what Cloudflare answered: `HTTP 403` (code 10000) means the token or the zone's id is wrong; `HTTP 429` (code 1134) means Cloudflare's limit, and the jobs are tried again by themselves. The runner clears once a run, for all of that run's jobs, so the limit is rarely met.

Production has its own: `img.borrowedinstruction.com` on `bi-production-web` (in `imageHosts` and the page's `img-src` since pull request 23), its own noindex rule while BI is invite-only, its host in the rule refusing disguised addresses, and its own token ("Production", step P6). The API refuses `img.borrowedinstruction.com` anywhere but production, and staging's address on production.

### 12. Staging's placeholder pictures' files (once)
The seed's ten placeholder pictures have rows on staging but no files, so the screens show empty frames for them. `npm run placeholder:files` gives them their files:
1. `processor/scripts/placeholder-web-sizes.ts` makes their four web sizes from `scripts/placeholder-pictures/` with the processor's own code, on this machine, into `node_modules/.tmp/placeholder-web/`.
2. `scripts/placeholder-web-upload.ts` sends those forty files to `bi-staging-web`, at the seed's keys and with an upload's headers.

It writes only to `bi-staging-web` (fixed in the script), only the forty files it expects, and only where nothing is there yet, so running it twice changes nothing. It never prints a link or a file key. The local Supabase's seed has the same keys, so `npm run dev:local` shows the same pictures.

1. **Make a token for this alone.** In Cloudflare, go to **R2**, then **Manage API tokens**, and create an **Account API token**: permission **Object Read & Write**, applied to **`bi-staging-web` only**. Copy its **Access Key ID** and **Secret Access Key** (shown once) into your password manager for now.
2. **In a terminal tab** (not a Run button), on `main` after the merge:
   ```bash
   cd "/Users/sahor/Borrowed Instruction/code" && git switch main && git pull
   ```
   Type the two keys at hidden prompts. They stay in this window only:
   ```bash
   read -rs "R2_ACCESS_KEY_ID?Access Key ID: "; echo; read -rs "R2_SECRET_ACCESS_KEY?Secret Access Key: "; echo; export R2_ACCESS_KEY_ID R2_SECRET_ACCESS_KEY
   ```
   ```bash
   R2_ACCOUNT_ID=c6aeb7308918155802c8ea1d0d5769c6 npm run placeholder:files
   ```
   ```bash
   unset R2_ACCESS_KEY_ID R2_SECRET_ACCESS_KEY
   ```
   It lists forty `made` lines, then forty `written` (or `already there`, run again). The account id isn't secret: it's in the page's `connect-src` in `vercel.json`.
3. **Delete the token** in Cloudflare, and the two keys from your password manager.
4. **Check:** on a preview, Home's prose, a search for `bedroom` and an opened picture show the pictures.

### 13. Email, and Auth's settings for accounts (once, before anyone is invited)
Pull request 19 builds accounts: invites sent from Supabase's dashboard, the `/confirm` page that sets a username and a password, and password resets. Supabase's built-in email reaches only the project's team members, 2 an hour, so **nobody else can be invited until Resend sends Auth's email** (custom SMTP). After that, Auth sends 30 an hour by default.

Done on staging on 2026-12-05, and the check in part 7 passed. Production does the same at the alpha, with its own key.

Claude never sees the Resend key. It goes from Resend's page straight into Supabase's.

1. **Resend, and the domain.**
   - Make the Resend account with BI's own email address, and turn on two-factor sign-in.
   - **Domains → Add domain:** `borrowedinstruction.com`. Under **Advanced options**:
     - **Region:** **Ireland (eu-west-1)**, near the database.
     - **Custom Return-Path:** `send`, Resend's default.
     - **Tracking Subdomain:** leave it empty.
     - **Enable click tracking** and **Enable open tracking:** both **off**. Click tracking sends every link through Resend first, which would hand it the one-time token in BI's invite and reset links and break them. Open tracking adds a hidden image that reports when an email is read.
   - **DNS records: choose Manual setup.** Don't use **Auto configure** or **Go to Cloudflare**: they ask for access to BI's Cloudflare account.
   - Resend lists four records (as of 2026-12-05). Add each in Cloudflare by hand (**borrowedinstruction.com → DNS → Records → Add record**). Type only the name shown (Cloudflare adds the domain) and leave TTL on Auto. Resend shortens long values on screen (`[…]`): copy each with its copy button.

     | Type | Name | Content | In Cloudflare |
     |---|---|---|---|
     | TXT | `resend._domainkey` | the DKIM key, `p=MIGfMA…QIDAQAB` | |
     | CNAME | `rsend` | Resend's server, `rsend-…mta.net` | **DNS only** (grey cloud) |
     | CNAME | `send` | Resend's server, `send.…mta.net` (the Return-Path, which carries SPF) | **DNS only** (grey cloud) |
     | TXT | `_dmarc` | `v=DMARC1; p=none;` | |

     Cloudflare proxies a new CNAME by default (orange cloud): turn it grey before saving, or Resend can't verify it. If a record with the same name is already there, stop and look before adding a second.
   - Leave **Enable receiving** off.
   - Press **I've already added the records**. Resend marks the domain **Verified**, usually within minutes. To check from outside:
     ```bash
     dig +short @1.1.1.1 resend._domainkey.borrowedinstruction.com TXT; dig +short @1.1.1.1 send.borrowedinstruction.com CNAME; dig +short @1.1.1.1 _dmarc.borrowedinstruction.com TXT
     ```
2. **A key for staging's Auth only.** **API Keys → Create API key:** name `bi-staging-auth-smtp`, permission **Sending access**, domain **`borrowedinstruction.com`**. It's shown once: keep the page open for the next step, then close it. Production gets its own key at the alpha.
3. **Resend as staging's mail sender.** In Supabase's dashboard: **Authentication → Emails → SMTP Settings**, turn on **Enable custom SMTP**:

   | Field | Value |
   |---|---|
   | Sender email address | `no-reply@borrowedinstruction.com` |
   | Sender name | `Borrowed Instruction` |
   | Host | `smtp.resend.com` |
   | Port number | `465` |
   | Username | `resend` |
   | Password | the key from step 2 |
   | Minimum interval per user | `60` seconds |

   Save. Delete the key in Resend, and make a new one, whenever someone with access to Supabase's dashboard leaves.
4. **The emails.** **Authentication → Emails → Templates.** Each template's subject is in `config.toml`, and its body is the whole file in `templates/` (it's placeholder wording until Justin's):

   | Template | Subject | Body |
   |---|---|---|
   | Invite user | `You're invited to Borrowed Instruction` | `templates/invite.html` |
   | Reset password | `Reset your Borrowed Instruction password` | `templates/recovery.html` |

   Paste each body unchanged (the comment at the top, a note for developers, can be left out): the link must stay `{{ .SiteURL }}/confirm#token_hash={{ .TokenHash }}&amp;type=…`, so the token stays after the `#` and opens BI's page, never Supabase's. Leave the other templates as they are: BI doesn't use them.
5. **Where the links go.** **Authentication → URL Configuration → Site URL:** the address of the preview you're testing on, since staging serves only previews. Use the branch's address, `https://borrowed-instruction-git-BRANCH-borrowed-instruction-team.vercel.app`, which follows the branch's latest deployment (in Vercel it's the deployment's domain with `-git-` in it). Since 2026-12-05 it's pull request 19's, with `accounts` as the branch. Change it when you test another branch. Leave **Redirect URLs** as they are: BI's emails build their link from the Site URL. Links open only for people signed in to Vercel (previews keep Vercel's login until the alpha).
6. **Auth's settings** (they match `config.toml`; decided 2026-11-28):
   - **Authentication → Sign In / Providers:** **Allow new users to sign up** off, **Allow anonymous sign-ins** off, the Email provider on. Invites from the dashboard still work with sign-up off (the database tests prove it on the local Supabase).
   - **Email provider:** **Secure password change** off. BI asks for the current password itself, and only a session an invite or reset link made in the last hour may set a password without it. With it on, Auth refuses a change from a session more than a day old. If the dashboard offers **Require current password when updating**, leave it off too: an invited person has no password to give.
   - **Passwords** (under the Email provider, or **Authentication → Policies**): **Minimum password length** `12`, **Password requirements** none. Leaked-password protection needs the Pro plan: it's turned on with production.
   - **Two-factor sign-in** (**Authentication → Multi-Factor**, since pull request 28): **TOTP (App Authenticator)** enabled, for both enrolling and verifying. Phone stays off. It's part of the Free plan too. If the page has a setting that limits how long a session without a code lasts, leave it off: BI refuses such a session itself.
   - **Email OTP expiration:** `3600` seconds (an hour), the default. Invite and reset links last that long.
7. **Check it** on pull request 19's preview, with an address of your own that has no account on staging (an alias such as `you+bi@…` works):
   1. **Authentication → Users → Add user → Send invitation**, to that address. The email comes from `no-reply@borrowedinstruction.com`.
   2. Its link opens the preview's `/confirm` page. Press **Accept the invitation**, keep or type a username, and choose a password of 12 characters or more. It says **Welcome**, and the dock's ≡ shows **Account**.
   3. Sign out, then **Login → Get a link to choose a new one**, with the same address. Open the email's link, press **Continue**, and choose a new password. Sign in with it.
   4. In **Authentication → Users**, delete the test account afterwards. Its username stays retired.

### 14. Two-factor sign-in, and the founders' roles (once, with pull request 28)
1. **Auth's setting:** step 13.6's **Two-factor sign-in** line.
2. **The migration:** step 2, `20261226192837_roles_and_two_factor.sql`.
3. **Turn it on for yourself:** on a preview, sign in, then the dock's ≡ → **Account → Two-factor sign-in**. Scan the QR code with an authenticator app (or your password manager), and give the code it shows.
4. **Make yourself a founder,** in staging's SQL editor, with your username there:
   ```sql
   select ops.set_role('YOUR-USERNAME', 'founder', 'the first founder on staging', 'sahor');
   ```
   It answers that you're now a founder, and signs you out.
5. **Check it:** sign in again. BI asks for a code after the password, and **Account** says two-factor sign-in is on and can't be turned off. A wrong code is refused.
6. **Justin** does step 3 with an account of their own, then you run step 4 for them.
7. **Turn off the keys BI doesn't use.** BI counts tries at a code per account (20 a day), but only those that come through BI. Someone with a person's password, the project's address and its **publishable** key could try codes on Supabase Auth directly, which counts only per internet address. BI itself uses only the secret key (`bi-api-…`). So in **Project Settings → API Keys**:
   - **Legacy API keys** (`anon` and `service_role`): check their last use says never, then disable them. It can be undone.
   - **The publishable key:** delete it, if the page lets you (Supabase's documentation doesn't say whether it does). If not, never paste it anywhere public. On production, do this after P11.2, which uses it once.
   - Then sign in on the preview again, to see that BI still works.

### Check it on a preview
Open the pull request's preview link, then the browser's console (Cmd+Option+J in Chrome; if it warns about pasting, type `allow pasting` first). Paste these one at a time, **unchanged**. The first one opens two boxes, asking for the test person's email and then their password, so the password never goes into the console's history:
```js
await (await fetch('/api/auth/sign-in', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: prompt('Test person email'), password: prompt('Test person password') }) })).json()
```
```js
await (await fetch('/api/me')).json()
```
```js
await (await fetch('/api/auth/sign-out', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).json()
```
```js
(await fetch('/api/me')).status
```
They should answer `{signedIn: true}`, `{signedIn: true}`, `{signedIn: false}` and `401` (first passed on 2026-11-07). If the first says `Signing in isn't available yet.`, the preview was built before the settings existed: rebuild it.

To check Auth saw your own address, not one of Vercel's: sign in again (the first command), then, in `psql` as in step 3:
```
select ip from auth.sessions order by created_at desc limit 1;
```
It should match the address https://ifconfig.me shows you. Sign out again afterwards.

## Production (`bi-production`)

The alpha's production (pull request 23, decided 2026-12-12): the app at `https://borrowedinstruction.com`, its own Supabase project in London, four R2 buckets of its own, pictures at `img.borrowedinstruction.com`, Auth's email through Resend, and the runner every minute. Nothing comes from staging: no placeholder pictures, no seed files, no test person, and no password, key or token of staging's.

- **Claude never runs these steps** and never sees a password, key or token. Each goes from the service's page straight into the one place that uses it, or into your password manager.
- **Production stays behind Vercel's login** (Deployment Protection: All Deployments) until step P13, so nobody else sees it while it's being set up.
- **Do the steps in order,** each in full, with its check. Steps that are the same as staging's point to them; use production's ref, pooler host and passwords throughout, never staging's.
- **The API checks what it's given.** On production it refuses to start with only some of its settings, with staging's image address, with a bucket not named exactly as below, with settings for two different Supabase projects, or with staging's project (`src/server/settings.ts` names it; a preview must use it). Vercel's logs then say which setting, never its value.

### P1. The Supabase project (once)
1. **A new organization on Pro,** holding only production: in Supabase's dashboard, **New organization**, named `Borrowed Instruction Production`, plan **Pro** (about $25 a month, read on supabase.com/pricing on 2026-12-12; it includes one small database). Staging stays in the Free organization.
2. **Two-factor sign-in for every member:** the new organization's **Settings → Security**, require MFA. Turn on two-factor sign-in on your own Supabase account first, or it locks you out.
3. **The project:** **New project**, named `bi-production`, region **West Europe (London)**, `eu-west-2`, compute **Micro**. Its database password comes from your password manager: a new one, 32 or more letters and digits. Before creating it:
   - **Enable Data API:** off
   - **Automatically expose new tables:** off
   - **Enable automatic RLS:** off (row-level security comes from the migrations)
4. **Encrypted connections only:** **Database settings → SSL Configuration → Enforce SSL on incoming connections:** on.
5. **The certificate:** step 1 above. If the downloaded file's fingerprint is the same, nothing changes. If it differs, stop and tell Claude: the API checks the database against that one certificate.
6. **Spend cap:** the organization's **Billing → Cost control**, **Spend cap** on.

**Check:** the project's page says London, and **API settings** says the Data API is off.

### P2. The migrations (once, then after each merge that adds one)
Step 2 above, with production's ref and pooler host, and the password as `PRODUCTION_PASSWORD`. **Never `--include-seed`:** seed files are staging's placeholders. The dry run lists every migration and no seed file; if it lists a seed file, stop.

After a later merge that adds a migration: staging first, check it on a preview, then production.

### P3. The API's and the runner's passwords (once)
Step 3 for `bi_app` and step 8.1 and 8.2 for `bi_jobs`, against production: two new passwords, never staging's. Each check should answer the role's name. `select version();` should start with `PostgreSQL 17`.

### P4. Auth (once)
1. **Count each visitor separately:** step 4.
2. **A secret key for the API:** step 5, named `bi-api-production`. It goes only into Vercel, in step P9.
3. **Email through Resend:**
   - In Resend, **API Keys → Create API key:** `bi-production-auth-smtp`, **Sending access**, domain `borrowedinstruction.com`. The domain is verified already (step 13.1).
   - In production's dashboard, **Authentication → Emails → SMTP Settings:** the table in step 13.3, with this key.
   - **Templates:** step 13.4.
4. **Where the links go:** **Authentication → URL Configuration → Site URL:** `https://borrowedinstruction.com`. **Redirect URLs:** none. (Staging's Site URL changes with the preview being tested; production's never does.)
5. **Auth's settings:** step 13.6, two-factor sign-in included, and, since production is on Pro, **Prevent use of leaked passwords** on (under the Email provider's password settings).

**Check:** **Authentication → Sign In / Providers** says sign-ups are off; the Site URL is BI's address.

### P5. Production's buckets (once)
1. **Four buckets** (**R2 object storage → Create bucket**), each with Location **Western Europe**, **no jurisdiction**, and the Public Development URL left off: `bi-production-originals`, `bi-production-web`, `bi-production-evidence` and `bi-production-record`. A bucket's location and jurisdiction stick to its name for good (decided 2026-12-12).
2. **Lock two of them:** on `bi-production-evidence` and `bi-production-record`, **Settings → Bucket lock rules → Add rule**, no prefix, **365 days** (decided 2026-12-12, until a lawyer says otherwise). Nothing in them can be deleted or overwritten for a year, the record of P11's proof included: that's intended, since it's the real record.
3. **A token for the runner:** step 9.3, named `bi-production-runner`, limited to these four buckets.
4. **Uploads:** on `bi-production-originals`, step 10.1's CORS rule with this one origin instead of the previews':
   ```json
   [
     {
       "AllowedOrigins": ["https://borrowedinstruction.com"],
       "AllowedMethods": ["PUT"],
       "AllowedHeaders": ["content-type"],
       "MaxAgeSeconds": 3600
     }
   ]
   ```
   and step 10.2's rule deleting `tmp/` after a day.

**Check:** the four buckets say Western Europe; evidence and record each show their lock rule; `r2.dev` is off on all four.

### P6. The image address (once)
1. **Connect the domain:** step 11.1, on `bi-production-web`, with `img.borrowedinstruction.com`.
2. **Out of search engines while invite-only:** a second Response Header Transform Rule, `noindex on img`, as step 11.2 with Hostname `img.borrowedinstruction.com`. It comes off at public launch.
3. **Plain addresses only:** Always Use HTTPS is on for the zone already (step 11.3). Edit the rule `refuse disguised image addresses` so it covers both hosts: **Edit expression**, replace it with this line, unchanged, then **Deploy**:
   ```text
   (http.host in {"img-staging.borrowedinstruction.com" "img.borrowedinstruction.com"} and (raw.http.request.uri.path contains "%" or raw.http.request.uri.path contains "/." or raw.http.request.uri.path contains "\\"))
   ```
4. **Its own token for clearing the cache:** step 11.5, named `bi-production-cache-purge`. Production's is separate, so replacing staging's never stops production's takedowns. The zone's id is the same as staging's (step 11.4).

**Check:** the domain says **Active**. Until a picture is there, `curl -s -o /dev/null -D - https://img.borrowedinstruction.com/w1/00000000000000000000000000000000/640.webp` answers `404` with `x-robots-tag: noindex`, and `curl -s --path-as-is -o /dev/null -D - https://img.borrowedinstruction.com/w%31/x` answers `403`.

### P7. BI's email addresses (once)
`hello@`, `takedowns@` and `security@borrowedinstruction.com` are on BI's pages (Home's footer, `security.txt`). Cloudflare's Email Routing forwards each to Sahor and Justin; nothing is stored.
1. **Domains → borrowedinstruction.com → Email → Email Routing → Get started.** Let it add its records (three MX and one TXT for the domain itself). Resend's records are on `send`, `rsend` and `resend._domainkey`, so nothing clashes; if it says a record is in the way, stop and look.
2. **Destination addresses:** Sahor's and Justin's own email addresses. Each gets a message to confirm.
3. **Routing rules:** `hello`, `takedowns` and `security`, each sending to both destination addresses. Leave **Catch-all** off.
4. **After P11.1's invite arrives** (Resend's email works): make mail that only pretends to come from BI less likely to be delivered. In Cloudflare's DNS records, edit `_dmarc`'s content from `v=DMARC1; p=none;` to `v=DMARC1; p=quarantine;`. Resend signs BI's email as the domain, so its own email still arrives; send yourself a password reset to check.

**Check:** an email from an outside address to each of the three reaches both of you.

### P8. The picture processor's production secret (once)
1. Make the secret: `openssl rand -hex 32 | pbcopy` in a terminal copies one without showing it (or take 64 lowercase hex digits from your password manager). Paste it straight into Vercel. Never staging's.
2. In Vercel, project **`bi-processor`** → **Settings → Environment Variables:** `PRODUCTION_SECRET`, for **Production** only, **Sensitive**. Keep `STAGING_SECRET` as it is.
3. Redeploy `bi-processor`'s production deployment.

**Check:** a preview against staging can still add a picture (staging's secret still works).

### P9. Production's settings and address in Vercel (once)
1. **BI's project → Settings → Environment Variables.** Add each for **Production** only (**the Environments box: Production, and nothing else**), marked **Sensitive**:

   | Name | Value |
   |---|---|
   | `SUPABASE_URL` | `https://REF.supabase.co`, with production's ref |
   | `SUPABASE_SECRET_KEY` | the `sb_secret_…` key from P4 |
   | `DATABASE_URL` | `postgresql://bi_app.REF:BI_APP_PASSWORD@POOLER-HOST:6543/postgres` |
   | `JOBS_DATABASE_URL` | `postgresql://bi_jobs.REF:BI_JOBS_PASSWORD@POOLER-HOST:6543/postgres` |
   | `CRON_SECRET` | a new secret: `openssl rand -hex 32 \| pbcopy`, then paste |
   | `R2_ACCOUNT_ID` | the account's id, as staging's |
   | `R2_ACCESS_KEY_ID` | from `bi-production-runner` |
   | `R2_SECRET_ACCESS_KEY` | from `bi-production-runner` |
   | `R2_BUCKET_ORIGINALS` | `bi-production-originals` |
   | `R2_BUCKET_WEB` | `bi-production-web` |
   | `R2_BUCKET_EVIDENCE` | `bi-production-evidence` |
   | `R2_BUCKET_RECORD` | `bi-production-record` |
   | `IMAGE_HOST` | `img.borrowedinstruction.com` |
   | `CLOUDFLARE_ZONE_ID` | as staging's |
   | `CLOUDFLARE_PURGE_TOKEN` | from `bi-production-cache-purge` |
   | `PROCESSOR_URL` | `https://bi-processor.vercel.app` |
   | `PROCESSOR_SECRET` | the `PRODUCTION_SECRET` from P8 |

   All seventeen, or none: with only some, production's API refuses to start. Add them all before the next step.
2. **The address:** **Settings → Domains:**
   - add `borrowedinstruction.com`, for Production
   - add `www.borrowedinstruction.com`, redirecting (308) to `borrowedinstruction.com`
   - edit `borrowed-instruction.vercel.app` to redirect (308) to `borrowedinstruction.com`, so there's one address to sign in at
   - Vercel lists the DNS records it needs. Add each in Cloudflare (**DNS → Records**), set to **DNS only** (grey cloud): Vercel serves BI itself, and Cloudflare's proxy in front would get in its way.
3. **Redeploy production,** without the build cache (**Deployments →** the latest production deployment **→ Redeploy**).

**Check:**
- **Deployments** shows production Ready on `borrowedinstruction.com`, and the domains page says each is configured.
- **Logs**, filtered to `/api/jobs/run`: once the scheduler is set up (step P9b), a call each minute, answering `200`. No line says `The API can't start`.
- Signed in to Vercel, `https://borrowedinstruction.com/api/health` answers `{"status":"ok"}`, and `https://www.borrowedinstruction.com` lands on `https://borrowedinstruction.com`.

### P9b. The scheduler (once)
A Cloudflare Worker calls the runner every minute (free plan: up to 5 cron triggers an account).

1. **Cloudflare → Workers & Pages → Create →** start from the Hello World template, name it `bi-production-scheduler`, **Deploy**. Then **Edit code**, replace everything with `scheduler/worker.js`, and **Deploy**.
2. **The Worker → Settings → Variables and Secrets → Add,** type **Secret**:
   - `CRON_SECRET`: the same value as production's in Vercel (P9)
   - `VERCEL_BYPASS`, only while production is behind Vercel's login: in Vercel, **BI's project → Settings → Deployment Protection → Protection Bypass for Automation**, make one and copy it
3. **Settings → Domains & Routes:** disable the `workers.dev` address and the preview addresses. The Worker needs none.
4. **Settings → Triggers → Cron Triggers:** add `* * * * *`. It can take 15 minutes to start.

**Check:** the Worker's cron events show a success each minute, and Vercel's logs a `200` for `/api/jobs/run`. A failure says which status came back: `401` is a wrong `CRON_SECRET`, `302` a wrong or missing `VERCEL_BYPASS`.

**When BI goes public,** delete `VERCEL_BYPASS` here and in Vercel. A change to `scheduler/worker.js` is pasted in again by hand.

### P10. Limits on what one visitor can send (once)
Vercel Hobby allows one rate limit rule a project, so it covers sign-in and the dictionary together. Done on 2026-12-16, and proven from a signed-in browser (30 requests answered, the next 10 refused with `429`).

1. **Vercel → BI's project → Firewall → Rules → Add Rule,** named `auth and define`:
   - **If:** Request Path, **Matches expression**, `^/api/(auth/|define)`. One condition, so there's no question of how an OR and an AND group.
   - **Rate Limit:** Fixed Window, `60` seconds, `30` requests, key **IP Address**.
   - **Then:** Too Many Requests (429).

   The database counts its own limits per person whatever happens here. Without Pro, nothing at the edge limits the rest of `/api/`. If people in the alpha meet this one, loosen it.

**Check:** from a browser signed in to Vercel, on `https://borrowed-instruction.vercel.app`, the console:
```js
const codes = []; for (let i = 0; i < 40; i++) codes.push((await fetch('/api/define?word=t' + i)).status); console.log(codes.join(' '))
```
About 30 answers, then `429`. From outside, Vercel's login answers first (`302`), so this can't be checked with `curl` while BI is behind it.

**On Hobby there's no spend management.** If BI goes over Hobby's monthly allowance, Vercel can pause the whole team until it's resolved, and a paused BI can't take anything down. Watch the team's **Usage** page; moving back to Pro brings the spend settings back.

### P11. Prove it (once, still behind Vercel's login)
1. **An account for yourself:** **Authentication → Users → Add user → Send invitation**, to your own address. Its email comes from `no-reply@borrowedinstruction.com`, and its link opens `https://borrowedinstruction.com/confirm`. Accept, choose a username and a password of 12 characters or more.
2. **Nobody gets in without an invite:** with production's **publishable** key (**Project Settings → API Keys**; it isn't secret), from a terminal. First paste the key when asked:
   ```bash
   read -r "PUBLISHABLE_KEY?Production's publishable key: "
   ```
   ```bash
   curl -s -X POST "https://REF.supabase.co/auth/v1/signup" -H "apikey: $PUBLISHABLE_KEY" -H "Content-Type: application/json" -d "{\"email\":\"nobody@example.com\",\"password\":\"$(openssl rand -hex 16)\"}"
   ```
   It must refuse (`signup_disabled`, or "Signups not allowed"). If it makes an account, stop: delete it and tell Claude.
   Then step 14.3 to 14.5 for yourself, in production's app and SQL editor: two-factor sign-in on, and you're a founder. And step 14.7: the keys BI doesn't use, off.
3. **One picture of your own,** through **Add an image**, with a label. It shows on Home and when opened. Its id and key, in production's SQL editor:
   ```sql
   select i.id, f.key from public.images i join public.image_files f on f.image_id = i.id order by i.id desc limit 1;
   ```
   Then, with them in place of `ID` and `KEY`:
   - `curl -s -o /dev/null -D - https://img.borrowedinstruction.com/w1/KEY/640.webp` answers `200` with `x-robots-tag: noindex`
   - **hide it** in production's SQL editor (`select ops.hide_picture(ID, 'Proving production.', 'sahor');`): within a minute or two, with no runner by hand (production's runs by itself), the address answers `404`
   - **restore it** (`ops.restore_picture`): `200` again
   - **delete it** from the opened picture's ≡ menu (your own picture): `404`, and its files are gone from `bi-production-web` and `bi-production-originals`
4. **The rest, once each,** on a second picture of your own: a label, a reading, Save, My field and Activity. Then delete them, and the picture.
5. **The page itself** (after P13: until then, Vercel's login page answers instead): `curl -s -D - -o /dev/null https://borrowedinstruction.com/` says `x-robots-tag: noindex`, and `https://borrowedinstruction.com/robots.txt` and `/.well-known/security.txt` show BI's files.

If any check fails, stop and tell Claude what it answered.

### P12. Gates (before real pictures, and before invites)
**Before anyone adds a real picture** (Justin's seed pictures included):
- **Quarantine proven** on staging (step 9.6).
- **Cloudflare's CSAM Scanning Tool on** for `borrowedinstruction.com`, with `takedowns@borrowedinstruction.com` for its notifications. Follow Cloudflare's own page for the tool: its place in the dashboard moves. What to do when it reports a match: `OPERATORS.md`, "Child safety".
- **The lock lengths set** (P5.2).

**Before the first invite:**
- **Justin's privacy notice** live on production, and `takedowns@` answering (P7).
- **Two-factor sign-in on BI itself, and the founder role,** for Sahor and Justin (step 14, against production).
- **Two-factor sign-in** for Sahor and Justin on Supabase, Vercel, Cloudflare, Resend and GitHub, and Cloudflare's shared login replaced by a login of each person's own.
- **`INCIDENTS.md`** (the repo's root) read by both of you.

**For the lawyer, before public launch:** the evidence and record buckets keep files for a year, while deleting an account erases everything it added. Whether the evidence copies may stay is a question for legal advice.

### P13. Open the alpha (once)
Only once P11 has passed and P12's gates are met.
1. **Vercel → BI's project → Settings → Deployment Protection → Vercel Authentication:** from **All Deployments** to **Standard Protection**. Production's address opens for everyone; previews keep Vercel's login.
2. **Check,** in a private window: `https://borrowedinstruction.com` opens with no Vercel login, and a preview's address still asks for one. Then do P11.5.
3. **Watch it:** an uptime checker on its free plan (Better Stack or UptimeRobot; check its terms when signing up), checking every few minutes, emailing Sahor and Justin:
   - `https://borrowedinstruction.com/api/health`, expecting `200`
   - `https://borrowedinstruction.com/api/home`, expecting `200`
   - one picture at `img.borrowedinstruction.com`, once Justin's are there
4. **Invite** Justin first, then the curators on Justin's list (P11.1's way), a few at a time.
