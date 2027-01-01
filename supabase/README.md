# Members portal (/admin) setup

1. Create a Supabase project (free tier). Region: US East.
2. SQL editor: run `schema.sql`, then `seed.sql` from the private repo (`genesis-501c3/02_governance/org/`, built by `build-seed.py`).
3. Table editor → `people`: fill in each person's email. `access_level` is admin for Ben and Stroud, staff for other staff, member for board and advisory. What each tier can do is in the `capabilities` table.
4. Authentication → URL configuration: site URL `https://genesisinstitution.org`, redirect `https://genesisinstitution.org/admin`.
5. Settings → API: copy the project URL and anon key into `admin/config.js`, commit, push.

Sign-in is by emailed link. Anyone can request a link, but only emails in `people` see any data (row-level security).
Local preview with demo data: run `build-seed.py`, then serve this folder and open `/admin`.
