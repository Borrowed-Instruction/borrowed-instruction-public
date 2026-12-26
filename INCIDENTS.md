# When something goes wrong

What to do when a key leaks, an account is taken over, or BI is attacked. For taking a picture, label or reading down, and for child-safety material, see `supabase/OPERATORS.md`. Setting things up is in `supabase/README.md`.

Written for the alpha (pull request 23, 2026-12-12). What must be reported, to whom and by when waits for legal advice.

## Who does what
- **Sahor leads:** decides what to change, changes it, and keeps the notes.
- **Justin,** if Sahor can't be reached within an hour and people may be harmed: take BI offline (below), then keep trying Sahor. Change nothing else.
- **Claude** can read logs you paste and help write a fix, but never sees a key or password, and never runs these steps.
- **Reports come in at** `security@borrowedinstruction.com` (in `/.well-known/security.txt`) and `takedowns@borrowedinstruction.com`, both forwarded to Sahor and Justin.

## First, every time
1. **Write down** when it started, what you saw, and where (a screenshot, a log line). Keep adding to it as you go: times, what you changed, who you told.
2. **Stop it getting worse:** change the leaked key, sign everyone out, or take BI offline, whichever is smallest and enough.
3. **Find out what was reached:** Vercel's logs, Supabase's logs (**Logs → Auth** and **Postgres**), Cloudflare's (**Analytics** and **Security → Events**).
4. **Personal data:** if people's data may have been seen, changed or lost, it may be a personal data breach. Under UK GDPR the regulator (the ICO) must usually be told within 72 hours of learning of one that puts people at risk, so start the clock in your notes at once, and get legal advice the same day.

## Take BI offline
- **Everything:** Vercel → BI's project → **Settings → Deployment Protection → Vercel Authentication: All Deployments.** Only members of the Vercel team can then open it. Undo with **Standard Protection**.
- **Pictures only:** Cloudflare → **R2 → `bi-production-web` → Settings → Custom Domains:** disable `img.borrowedinstruction.com`. Pictures stop loading everywhere.
- **New accounts and sign-ins:** these come only from invites already. To stop sign-ins too, rotate the signing key (below).

## Sign everyone out
In production's SQL editor:
```sql
delete from auth.sessions;
```
BI asks Auth about every request, so each person is signed out at their next click, their stay-signed-in cookie included, and has to sign in again (`tests/db/auth.test.ts`, "cuts someone off at once when their session is ended for them", proves it for one person). **Try it once on staging first,** with two browsers signed in, so you know it works before you need it. If a signing key may have leaked too, rotate it (below) as well.

## One account taken over
Signing everyone out isn't enough: whoever took it can sign in again with its password.
1. **Stop the account:** Supabase → **Authentication → Users →** the person **→ Ban user** (choose how long). BI refuses a banned person at their next click (`tests/db/auth.test.ts`, "refuses someone who has been banned").
2. **End its sessions:** in the SQL editor, `delete from auth.sessions where user_id = 'THE-USER-ID';`.
3. **If it's a moderator's or founder's,** take the role away first: `select ops.set_role('THEIR-USERNAME', 'curator', 'account taken over', 'sahor');` (`supabase/OPERATORS.md`, "Roles"). It refuses the last founder: ban and end the sessions as above, and change nothing else until you're sure who has the account.
4. **Look at what it did:** the log of roles and takedowns (`supabase/OPERATORS.md`, "What's been done lately"), its pictures, labels and readings in the app, and Activity. Take down anything harmful (`supabase/OPERATORS.md`).
5. **Give it back:** tell the person, by an address you know is theirs, then lift the ban and send them a password reset (Login → Get a link to choose a new one). If it has two-factor sign-in on and the app isn't theirs, turn it off (`supabase/OPERATORS.md`, "A lost phone"), and ask them to turn it on again with their own.

## Change a key
After any change in Vercel: **redeploy production** (new settings reach only new deployments), then check its logs say nothing like `The API can't start`. Delete the old key only once the new one works.

| What | Where it's used | How to change it |
|---|---|---|
| Supabase's secret key (`sb_secret_…`) | Vercel: `SUPABASE_SECRET_KEY` | Supabase: **Project Settings → API Keys**, create a new secret key, put it in Vercel, redeploy, then delete the old one. |
| Auth's signing key | Supabase itself | Supabase: **Project Settings → JWT Keys**, rotate. Revoking the old key ends every session. |
| `bi_app`'s password | Vercel: `DATABASE_URL` | `\password bi_app`, as `supabase/README.md` step 3, then the new address in Vercel, redeploy. The pooler may refuse the new password for five minutes. |
| `bi_jobs`'s password | Vercel: `JOBS_DATABASE_URL` | The same, with `\password bi_jobs`. |
| `postgres`'s password | your password manager only | Supabase: **Database settings → Reset database password**. |
| R2's runner token | Vercel: `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | Cloudflare: **R2 → Manage API tokens**, create a new token like the old one (four buckets, read and edit), put both keys in Vercel, redeploy, delete the old token. |
| The cache-clearing token | Vercel: `CLOUDFLARE_PURGE_TOKEN` | Cloudflare: **Account API tokens**, create a new one like the old (Cache Purge on the zone only), put it in Vercel, redeploy, delete the old one. |
| Resend's sending key | Supabase: **Authentication → Emails → SMTP Settings** | Resend: **API Keys**, create a new sending key for the domain, paste it into Supabase's SMTP password, then delete the old one in Resend. |
| The cron secret | Vercel: `CRON_SECRET`; Cloudflare: the scheduler Worker's secret | A new one (`openssl rand -hex 32`) in Vercel, redeploy, then the same value in the Worker. |
| Vercel's protection bypass | Vercel: Deployment Protection; Cloudflare: the scheduler's `VERCEL_BYPASS` | Make a new one in Vercel, redeploy, then put it in the Worker. |
| The processor's secret | `bi-processor`: `PRODUCTION_SECRET`; BI: `PROCESSOR_SECRET` | A new one in both, then redeploy `bi-processor`, then BI. Uploads fail for the minute between. |
| A person's login (Supabase, Vercel, Cloudflare, Resend, GitHub) | that service | Change the password, check two-factor sign-in is still on, sign out every other session, and look at the service's audit log for changes you didn't make. |

Staging's keys are separate: change them the same way, in Preview's settings, if they may have leaked too. Staging and production share one Cloudflare zone, so **staging's cache-clearing token can clear production's pictures from Cloudflare's cache too**: if it leaks, change it at once as well. (Clearing only makes pictures load again from R2; it can't change or delete them.)

## Afterwards
- Note what happened, what was reached, what you changed and when, with the times.
- If code let it happen, fix it in a pull request, with a test that fails without the fix.
- Look again at this file: change whatever didn't work.
