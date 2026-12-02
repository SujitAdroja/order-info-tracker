# KeepTrack — operations notes

What to do when something in production needs a hand. Everything here works without reading anyone's email: the queries show statuses and counts only.

To run SQL against production, pull the connection string the same way as for migrations, and delete the file afterwards:

```bash
npx vercel env pull .env.production.local --environment=production --yes
psql "$(grep '^DATABASE_URL_UNPOOLED=' .env.production.local | cut -d= -f2- | tr -d '"')"
rm .env.production.local
```

---

## 1. Scheduled jobs (cron-job.org)

Vercel's free plan runs only the daily cleanup (`vercel.json`). Everything else needs a cron-job.org job sending `Authorization: Bearer <CRON_SECRET>`:

| Job                   | Every  | Without it                                                                        |
| --------------------- | ------ | --------------------------------------------------------------------------------- |
| `/api/cron/reminders` | 15 min | **No reminders are sent** (return windows, deliveries, pickups, refunds)          |
| `/api/cron/retry`     | 5 min  | A forwarded email that failed once (e.g. Resend briefly down) isn't tried again   |
| `/api/cron/gmail`     | 10 min | Gmail imports only move while the import page is open; automatic checks never run |

A healthy job shows **200** in its cron-job.org History. **401** means the header or secret is wrong. Each call returns quickly: the Gmail one stops after 25 s (cron-job.org waits 30 s).

## 2. Gmail import or check looks stuck

**What the user sees** (Settings → Connected email):

| Shown                                               | Meaning and what to do                                                                                                                                  |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "Searching Gmail…" / "Reading emails…" not moving   | No batch is running. Keep the page open (it moves the import itself), or check that the `/api/cron/gmail` job runs. A dead batch is retaken after 90 s. |
| "Gmail asked us to slow down"                       | Google is rate-limiting. Nothing to do: the next batch carries on.                                                                                      |
| "Import stopped: Gmail access ended"                | Access was removed at Google or expired (every 7 days while the Google app is in Testing). Reconnect Gmail, then "Import again": nothing is read twice. |
| "Import finished, but some emails couldn't be read" | They're in Review ("We couldn't read this email"); add them by hand or ignore them.                                                                     |
| "Gmail had lost track of where we were…"            | A check found Gmail's checkpoint expired and searched the recent days instead. Nothing to do.                                                           |
| "Gmail is busy with an import or a check"           | One job per mailbox at a time. Try again in a minute.                                                                                                   |

**Looking at a job** (statuses and counts only):

```sql
-- The latest imports and checks for one user (by their KeepTrack email).
select j.id, j.job_type, j.status, j.total_candidates, j.processed_count,
       j.imported_count, j.updated_count, j.review_count, j.failed_count,
       j.error_summary, j.lease_until, j.started_at, j.completed_at,
       j.next_page_token in ('__done__', '__caught_up__') as listing_done
from email_sync_jobs j join users u on u.id = j.user_id
where u.email = '<their email>' order by j.created_at desc limit 5;

-- Its emails by state (no content is stored).
select status, error_code, count(*) from inbound_emails
where sync_job_id = '<job id>' group by 1, 2 order by 3 desc;
```

- `lease_until` in the future: a batch is working now (or died; it's free again after 90 s).
- Emails in `processing` for more than 10 minutes: a batch died mid-email; the next batch takes them again.
- `failed` with `attempts` < 4: a temporary problem; retried with a short wait.
- `error_summary` codes: `access_ended` (reconnect), `gmail_busy` (Google rate limit, temporary), `gmail_forbidden` (the Gmail permission is missing: reconnect and leave the box ticked), `unexpected` (check the Vercel logs at that time; they hold codes, never content).

**Nudging it along** without waiting for the cron: call the endpoint once yourself.

```bash
curl -H "Authorization: Bearer <CRON_SECRET>" https://order-info-tracker.vercel.app/api/cron/gmail
# → {"ok":true,"queued":…,"ran":…}
```

**Stopping it:** the user presses "Cancel import" (or disconnects). As a last resort:

```sql
update email_sync_jobs set status = 'cancelled', completed_at = now(), lease_until = null
where id = '<job id>' and status in ('queued', 'running');
update inbound_emails set status = 'ignored', error_code = 'import_cancelled', raw_encrypted = null
where sync_job_id = '<job id>' and status in ('pending', 'failed');
```

Released emails are picked up by the next "Import again".

## 3. Changing the encryption key (`DATA_ENCRYPTION_KEY`)

Encrypted with it: Gmail access keys, emails waiting to be read (≤ 24 h), and what Review keeps (≤ 30 days). Change it if it may have leaked. The app reads with the new key or the previous one while the change is under way, so nothing breaks in between.

1. Make a new key in your own terminal: `openssl rand -base64 32`. Never paste keys into chats or tickets.
2. In Vercel → Settings → Environment Variables (Production):
   - add `DATA_ENCRYPTION_KEY_PREVIOUS` = the **current** key value (from your local `.env` if it matches production, as it does today);
   - set `DATA_ENCRYPTION_KEY` = the **new** key;
   - redeploy and wait for Ready. New data now uses the new key; old data still opens.
3. Re-encrypt what's stored, with the production database URL and both keys in your shell:

   ```bash
   npx vercel env pull .env.production.local --environment=production --yes
   export DATABASE_URL="$(grep '^DATABASE_URL_UNPOOLED=' .env.production.local | cut -d= -f2- | tr -d '"')"
   export DATA_ENCRYPTION_KEY='<new key>' DATA_ENCRYPTION_KEY_PREVIOUS='<old key>'
   npx tsx scripts/rotate-encryption-key.ts           # dry run: counts only
   npx tsx scripts/rotate-encryption-key.ts --apply   # writes
   npx tsx scripts/rotate-encryption-key.ts           # check: all "already on the new key"
   rm .env.production.local; unset DATABASE_URL DATA_ENCRYPTION_KEY DATA_ENCRYPTION_KEY_PREVIOUS
   ```

   It prints counts only and is safe to run again. **"Unreadable with either key" must be 0 on production** before step 4; if it isn't, stop and find out which key those values use.

4. Remove `DATA_ENCRYPTION_KEY_PREVIOUS` in Vercel and redeploy. Update your local `.env` if you want it to match.

A Gmail connection being set up during the change fails once ("That sign-in link expired"); connecting again works.

## 4. Gmail access really ends at Google

Disconnecting (and deleting an account) deletes KeepTrack's keys and asks Google to cancel the access. To see it on production:

1. In KeepTrack (production): Settings → Connected email → connect Gmail, then **Disconnect Gmail**.
2. In your Google Account → **Security → Your connections to third-party apps & services**: KeepTrack is no longer listed (it can take a minute).

Account deletion uses the same cancel step and is covered by an automated test (`tests/e2e/connected-email.spec.ts`, "deleting the account revokes Gmail"). Checking it on production needs a second KeepTrack account, which needs sign-in emails to reach other addresses (own domain, see `FEATURES.md`). Until then, the disconnect check above exercises the same code.

## 5. Logs

Vercel keeps runtime logs for about 30 minutes on the free plan (`npx vercel logs -e production`). KeepTrack logs codes and row ids only: never email content, subjects, addresses or tokens. A browser test checks this after a Gmail import.
