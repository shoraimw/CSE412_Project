# DRIVE Cloudflare production deployment

## Production architecture

- **Hosting:** One Cloudflare Worker with Workers Static Assets
- **Worker:** `cse412-project`
- **Production URL:** https://cse412-project.thumbsup0500.workers.dev
- **Repository:** `shoraimw/CSE412_Project`
- **Production branch:** `main`
- **Frontend assets:** `frontend/`
- **NestJS API entrypoint:** `backend/src/worker.ts`
- **API prefix:** `/api`
- **Database/Auth:** Supabase project `CSE412_Project` (`aidltndgiavleorkbniw`)

The Worker serves static frontend assets for normal page requests. Requests under `/api/*` are passed to the NestJS API. A separate Pages project is not required for this deployment.

## Automated production deployment

Cloudflare Workers Builds is connected to the GitHub repository and configured to:

- Watch branch `main`
- Build on all repository paths (`*`)
- Run `npm run build`
- Deploy with `npx wrangler deploy`
- Use Cloudflare's account-scoped build token

The build process runs the backend TypeScript check, NestJS build, frontend smoke check, Wrangler dry run, and final Worker deployment. Do not use the retired GitHub Actions deployment workflow; its token belonged to the previous Cloudflare account.

## Worker configuration

`wrangler.jsonc` contains the Worker name, account ID, static asset directory, `/api/*` routing rule, Workers AI binding, and non-secret runtime variables.

### Non-secret runtime variables

- `SUPABASE_URL`
- `DRIVE_PUBLIC_URL`
- `CORS_ORIGIN`
- `SSLCOMMERZ_MODE`

### Cloudflare Worker secrets

- `SUPABASE_ANON_KEY`
- `DRIVE_FARE_FINALIZATION_SECRET`
- `DRIVE_PAYMENT_WEBHOOK_SECRET`

Secret values must never be committed to the repository or exposed to frontend JavaScript. The service-role key is not required for the current user-scoped API flows; only add it if a future server-side feature explicitly needs elevated access.

## Payment readiness

- Cash-on-arrival is supported.
- bKash requires the real `DRIVE_BKASH_NUMBER` Worker variable.
- bKash/Nagad transaction references are manually verified by an administrator.
- SSLCOMMERZ checkout requires `SSLCOMMERZ_STORE_ID`, `SSLCOMMERZ_STORE_PASSWORD`, and `DRIVE_PAYMENT_WEBHOOK_SECRET`.
- SSLCOMMERZ remains in sandbox mode until credentials are intentionally supplied.
- Do not claim that a payment is collected merely because a payment intent exists.

## Production verification checklist

1. Confirm the latest Cloudflare Workers Build completed successfully.
2. Confirm the latest Worker deployment is serving 100% traffic.
3. Open the production URL and verify the landing page and static assets.
4. Verify `/api/health` and `/api/health/ready`; readiness uses the public-read `fare_rules` table because `profiles` intentionally denies anonymous SELECT under RLS.
5. Test Supabase signup, login, OAuth redirect, profile, and refresh-token flow.
6. Test passenger, driver, vehicle-owner, and admin workflows using separate test accounts.
7. Test ride booking, vehicle-type matching, driver acceptance, trip start/completion, final fare, and ride history.
8. Test rental approval, payment proof submission, administrator verification, and receipts.
9. Test Women Safety Mode, trip sharing, SOS alerts, and mobile foreground GPS on real phones.
10. Test DRIVE AI text and voice with a microphone-enabled browser.
11. Check Cloudflare Worker logs and Supabase logs for runtime errors.
12. Test user isolation and RLS using separate accounts.

## Known external requirements and limitations

- A real bKash receiving number is not yet configured.
- SSLCOMMERZ live credentials are not configured.
- Supabase Auth must allow the production Worker URL for Google OAuth and password-recovery redirects.
- Browser foreground GPS is not native background tracking.
- SOS creates application alerts; it does not guarantee police dispatch or SMS/WhatsApp delivery.
- OpenStreetMap/OSRM estimates do not include guaranteed live traffic.
- Do not use real customer payment details during academic testing.
