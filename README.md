# Orbsurv Site

Marketing site and early-access capture flow for Orbsurv.

## Quick start

1. Copy `.env.example` to `.env` and set values.
2. Install deps: `npm install`
3. Run the local app: `npm run dev`
4. Build the production site: `npm run build`

## Deployment notes

- Static site assets live in `public/` and build to `dist/`.
- Vercel deploys the built Vite output from `dist/`.
- Hosted early-access submissions use `api/subscribe.js`, store leads in Supabase, and can notify a Zoho inbox over SMTP.
- Local Express mode uses the same `api/subscribe.js` handler as production for lead capture.

## Publish checklist

Set these deployment environment variables before publishing:

- `SITE_URL=https://orbsurv.com`
- `CONTACT_EMAIL=kiffsimon@orbsurv.com`
- `SUPABASE_URL=https://your-project.supabase.co`
- `SUPABASE_SERVICE_ROLE_KEY=<service role key>`
- `UNSUBSCRIBE_SECRET=<long random secret>`
- `HEALTHCHECK_TOKEN=<long random token>` if you want detailed `/api/health` output protected
- `RATE_LIMIT_SALT=<long random secret>` for hashed durable rate-limit keys
- Preferred mail option:
  - `ZOHO_SMTP_USER` and `ZOHO_SMTP_PASS`
- Optional transport alternatives:
  - `EMAIL_USER` and `EMAIL_PASS`
  - or `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`

Optional but recommended:

- `LEAD_NOTIFICATION_EMAIL=hello@orbsurv.com`
- `MAIL_FROM`
- `ALLOWED_ORIGINS=https://orbsurv.com,https://www.orbsurv.com`
- `ZOHO_SMTP_HOST=smtp.zoho.com`
- `ZOHO_SMTP_PORT=465`
- `SUPABASE_LEADS_TABLE=leads`
- `SUPABASE_RATE_LIMIT_TABLE=lead_rate_limit_events`
- `SMTP_SECURE`

Create the Supabase table before enabling the form:

- Run the SQL in `scripts/create-leads-table.sql`
- Re-run that SQL after pulling the latest changes so the durable `lead_rate_limit_events` table and index are created too

Run `npm run check:deploy` to verify the current environment before shipping.

## Security notes

- `/api/health` returns only a minimal public status by default. Set `HEALTHCHECK_TOKEN` and send it as `Authorization: Bearer <token>` or `x-health-token` to access detailed dependency checks.
- Lead submissions are rate-limited by both client IP and normalized email address.
