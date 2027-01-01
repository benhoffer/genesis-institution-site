# Members portal (/admin): Vercel + Neon

Pages: `admin/` (static). Server: `api/` (Vercel functions). Database: Neon Postgres. Files: Vercel Blob.

## One-time setup (Vercel dashboard → this project)
1. **Storage → Create → Neon (Postgres).** Connect it to this project. Vercel adds `STORAGE_DATABASE_URL` (or `DATABASE_URL`) itself. Done 2027-01-01: Neon project still-wind-26241546, schema and seed loaded.
2. **Neon SQL editor:** run `db/schema.sql`, then `seed.sql` from the private repo (`genesis-501c3/02_governance/org/`, built by `build-seed.py`).
3. **Add emails** (Neon SQL editor), one line per person:
   `update people set email = 'name@example.org' where id = 'hoffer_b';`
4. **Storage → Create → Blob.** Connect it. Vercel adds `BLOB_STORE_ID`; functions authenticate with the project's OIDC token. Files are stored private; uploads max 4.5 MB.
5. **Resend** (resend.com): create an account, verify the domain genesisinstitution.org (it gives DNS records to add), create an API key.
6. **Settings → Environment Variables:** `RESEND_API_KEY`, `MAIL_FROM` (e.g. `Genesis Institute <portal@genesisinstitution.org>`), `SITE_URL` = `https://genesisinstitution.org`.
7. Push. Sign in at /admin.

Without `RESEND_API_KEY`, preview deployments show the sign-in link on screen instead of emailing it; production refuses.

## Access
`access_level`: admin (Ben, Stroud), staff, member, volunteer. What each tier may do is in the `capabilities` table; the rules that enforce it are in `api/write.js`.

## Tests
`npm test` runs the API against an in-memory Postgres with the real schema and seed.
