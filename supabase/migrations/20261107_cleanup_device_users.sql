-- One-shot cleanup: remove app device-email auth users (NOT data-room emails).
-- Run AFTER 20261107_app_economy_v4.sql (profiles already rebuilt empty or cascading).
-- Review the SELECT before DELETE.

-- Preview:
-- select id, email, raw_app_meta_data from auth.users
-- where email ilike 'device-%@example.com';

delete from auth.users
where email ilike 'device-%@example.com';

-- Optional: remove legacy Edge Function deployments via CLI:
-- supabase functions delete claim-free-tier
-- supabase functions delete consume-free-run
-- supabase functions delete hof-monthly
