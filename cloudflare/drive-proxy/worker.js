const UPSTREAM_ORIGIN = "https://cse412-project.thumbsup0500.workers.dev";
const PUBLIC_ORIGIN = "https://drive.thumbsup0500.workers.dev";

export default {
  async fetch(request, env) {
    const incoming = new URL(request.url);
    const upstream = new URL(incoming.pathname + incoming.search, UPSTREAM_ORIGIN);
    const headers = new Headers(request.headers);
    headers.set("origin", PUBLIC_ORIGIN);
    headers.delete("host");

    const init = { method: request.method, headers, redirect: "manual" };
    if (request.method !== "GET" && request.method !== "HEAD") init.body = request.body;

    const response = await env.UPSTREAM.fetch(new Request(upstream.toString(), init));
    const responseHeaders = new Headers(response.headers);
    const location = responseHeaders.get("location");
    if (location) {
      try {
        const target = new URL(location, UPSTREAM_ORIGIN);
        if (target.origin === UPSTREAM_ORIGIN) {
          responseHeaders.set("location", PUBLIC_ORIGIN + target.pathname + target.search + target.hash);
        }
      } catch {}
    }
    if (responseHeaders.get("access-control-allow-origin") === UPSTREAM_ORIGIN) {
      responseHeaders.set("access-control-allow-origin", PUBLIC_ORIGIN);
    }
    responseHeaders.set("X-DRIVE-Canonical-Host", "drive.thumbsup0500.workers.dev");
    responseHeaders.set("X-DRIVE-Upstream", "cse412-project");
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers: responseHeaders });
  }
};
