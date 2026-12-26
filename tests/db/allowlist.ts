// Everything anyone other than the owner may do in BI's own schemas, and who may log in.
// tests/db/catalog.test.ts checks the database against this list both ways: nothing is granted
// that isn't listed, and nothing listed is missing. Changing this file is a security change: the
// pull request says why.
//
// Entries are "object grantee PRIVILEGE". "public" as a grantee means every role (PUBLIC).

// BI's own schemas. Supabase's (auth, storage, extensions and the rest) are Supabase's.
// ops holds the operators' takedown functions, which only the owner runs (2026-11-09).
export const appSchemas = ['public', 'private', 'ops'] as const

// Schema privileges. Nobody but the owner may create anything in them.
export const schemaGrants: readonly string[] = [
  // Supabase's defaults for public. Using a schema grants nothing on what's in it.
  'public public USAGE',
  'public postgres USAGE',
  'public anon USAGE',
  'public authenticated USAGE',
  'public service_role USAGE',
  // private holds functions that policies call, as the signed-in role.
  'private authenticated USAGE',
  // The outbox runner calls its few functions there (takedowns, 2026-11-09).
  'private outbox_runner USAGE',
]

// One entry for each column, for each grantee: "table.column grantee PRIVILEGE".
const columns = (table: string, names: readonly string[], grantees: readonly string[], privilege: string) =>
  names.flatMap((name) => grantees.map((grantee) => `${table}.${name} ${grantee} ${privilege}`))

const everyone = ['anon', 'authenticated'] as const

// Tables, views and sequences, and their columns.
export const relationGrants: readonly string[] = [
  // Usernames are public; nothing else about an account is (people and settings, 2026-11-08).
  'public.users.id anon SELECT',
  'public.users.id authenticated SELECT',
  'public.users.handle anon SELECT',
  'public.users.handle authenticated SELECT',
  // The public settings, through a policy on is_public.
  'public.settings.key anon SELECT',
  'public.settings.key authenticated SELECT',
  'public.settings.value anon SELECT',
  'public.settings.value authenticated SELECT',
  // The library (2026-11-08). What a screen shows of live, public pictures: never the legal hold or
  // a hash. Row-level security limits the rows.
  ...columns(
    'public.images',
    ['id', 'status', 'visibility', 'title', 'creator', 'year', 'location', 'unknown', 'source_url', 'uploaded_by',
      'file_id', 'ratio', 'tone', 'hue', 'label_count', 'reading_count', 'created_at'],
    everyone,
    'SELECT',
  ),
  // The current file's key and version of its web sizes, for image addresses.
  ...columns('public.image_files', ['id', 'image_id', 'key', 'web_version'], everyone, 'SELECT'),
  // Live labels, with their counts. An active curator may add a new label's text.
  ...columns(
    'public.labels',
    ['id', 'text', 'is_sentence', 'initials', 'status', 'image_count', 'contributor_count', 'opened_at',
      'in_vocabulary', 'created_at'],
    everyone,
    'SELECT',
  ),
  'public.labels.text authenticated INSERT',
  ...columns('public.label_aliases', ['alias', 'label_id'], everyone, 'SELECT'),
  // Labels on pictures, with who added them: not the text as typed. An active curator may add one
  // (a policy); deleting goes through private.delete_my_label().
  ...columns('public.image_labels', ['id', 'image_id', 'label_id', 'added_by', 'status', 'created_at'], everyone, 'SELECT'),
  ...columns(
    'public.image_labels',
    ['image_id', 'label_id', 'raw_text', 'normaliser_version', 'context'],
    ['authenticated'],
    'INSERT',
  ),
  'public.visible_images anon SELECT',
  'public.visible_images authenticated SELECT',
  // Readings, likes, saves and pairs (2026-11-08). The reading pinned on each picture.
  ...columns('public.images', ['pinned_reading_id'], everyone, 'SELECT'),
  // Live, public readings, with who wrote them and their like count: never the likes that leave
  // out the uploader. An active curator may write one (a policy).
  ...columns(
    'public.readings',
    ['id', 'image_id', 'author_id', 'text', 'status', 'visibility', 'like_count', 'created_at'],
    everyone,
    'SELECT',
  ),
  ...columns('public.readings', ['image_id', 'text'], ['authenticated'], 'INSERT'),
  // Likes and saves: each person reads, adds and takes back only their own (policies).
  ...columns('public.reading_likes', ['reading_id', 'user_id', 'created_at'], ['authenticated'], 'SELECT'),
  'public.reading_likes.reading_id authenticated INSERT',
  'public.reading_likes authenticated DELETE',
  ...columns('public.saves', ['user_id', 'image_id', 'created_at'], ['authenticated'], 'SELECT'),
  'public.saves.image_id authenticated INSERT',
  'public.saves authenticated DELETE',
  // Each person's own Reading Mode draws, so recording a pair can check them.
  ...columns(
    'public.reading_mode_draws',
    ['id', 'user_id', 'image_a', 'image_b', 'counts_for_pairs', 'created_at'],
    ['authenticated'],
    'SELECT',
  ),
  // Pairs, to count them; recorded only for a draw (a policy).
  ...columns(
    'public.pair_events',
    ['id', 'image_a', 'image_b', 'written_by', 'image_label_id', 'reading_id', 'created_at'],
    everyone,
    'SELECT',
  ),
  ...columns('public.pair_events', ['image_a', 'image_b', 'image_label_id', 'reading_id'], ['authenticated'], 'INSERT'),
  'public.pairs anon SELECT',
  'public.pairs authenticated SELECT',
  'public.picture_readers anon SELECT',
  'public.picture_readers authenticated SELECT',
  // Labels in use, for the read routes' lists (2026-11-26): live labels on a visible picture.
  'public.labels_in_use anon SELECT',
  'public.labels_in_use authenticated SELECT',
  // Limits, flags, Activity and articles (2026-11-09). Where a label was added, for Activity.
  ...columns('public.image_labels', ['context'], everyone, 'SELECT'),
  // Flags and label removal requests: each person adds and reads only their own (policies).
  ...columns('public.reports', ['id', 'target_type', 'target_id', 'reason', 'status', 'created_at'], ['authenticated'], 'SELECT'),
  ...columns('public.reports', ['target_type', 'target_id', 'reason'], ['authenticated'], 'INSERT'),
  ...columns(
    'public.label_removal_requests',
    ['id', 'image_label_id', 'reason', 'status', 'created_at'],
    ['authenticated'],
    'SELECT',
  ),
  ...columns('public.label_removal_requests', ['image_label_id', 'reason'], ['authenticated'], 'INSERT'),
  // Activity, and each person's own "seen until" time. Signed-in people only since changes to
  // details joined it (pull request 26): their history is theirs to read, not a visitor's.
  'public.activity authenticated SELECT',
  ...columns('public.activity_reads', ['user_id', 'seen_until'], ['authenticated'], 'SELECT'),
  'public.activity_reads.seen_until authenticated INSERT',
  'public.activity_reads.seen_until authenticated UPDATE',
  // The history of pictures' details (pull request 26): old and new values, with who made each. Read
  // by signed-in people while the picture is visible and the edit isn't hidden (a policy); written only
  // by private.edit_picture_details and the operators' functions.
  ...columns(
    'public.image_edits',
    ['id', 'image_id', 'edited_by', 'by_operator', 'changes', 'hidden', 'created_at'],
    ['authenticated'],
    'SELECT',
  ),
  // Published articles. Nobody writes them in the app yet.
  ...columns(
    'public.articles',
    ['id', 'title', 'subtitle', 'category', 'author_name', 'cover_image_id', 'body', 'status', 'published_at'],
    everyone,
    'SELECT',
  ),
]

// Functions.
export const functionGrants: readonly string[] = [
  'private.current_session_ok() authenticated EXECUTE',
  'private.my_account() authenticated EXECUTE',
  'private.is_active_curator() authenticated EXECUTE',
  'private.is_moderator() authenticated EXECUTE',
  'private.is_founder() authenticated EXECUTE',
  // Counting a try at an authenticator code (pull request 28): the one thing a session that still owes
  // its code may do.
  'private.spend_code_try() authenticated EXECUTE',
  'private.draw_new_handle() authenticated EXECUTE',
  // Accounts (2026-11-28): typing your own username, and whether this session just came from an
  // invite or reset link, so it may set a password without the current one.
  'private.set_my_handle(text) authenticated EXECUTE',
  'private.signed_in_by_email_link() authenticated EXECUTE',
  // Whether a field is open; runs as the person asking (the library, 2026-11-08).
  'public.label_is_open(bigint) anon EXECUTE',
  'public.label_is_open(bigint) authenticated EXECUTE',
  // Deleting your own label, the same answer whether or not the picture is held.
  'private.delete_my_label(bigint,bigint) authenticated EXECUTE',
  // Deleting your own reading, and Undo; drawing pictures for Reading Mode.
  'private.delete_my_reading(bigint) authenticated EXECUTE',
  'private.undo_delete_my_reading(bigint) authenticated EXECUTE',
  'private.draw_reading_pair(bigint[],bigint) authenticated EXECUTE',
  // Deleting your own picture (pull request 21): the same answer whether it's erased or kept.
  'private.delete_my_picture(bigint) authenticated EXECUTE',
  // Changing a picture's details (pull request 26), and whether a label is three words at most, which
  // the trigger that refuses longer ones asks as whoever adds the label.
  'private.edit_picture_details(bigint,text,text,text,text,text,text[],boolean) authenticated EXECUTE',
  'private.label_is_short(text) authenticated EXECUTE',
  // Uploads (2026-11-11): each step of the caller's own upload. Each checks that the caller is an
  // active curator and that the draft is theirs.
  'private.start_upload(text,inet) authenticated EXECUTE',
  'private.my_upload(bigint) authenticated EXECUTE',
  'private.begin_upload_check(bigint) authenticated EXECUTE',
  'private.record_upload_check(bigint,bit,bit) authenticated EXECUTE',
  'private.save_upload_files(bigint,text,integer,integer,bigint,smallint,text,smallint) authenticated EXECUTE',
  'private.save_upload_details(bigint,text,text,text,text,text[],text,jsonb,smallint) authenticated EXECUTE',
  'private.abandon_upload(bigint,boolean) authenticated EXECUTE',
  // The outbox runner: claim, finish and fail jobs, and run the clean-ups. Nothing else.
  'private.claim_jobs(text[],integer) outbox_runner EXECUTE',
  'private.finish_job(bigint) outbox_runner EXECUTE',
  'private.fail_job(bigint,text) outbox_runner EXECUTE',
  'private.run_cleanups() outbox_runner EXECUTE',
  // What /api/health reads about the queue: only numbers (the runner, 2026-11-09).
  'private.queue_health(text[]) outbox_runner EXECUTE',
  // The file work (2026-11-09): a last look before deleting files, and copying the record of changes
  // outside the database.
  'private.start_deleting_files(bigint) outbox_runner EXECUTE',
  'private.events_to_copy(integer) outbox_runner EXECUTE',
  'private.mark_events_copied(bigint[]) outbox_runner EXECUTE',
  'private.events_waiting_minutes() outbox_runner EXECUTE',
]

// Functions that run with their owner's rights, and so skip row-level security. Each must be
// narrow, and every function sets search_path = ''.
export const ownerRightsFunctions: readonly string[] = [
  'private.current_session_ok()',
  // Whether the session is live in Auth, before asking whether it owes a code. No app role may call it.
  'private.session_is_live()',
  'private.spend_code_try()',
  // Make BI's row when Supabase Auth makes an account, and mark it deleted when Auth deletes one
  // (triggers on auth.users).
  'private.create_user_row()',
  'private.mark_user_deleted()',
  'private.my_account()',
  'private.is_active_curator()',
  'private.is_moderator()',
  'private.is_founder()',
  'private.draw_new_handle()',
  // Accounts: typing your own username (it writes users and retired_handles, which no app role may
  // write), and reading Auth's record of how the caller's session was made.
  'private.set_my_handle(text)',
  'private.signed_in_by_email_link()',
  // The library: the count triggers (nobody else may write the counts), and deleting your own label,
  // which reads the legal hold to keep a held picture's labels for moderators without saying so. (The
  // duplicate check a person could call is gone: the upload's check step runs it, 2026-11-11.)
  'private.count_image_labels()',
  'private.count_after_picture_status()',
  'private.delete_my_label(bigint,bigint)',
  // Readings: the count triggers; deleting your own reading and Undo, which keep a held picture's
  // reading secretly; the clean-up after Undo (for the outbox runner, pull request 9); and the
  // Reading Mode draw, which saves the draw.
  'private.count_reading_likes()',
  'private.count_readings()',
  'private.delete_my_reading(bigint)',
  'private.undo_delete_my_reading(bigint)',
  'private.purge_deleted_readings()',
  'private.draw_reading_pair(bigint[],bigint)',
  // Deleting your own picture (pull request 21): it erases what other people added to it, which no
  // app role may delete, or hides it while a hold or a flag keeps it, without saying so. And the
  // trigger that makes a flag lock the picture, so a delete at the same moment can't lose it (no app
  // role may lock pictures).
  'private.delete_my_picture(bigint)',
  'private.lock_flagged_picture()',
  // Changing a picture's details (pull request 26): no app role may write images or their history.
  'private.edit_picture_details(bigint,text,text,text,text,text,text[],boolean)',
  // Limits: counting toward them (rate_limits is readable and writable by no app role), and the
  // trigger that calls it.
  'private.spend_limit(text)',
  'private.count_toward_limit()',
  // Takedowns: the triggers that queue each change's jobs and record it (no app role may write the
  // queue or the record), and the outbox runner's functions.
  'private.after_picture_change()',
  'private.after_picture_erased()',
  'private.after_file_erased()',
  'private.after_writing_change()',
  'private.after_hash_change()',
  'private.claim_jobs(text[],integer)',
  'private.finish_job(bigint)',
  'private.fail_job(bigint,text)',
  'private.run_cleanups()',
  'private.queue_health(text[])',
  // The file work: the runner's last look before deleting, and copying the record out.
  'private.start_deleting_files(bigint)',
  'private.events_to_copy(integer)',
  'private.mark_events_copied(bigint[])',
  'private.events_waiting_minutes()',
  // Triggers: a hold or quarantine cancels a file deletion already claimed, and erasing a picture
  // cancels its waiting file jobs.
  'private.stop_deletions_when_kept()',
  'private.cancel_file_jobs_when_erased()',
  // Uploads: the steps write the drafts, the pictures and the record of uploads, which no app role
  // may write, and read blocked hashes, which no app role may read.
  'private.start_upload(text,inet)',
  'private.my_upload(bigint)',
  'private.begin_upload_check(bigint)',
  'private.record_upload_check(bigint,bit,bit)',
  'private.save_upload_files(bigint,text,integer,integer,bigint,smallint,text,smallint)',
  'private.save_upload_details(bigint,text,text,text,text,text[],text,jsonb,smallint)',
  'private.abandon_upload(bigint,boolean)',
]

// The roles that log in, and the only roles each may switch to. None inherits anything.
export const loginRoles: Readonly<Record<string, readonly string[]>> = {
  bi_app: ['anon', 'authenticated'],
  // The outbox runner logs in as bi_jobs and switches to outbox_runner, which may only call its
  // functions (takedowns, 2026-11-09).
  bi_jobs: ['outbox_runner'],
  metrics_reader: [],
}
