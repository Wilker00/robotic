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
