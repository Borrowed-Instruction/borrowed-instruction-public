# Taking things down: the operators' runbook

Nobody is a moderator yet, and the moderation desk isn't built yet (pull request 29). Until it is, Sahor and Justin act as the operators: when something must come down, one of you runs a function in the `ops` schema from Supabase's SQL editor. Each function writes the log (who, what, why), queues the follow-up work, and records the change, all at once.

## The rules
- **Only these functions.** Never edit a table by hand in the dashboard: that skips the log, the follow-up work and the record of changes, and a hidden picture's files would stay public.
- **Your own name and a reason, every time.** The name is `sahor` or `justin` (the `operators` setting). The reason goes in the log for good.
- **Child-safety material: quarantine at once, and don't look at it.** See "Child safety" below.
- **Practise on staging** (`bi-staging`). Production gets its database at the alpha.

## Where
Supabase's dashboard → the project → **SQL Editor** → a new query. Type one line and press **Run**. Each function answers in a sentence, or refuses with a plain message and changes nothing.

## Finding what to act on
Open flags, oldest first (a flag names a picture, `image`; a label on a picture, `image_label`; a reading, `reading`; or a change to a picture's details, `image_edit`):
```sql
select id, target_type, target_id, reason, created_at from public.reports where status = 'open' order by created_at;
```
Open requests for a label to come off:
```sql
select id, image_label_id, reason, created_at from public.label_removal_requests where status = 'open' order by created_at;
```
A picture, and the labels and readings on it:
```sql
select id, status, legal_hold, author_deleted_at, title, uploaded_by from public.images where id = 12;
select il.id, l.text, il.status, il.added_by from public.image_labels il join public.labels l on l.id = il.label_id where il.image_id = 12;
select id, text, status, author_id from public.readings where image_id = 12;
```
A change to a picture's details, and all of a picture's changes:
```sql
select id, image_id, edited_by, by_operator, changes, hidden, created_at from public.image_edits where id = 31;
select id, edited_by, by_operator, changes, hidden, created_at from public.image_edits where image_id = 12 order by id;
```
Uploads that were refused because they matched a blocked file (`evidence_key` is set when the file was kept in the evidence bucket, under `tmp/` and that key):
```sql
select e.created_at, e.user_id, e.ip, b.reason, e.evidence_key from public.upload_events e left join public.blocked_hashes b on b.id = e.blocked_hash_id where e.outcome = 'blocked' order by e.created_at desc limit 50;
```
Pictures their uploader deleted that a legal hold or an open flag keeps, hidden. The clean-up erases each once nothing keeps it: lift the hold, or close the flags on it and its labels. Only a legal hold, quarantine or an open flag keeps one: hiding, restricting or removing it doesn't. So if you need to keep it (as evidence, say), set a legal hold or quarantine it before you close its last flag, or the clean-up erases it, with its files, within a minute.
```sql
select id, status, legal_hold, author_deleted_at from public.images where author_deleted_at is not null order by author_deleted_at;
```
What's been done lately:
```sql
select created_at, operator, actor_id, action, target_type, target_id, target_user, details, reason from public.moderation_log order by id desc limit 50;
```
Who has a role, and since when:
```sql
select handle, role, role_since, status from public.users where role <> 'curator' order by role_since;
```

## The functions
Replace the numbers, the reason and the name. `category` is one of `copyright`, `intimate_image`, `child_safety`, `privacy`, `defamation`, `other_illegal` or `other`.

| To | Run |
|---|---|
| Hide a picture (reversible) | `select ops.hide_picture(12, 'reason', 'sahor');` |
| Restrict a picture: hide it and block its file from being uploaded again (copyright: restrict, don't remove, so a counter-notice can restore it) | `select ops.restrict_picture(12, 'copyright', 'reason', 'sahor');` |
| Remove a picture for good: its files are deleted and its file blocked. Refused under a legal hold | `select ops.remove_picture(12, 'other_illegal', 'reason', 'sahor');` |
| Quarantine a picture: hidden everywhere, held, files kept as evidence | `select ops.quarantine_picture(12, 'reason', 'sahor');` |
| Restore a hidden, restricted or quarantined picture, lifting its blocked hashes. Never a picture that was removed, or one its uploader deleted | `select ops.restore_picture(12, 'reason', 'sahor');` |
| Set a legal hold: nothing on the picture can be removed or deleted | `select ops.set_legal_hold(12, true, 'reason', 'sahor');` |
| Lift a legal hold: what authors deleted meanwhile is then erased | `select ops.set_legal_hold(12, false, 'reason', 'sahor');` |
| Hide or restore a label everywhere | `select ops.hide_label(5, 'reason', 'sahor');` / `select ops.restore_label(5, 'reason', 'sahor');` |
| Hide or restore one label on one picture | `select ops.hide_label_on_picture(40, 'reason', 'sahor');` / `select ops.restore_label_on_picture(40, 'reason', 'sahor');` |
| Hide or restore a reading | `select ops.hide_reading(7, 'reason', 'sahor');` / `select ops.restore_reading(7, 'reason', 'sahor');` |
| Put back what a change to a picture's details replaced (only the fields nobody has changed since), and hide that change | `select ops.revert_picture_edit(31, 'reason', 'sahor');` |
| Take a change out of Activity, or bring it back (the picture keeps its details either way) | `select ops.hide_picture_edit(31, 'reason', 'sahor');` / `select ops.restore_picture_edit(31, 'reason', 'sahor');` |
| Lift one blocked hash | `select ops.lift_blocked_hash(3, 'reason', 'sahor');` |
| Close a flag (`dismissed` or `actioned`) | `select ops.close_flag(9, 'dismissed', 'reason', 'sahor');` |
| Close a removal request (`declined` or `done`) | `select ops.close_removal_request(4, 'done', 'reason', 'sahor');` |
| Change how many different people must give a label before its field opens (3 since 2026-12-13; never shown to anyone). Lowering it opens at once every waiting field that now has enough, and clears the cached label lists, Home and searches; raising it closes no open field. A field also needs 3 pictures carrying its label | `select ops.set_field_threshold(3, 'reason', 'sahor');` |
| Give someone a role, or take it away (`curator`, `moderator` or `founder`); see "Roles" below | `select ops.set_role('ochre4', 'moderator', 'reason', 'sahor');` |
| Turn off two-factor sign-in for someone who lost their phone; see "A lost phone" below | `select ops.turn_off_two_factor('ochre4', 'reason', 'sahor');` |
| Let someone try codes again today; see "Too many codes" below | `select ops.clear_code_tries('ochre4', 'reason', 'sahor');` |
| Clear chosen cached pages at once, first in line (an emergency) | `select ops.delete_cached(array['image:12', 'home'], 'reason', 'sahor');` |
| After editing an article in the dashboard: clear the article lists, Home, and that article (cached for an hour otherwise) | `select ops.delete_cached(array['articles', 'article:3'], 'edited an article', 'sahor');` |

**Which tags the cached pages carry** (the read routes, `src/server/routes/library.ts`): `image:<id>` on an opened picture, and on an article or list that names it; `label:<id>` on a search and an opened picture showing that label; `home` on Home, the label list and a search that found nothing or a waiting label; `articles` on Home and the articles; `article:<id>` on one article; `field` on every search; `labels` on the label list. Taking something out of view clears its tags by itself. Everyday changes, such as a new label or reading, show once the cached page runs out: a minute for a picture or a search, five for Home and the label list, an hour for articles.

## Roles
Three: a **curator** is anyone with an account, a **moderator** will deal with flags, labels, takedowns and blocks (from pull request 29 on), and a **founder** can do all of that and more. Only Sahor and Justin are founders.

To give someone a role:
1. They turn on two-factor sign-in themselves, in BI: the dock's ≡ → **Account**.
2. `select ops.set_role('ochre4', 'moderator', 'reason', 'sahor');`, with their username. It signs them out everywhere.
3. They sign in again, with a code. The role works for 12 hours after each code; then BI asks for a new one.

It refuses someone without two-factor sign-in, an account that isn't active, and taking the role from the last founder. To take a role away, give `curator`.

**The first founder on a new database** is made the same way: turn two-factor sign-in on, then run it for yourself.

## A lost phone
Someone who lost their authenticator app can't sign in, not even with a reset link.
1. **Make sure it's them,** by a call or in person, never only by email: whoever has their email could be asking.
2. `select ops.turn_off_two_factor('ochre4', 'lost their phone, confirmed by a call', 'sahor');`. It signs them out everywhere.
3. They sign in with their password and turn it on again, in **Account**.
4. **If they're a moderator or founder,** their role does nothing until you give it again with `ops.set_role`: an app added after a role was given doesn't count, so a stolen password isn't enough to use it. Check it's really their new app first.

**If both founders lose theirs,** Supabase's SQL editor still works: it needs only the Supabase login.

## Too many codes
An account may try 20 codes a day; then BI says **That's enough tries for today.** If the person says it wasn't them, someone else has their password, and is stopped only by the code.
1. Make sure it's them, by a call or in person, and have them ready at the Login panel.
2. `select ops.clear_code_tries('ochre4', 'tries used up by someone else', 'sahor');`
3. They sign in at once, with a code, and change their password in **Account**. That signs out whoever else was half in.

## A change to the details that nobody should see
A change's old and new text stay in Activity, which everyone signed in reads. So:
1. `select ops.revert_picture_edit(31, 'reason', 'sahor');` puts the old value back and hides that change.
2. The same text can show in later changes, as what they replaced. List them and hide each one that shows it: `select id, changes from public.image_edits where image_id = 12 and not hidden order by id;`

## A reading someone flagged
It stays up until you run `ops.hide_reading`. If its author deletes it first, BI keeps its text until you close the flag.

## Child safety
- **A blocked upload that matches a child-safety hash is itself a report to deal with.** The upload is refused, its file is kept in the evidence bucket, and the query above lists it with who sent it and from where. Don't open the file. Report it as legal advice directs.
- **Quarantine at once:** `select ops.quarantine_picture(12, 'child-safety report', 'sahor');`. It hides the picture everywhere, sets a legal hold, blocks its file, and moves its files to the evidence store.
- **Don't open the picture or its files.**
- **Never remove it:** removal deletes evidence. The database refuses it under the hold anyway.
- **If you removed a picture and then learn it's child-safety material,** quarantine it at once: that cancels deleting its files, if the runner hasn't done it yet.
- **Report it** as legal advice directs (NCMEC in the US, the NCA in the UK), and tell Cloudflare. The full steps are in the product plan (safeguard 21).

## What happens next, and what doesn't yet
- **At once:** the change is visible in the app. Visitors no longer see a hidden picture, label or reading.
- **Within a minute, once the runner runs on that deployment (on staging's previews, by hand; on production, from the alpha):**
  - cached pages that showed it are deleted within a minute
  - readings deleted by their authors are erased once Undo has run out
- **Within a minute too, where Cloudflare R2 is set up (staging's previews, by hand; production, from the alpha):** a hidden picture's web sizes leave the public bucket, a removed picture's files are deleted, a quarantined picture's files move to the evidence bucket, and a restored picture's come back. Each change is also copied to the record bucket.
- **Then Cloudflare's own copies are cleared,** in the same run, once for all of that run's jobs: every web size of the picture, at the image address (`img-staging.borrowedinstruction.com` on staging), however it was asked for. Its address then answers "not found". A restored picture's are cleared too, so a cached "not found" doesn't linger. A job is finished only once Cloudflare has taken the clearing.
  - If Cloudflare refuses (its limit is 5 clearings a minute, after a burst of 25, for the whole account, staging and production together), that run's file jobs fail and are tried again a few minutes later; the files have already left the public bucket by then.
  - **Not cleared:** a copy already in a visitor's own browser, which keeps a web size for up to a year. Nobody else can reach it.
- **The queue serves takedowns first:** taking something out of view goes ahead of routine work.
- **If a job keeps failing,** it's marked `failed` after eight attempts, and `/api/health` answers "degraded" until one of you deals with it. To see them:
```sql
select id, kind, attempts, last_error, created_at from public.outbox where status = 'failed' order by id;
```
Fix the cause (the error says what went wrong), then try it again, or cancel it if it's no longer needed:

| To | Run |
|---|---|
| Try a failed job again | `select ops.retry_job(31, 'reason', 'sahor');` |
| Cancel a waiting or failed job | `select ops.cancel_job(31, 'reason', 'sahor');` |
