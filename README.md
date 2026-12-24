# fastify-poppy

Fastify 5 plugin for [Personal Agent Protocol (Poppy 1.0)](https://personalagentprotocol.org/docs/1.0/spec#discovery) discovery, letting personal AI agents find your site, APIs, and OAuth server. Built on `poppy-core`, it registers `/.well-known/poppy.json` and, by default, `/.well-known/oauth-protected-resource` (for optional [RFC 9728](https://www.rfc-editor.org/rfc/rfc9728) OAuth resource metadata). Requires Fastify 5 on Node.js 20+.

Serving a static `poppy.json` from `@fastify/static` breaks down when staging or preview hosts answer with your production domain, or when a wildcard SPA fallback returns `200 text/html` on `/.well-known/oauth-protected-resource` where agents expect a JSON `404`. `fastify-poppy` checks the incoming `Host` header on each request: unlisted hosts get a JSON `404`, and when `oauth` is omitted, `/.well-known/oauth-protected-resource` returns a JSON `404` instead of falling through to an HTML route.

## Install

```sh
npm install fastify-poppy
```

## Quick start

Register `poppy` once at the root of your Fastify instance (not under a route `prefix`):

```ts
import Fastify from "fastify";
import poppy from "fastify-poppy";

const app = Fastify();

await app.register(poppy, {
  organization: { name: "Example", domain: "example.com" },
});

await app.listen({ port: 3000 });
```

CommonJS works with `const poppy = require("fastify-poppy")` (or `import poppy = require("fastify-poppy")` in TypeScript without `esModuleInterop`).

If your app already registers `/.well-known/oauth-protected-resource`, pass `manageOAuthRoute: false` so Fastify doesn't fail on a duplicate route registration.

### Testing locally

Against a local server on port `3000`, pass your configured `Host` header to `curl`:

```sh
curl -H 'Host: example.com' http://127.0.0.1:3000/.well-known/poppy.json
```

```json
{
  "protocol_version": "1.0",
  "organization": { "name": "Example", "domain": "example.com" },
  "web": {}
}
```

`web` defaults to `{}` (ordinary signed-out web browsing). If you also want to open the endpoint directly in a browser locally, include `127.0.0.1:3000` in `hosts: ["example.com", "127.0.0.1:3000"]` during dev; `localhost` and `[::1]` are rejected because Poppy requires a dotted domain or canonical IPv4 address.

To run the full discovery, host-isolation, and `HEAD` checks against a local or staging server, use [`poppy-conformance`](https://github.com/switchfrog/poppy-conformance):

```sh
npx poppy-conformance --url http://127.0.0.1:3000 --host example.com
```

## Advertising APIs and OAuth

```ts
import Fastify from "fastify";
import poppy, { type PoppyOptions } from "fastify-poppy";

const app = Fastify();

await app.register(poppy, {
  organization: {
    name: "Example",
    domain: "example.com",
    logo_uri: "https://example.com/logo.png",
  },
  apis: [
    { type: "openapi", url: "https://example.com/openapi.json", description: "Look up orders" },
    { type: "mcp", url: "https://example.com/mcp", description: "Search the catalog" },
  ],
  oauth: {
    issuer: "https://login.example.com",
    scopes_supported: ["orders:read"],
    scopes: { "orders:read": "View your orders" },
    scope_hints: {
      "orders:read": { changes: "none", personal_data: true },
    },
  },
} satisfies PoppyOptions);

await app.listen({ port: 3000 });
```

With `oauth` configured, the two routes emit:

```jsonc
// GET /.well-known/oauth-protected-resource -> 200
{
  "resource": "https://example.com",
  "authorization_servers": ["https://login.example.com"],
  "scopes_supported": ["orders:read"]
}

// GET /.well-known/poppy.json -> 200
{
  "protocol_version": "1.0",
  "organization": {
    "name": "Example",
    "domain": "example.com",
    "logo_uri": "https://example.com/logo.png"
  },
  "web": {},
  // ...apis, plus:
  "auth": {
    "issuer": "https://login.example.com",
    "scopes": { "orders:read": "View your orders" },
    "scope_hints": {
      "orders:read": { "changes": "none", "personal_data": true }
    }
  }
}
```

`scopes_supported` is optional: omitting it (or passing `[]`) leaves that key out of `oauth-protected-resource` so agents read supported scopes from your OAuth issuer's server metadata instead. Setting `oauth.disabled: true` (with `scopes_supported`, `scopes`, and `scope_hints` omitted) keeps returning `200` with your issuer identity on both endpoints and adds `auth.disabled: true` in `poppy.json` so agents don't offer sign-in.

## Options

`app.register(poppy, options)` validates all options and pre-serializes the JSON payloads before `app.listen()`, throwing a `TypeError` on malformed `https://` URLs, wildcards, or invalid option combinations:

```ts
export interface PoppyOptions {
  organization: {
    name: string;
    domain: string;      // dotted DNS name or IPv4 without scheme or :443, e.g. "example.com" or "shop.example.com:8443"
    logo_uri?: string;   // https:// URL
  };
  hosts?: readonly string[];      // replaces [organization.domain]; list organization.domain too to keep both
  enabled?: boolean;              // default: true; false returns a JSON 404 on registered paths
  manageOAuthRoute?: boolean;     // default: true
  web?: {
    disabled?: boolean;                // API/agent-only; requires apis or agent and no browser_session_endpoint
    unscoped?: boolean;                // browser sign-in grants full account access
    browser_session_endpoint?: string; // https:// base URL without trailing slash, query, or fragment
  };
  apis?: readonly {
    type: "openapi" | "mcp";
    url: string;         // https:// URL
    description: string;
  }[];
  oauth?: {
    issuer: string;      // https:// issuer URL without query or fragment
    disabled?: boolean;
    // Emitted in /.well-known/oauth-protected-resource. Must be omitted or [] when disabled is true or manageOAuthRoute is false.
    scopes_supported?: readonly string[];
    scopes?: Record<string, string>;      // emitted under auth.scopes in /.well-known/poppy.json
    scope_hints?: Record<string, {        // emitted under auth.scope_hints in /.well-known/poppy.json
      changes: "none" | "reversible" | "irreversible";
      personal_data: boolean;
    }>;
  };
  agent?: {
    protocols: readonly {
      type: string;
      endpoint: string;  // https:// URL
      description: string;
      access?: "session" | "signed_in";
    }[];
  };
  tasks?: { endpoint: string }; // https:// URL
  extensions?: Record<string, readonly ({
    version: string;
    endpoint?: string;   // https:// URL
  } & Record<string, Json>)[]>;
  // Maps older versions to https:// URLs on your domain, e.g. { "0.4": "https://example.com/poppy/0.4.json" }.
  // Only allowed when a single host is configured, and every URL must match that host.
  supported_versions?: Record<string, string>;
}

type Json = string | number | boolean | null | readonly Json[] | { [key: string]: Json };
```

When one Fastify instance serves multiple domains, list all of them in `hosts`. Each response sets `organization.domain` and the OAuth `resource` to whichever allowed host matched the request.

## Reverse proxies and plugin ordering

To prevent untrusted `X-Forwarded-Host` headers from spoofing another domain's discovery document, `fastify-poppy` reads `Host` (and HTTP/2 `:authority`) directly from `request.raw.headers`, even when Fastify's `trustProxy` option is enabled. If you deploy behind a CDN or PaaS proxy that rewrites `Host` to an internal origin hostname, configure the proxy to preserve the public `Host` header on `/.well-known/*`.

Register global `@fastify/helmet`, `@fastify/cors`, `@fastify/compress`, and rate-limiting plugins before `fastify-poppy`, and exempt both `.well-known` paths from any global `onRequest` authentication hook. Both routes set `schema: { hide: true }` so they stay out of `@fastify/swagger` specs.

Both routes handle exact `GET` and `HEAD` URLs only. Requests carrying a query string like `?v=1` return a JSON `404` (Poppy 1.0 forbids query strings on discovery URLs). Other HTTP methods return `405` with `Allow: GET, HEAD` unless an earlier hook such as `@fastify/cors`'s `OPTIONS` preflight handler answers first.

### Caching

`200` (and `304` on `If-None-Match: *`) responses include `Vary: Host` and `Cache-Control: public, max-age=300`, while `404`, `405`, and `412` responses send `Cache-Control: no-store`. Include `Host` in your CDN cache key and purge cached documents when changing domains or setting `enabled: false`.

## Contributing

Requires Node.js 22.18+:

```sh
npm ci
npm run typecheck
npm test
```

## License

[MIT](LICENSE)
