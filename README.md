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
- Hosted early-access submissions use `api/subscribe.js` and require either `EMAIL_USER`/`EMAIL_PASS` or SMTP env vars.
- Local Express mode can still store subscribers in SQLite under `data/newsletter.db`.

## Publish checklist

Set these deployment environment variables before publishing:

- `SITE_URL=https://orbsurv.com`
- `CONTACT_EMAIL=contact@orbsurv.com`
- `UNSUBSCRIBE_SECRET=<long random secret>`
- One mail option:
  - `EMAIL_USER` and `EMAIL_PASS`
  - or `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`

Optional but recommended:

- `MAIL_FROM`
- `ALLOWED_ORIGINS=https://orbsurv.com,https://www.orbsurv.com`
- `SMTP_SECURE`

Run `npm run check:deploy` to verify the current environment before shipping.
