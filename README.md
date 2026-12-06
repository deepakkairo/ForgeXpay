# ForgeX 4XPay

**ForgeX 4XPay** is a standalone, self-hosted UPI payment collection, hybrid verification, invoicing, CSV bank statement reconciliation, and central API management platform for the ForgeX software ecosystem (Admin HQ, Finance HQ, Employee HQ, and Client Application).

> **Important Scope & Compliance Notice:** Version 1 uses no commercial payment gateway SDKs (no Razorpay, Cashfree, or PayU) and performs no unauthorised bank automation or real-time bank balance/credit polling. Actual money movement occurs strictly through the customer's installed UPI application and the UPI banking network. Funds are marked `VERIFIED` exclusively through **Authorised Manual Bank Verification** or **CSV Bank Statement Reconciliation**.

## Architecture

- **Backend**: Modular Express + TypeScript REST API (`/api/v1/*`) mounted via `server.ts` (Node.js / Embarko / local dev) and `api/index.ts` (Vercel Serverless Functions), plus a Web Crypto Cloudflare Pages Function (`functions/api/[[path]].ts`) for edge `/api/v1/*` routing. Includes Zod request validation, AES-256-GCM bank account encryption, RFC 6238 TOTP MFA, SHA-256 scoped API keys, HMAC expiring PDF download links, and an append-only sanitized audit log.
- **Database & Firebase**: PostgreSQL (Cloud SQL) managed via Drizzle ORM (`src/db/schema.ts`, 22 relational tables) with an automatic in-memory fallback when `SQL_HOST` is not set, alongside Firebase Authentication and the `forgexpay` Firestore database & Storage bucket (`firebase-applet-config.json`).
- **Frontend**: React + TypeScript + Tailwind CSS (Light & Dark dual-theme) featuring all Super Admin dashboard views, a 10-minute timed UPI QR Code generator, the `forgexpay` Firebase Vault, Client Payment Portal, and server-scoped Employee HQ view.

## Environment Variables

See `.env.example`. Configure secrets strictly outside source control:
- `SQL_HOST`, `SQL_DB_NAME`, `SQL_USER`, `SQL_PASSWORD` (runtime PostgreSQL user; optional for preview/demo mode)
- `SQL_ADMIN_USER`, `SQL_ADMIN_PASSWORD` (schema migrations via Drizzle Kit)
- `BANK_ENCRYPTION_KEY` (64-character hex 32-byte AES-256-GCM key)
- `RECEIPT_SIGNING_SECRET` (HMAC-SHA256 signing secret for expiring PDF tokens)
- `SESSION_SIGNING_SECRET` (HMAC-SHA256 secret for persistent email/password session tokens across serverless/edge instances)
- `FIREBASE_PROJECT_ID` (optional override; defaults to `firebase-applet-config.json`)
- `DUAL_APPROVAL_THRESHOLD_PAISE` (default `5000000` = ₹50,000)

## Scripts

- `npm run dev` — Start full-stack Express + Vite dev server on port `3000`
- `npm run start` — Start production Node.js server (`node server.ts`)
- `npm run build` — Build production frontend bundle (`dist/`)
- `npm run lint` — TypeScript strict type-checking (`tsc --noEmit`)
- `npm test` — Execute Vitest automated test suite

## Deployment Guides (GitHub, Vercel, Cloudflare Pages, Embarko)

### 1. GitHub
Push the repository to `main`.
- **CI Workflow (`.github/workflows/ci.yml`)** runs `npm install`, `npm run lint`, `npm test`, and `npm run build` on every push and pull request.
- **GitHub Pages Workflow (`.github/workflows/static.yml`)** builds `./dist` cleanly with `npm run build` and deploys static assets (including `404.html` SPA routing fallback).

### 2. Vercel
`vercel.json` and `api/index.ts` configure both the Vite frontend (`dist/`) and the Express `/api/v1/*` Serverless Function automatically:
- **Framework Preset**: Vite (read automatically from `vercel.json`)
- **Build Command**: `npm run build`
- **Output Directory**: `dist`
- **Node.js Version**: 22.x (recommended in Vercel Project Settings)
- **Recommended Env Vars on Vercel**: Set `SESSION_SIGNING_SECRET`, `BANK_ENCRYPTION_KEY`, `RECEIPT_SIGNING_SECRET`, and PostgreSQL `SQL_HOST` / `SQL_DB_NAME` / `SQL_USER` / `SQL_PASSWORD` for persistent relational data across serverless cold starts.

### 3. Cloudflare Pages
Connect your GitHub repository to Cloudflare Pages:
- **Build command**: `npm run build`
- **Build output directory**: `dist`
- **API Functions**: `functions/api/[[path]].ts` automatically handles `/api/v1/*` at the edge with Firebase ID token verification and session auth. `public/_headers` configures security headers while keeping SPA routing intact.
- **Optional Env Vars on Cloudflare Pages**: Set `SESSION_SIGNING_SECRET` and `BOOTSTRAP_ADMIN_EMAIL` (if different from the default owner email).

### 4. Firebase Google Sign-In Authorized Domains (Required After Deploy)
Whenever you deploy to a new domain (`*.vercel.app`, `*.pages.dev`, `*.github.io`, or custom domain):
1. Open **Firebase Console** → **Authentication** → **Settings** → **Authorized domains**.
2. Click **Add domain** and add your deployed hostname (for example, `your-app.vercel.app` or `your-app.pages.dev`).

## Production Readiness Checklist

1. Set dedicated `BANK_ENCRYPTION_KEY`, `RECEIPT_SIGNING_SECRET`, and `SESSION_SIGNING_SECRET` values in environment secrets.
2. Enable TOTP MFA in **Security Settings** for all `SUPER_ADMIN` accounts.
3. Register your real receiving bank account & UPI ID in **Settings → Payment Configuration → Receiving Accounts**, perform a manual check in your banking application, and record the Manual Configuration Check attestation.
4. Configure legal business identity and explicit GST/Non-GST tax treatment in **Security Settings** prior to issuing tax invoices.
5. Schedule encrypted daily PostgreSQL backups (`pg_dump --format=custom`) and verify restore procedures (`pg_restore`) in a staging database before cutover.
