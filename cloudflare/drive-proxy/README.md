# DRIVE public hostname proxy

The public app hostname is `https://drive.thumbsup0500.workers.dev`.

This small Worker forwards every request internally to the production application Worker, `cse412-project`, through a Cloudflare Service Binding. The production Worker remains responsible for all static files, API routes, DRIVE AI, Supabase access, and application secrets. The proxy contains no application secrets.

Do not deploy the root `wrangler.jsonc` to the `drive` Worker: that config belongs to the production application and requires its production bindings/secrets.

To deploy or refresh only the public hostname proxy from the repository root:

```bash
npm run deploy:drive-proxy
```

The Worker needs the `UPSTREAM` service binding to the `cse412-project` production environment and its `workers.dev` subdomain enabled.
