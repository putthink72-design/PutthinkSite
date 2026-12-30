# Deploy checklist (app economy v4)

1. **Backup** the Supabase project (Dashboard → Database → Backups, or `pg_dump`).
2. Run SQL in order (SQL editor or CLI):
   - `migrations/20261107_app_economy_v4.sql`
   - `migrations/20261107_cleanup_device_users.sql` (after reviewing the SELECT)
3. Set Edge secrets:
   - `ACCOUNT_TOMBSTONE_PEPPER` (long random)
   - `PUBLIC_SITE_URL` = `https://putthink.com`
   - Optional Apple revoke: `APPLE_CLIENT_ID`, `APPLE_CLIENT_SECRET` (and related)
4. Deploy functions:
   ```bash
   supabase functions deploy ensure-account
   supabase functions deploy register-invite
   supabase functions deploy acquire-grant
   supabase functions deploy report-guidance-ready
   supabase functions deploy invite-status
   supabase functions deploy delete-account
   supabase functions deploy claim-free-tier      # 410 stub
   supabase functions deploy consume-free-run     # 410 stub
   supabase functions deploy ensure-invite-code   # 410 stub
   supabase functions deploy hof-monthly          # 410 stub
   ```
5. Supabase Auth: Apple provider ON; Email confirm can stay as needed for data-room only.
6. ASC: family sharing OFF, billing grace ON; product IDs stay `com.multipipe.putthink.pro.*`.
7. Do **not** wipe `data_room_requests` / site auth users.
