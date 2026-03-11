# Orbsurv Backend

Express backend for the Orbsurv newsletter and email capture.

## Quick start

1) Copy `.env.example` to `.env` and set values.
2) Install deps: `npm install`
3) Run dev server: `npm run dev` (or `npm start` for production)

## Notes

- Email sending is optional; without `EMAIL_USER`/`EMAIL_PASS`, subscriptions still save.
- Static site assets live in `public/`.
