# DRIVE — Vercel production deployment

## Architecture

- Static frontend: `frontend/`
- API: NestJS 11 + TypeScript in a Vercel Node.js Function
- Routing: `/api/*` is handled by the NestJS function; static pages are served by Vercel
- Function region: Singapore (`sin1`)
- Database and authentication: Supabase project `CSE412_Project`
- AI: DRIVE AI chat via Vercel AI Gateway using `zai/glm-4.7-flash` (Bedrock provider preferred); voice transcription via `openai/gpt-transcribe`

## Required Vercel production environment variables

| Variable | Purpose |
|---|---|
| `SUPABASE_URL` | Supabase project URL |
| `SUPABASE_ANON_KEY` | Supabase legacy anon/publishable client key; RLS protects user data |
| `DRIVE_PUBLIC_URL` | Canonical Vercel production origin |
| `CORS_ORIGIN` | Allowed browser origin |
| `DRIVE_BKASH_NUMBER` | Manual bKash receiving number |
| `DRIVE_FARE_FINALIZATION_SECRET` | High-entropy server-only fare finalization secret |

Vercel OIDC is enabled for the project and is used by the Vercel AI Gateway adapter. Do not set a stale `AI_GATEWAY_API_KEY` when using OIDC. Do not expose server-only secrets in frontend variables. The Vercel deployment supplies `VERCEL_OIDC_TOKEN` automatically; no `GEMINI_API_KEY` or Cloudflare AI binding is required. `AI_GATEWAY_API_KEY` is only an optional server-side fallback for local or non-Vercel environments.

## Payment scope

Only these methods are supported:

1. **bKash:** passenger transfers the final BDT fare, submits the transaction ID, and an administrator verifies the transfer manually.
2. **Cash:** passenger pays the assigned driver; the driver confirms receipt.

Only manual bKash and cash are part of the production payment workflow; no automatic wallet or card gateway is enabled.

## Release procedure

1. Push the validated changes to `vercel-production`.
2. Confirm Vercel build and TypeScript checks succeed.
3. Test `/api/health` and `/api/health/ready`.
4. Test `/api/payments/methods` returns only bKash and cash.
5. Test Supabase authentication, profile retrieval and RLS-scoped reads.
6. Test DRIVE AI chat and voice transcription through Vercel AI Gateway.
7. Test passenger → driver → trip completion → final fare → bKash/cash → admin verification.
8. Promote the tested deployment to the production alias.

A successful build alone is not end-to-end acceptance. Complete the manual checklist in [TESTING.md](TESTING.md) before a public demonstration.
