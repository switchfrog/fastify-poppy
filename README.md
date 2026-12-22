# fastify-poppy

```sh
npm install fastify-poppy
```

Publish [Poppy 1.0 discovery](https://personalagentprotocol.org/docs/1.0/spec#discovery) in a Fastify 5 app. Register once at the root, before listening:

```ts
import Fastify from "fastify";
import poppy from "fastify-poppy";

const app = Fastify();
await app.register(poppy, {
  organization: { name: "Example", domain: "example.com" },
});
await app.listen({ port: 3000 });
```

> **Already serving `/.well-known/oauth-protected-resource`?** Set `manageOAuthRoute: false` at registration. Otherwise the plugin reserves that exact route even with `enabled: false` or no issuer. It takes precedence over wildcard proxies and static files, and an existing exact route will conflict.

Replace the name and domain, then serve the app over HTTPS. Fastify is a peer; the plugin has no runtime dependencies. TypeScript users can `import type { PoppyOptions } from "fastify-poppy"`. Without default import interop use `import poppy = require("fastify-poppy")`.

In a CommonJS application:

```ts
const poppy = require("fastify-poppy");

async function start() {
  const app = require("fastify")();
  await app.register(poppy, { organization: { name: "Example", domain: "example.com" } });
  await app.listen({ port: 3000 });
}

start().catch(console.error);
```

Try it locally, preserving the configured Host:

```sh
curl -i -H 'Host: example.com' http://127.0.0.1:3000/.well-known/poppy.json
```

```json
{
  "protocol_version": "1.0",
  "organization": { "name": "Example", "domain": "example.com" },
  "web": {}
}
```

This tells Personal Agents they can browse as signed-out visitors. Without an issuer, `/.well-known/oauth-protected-resource` returns a JSON 404 instead of a successful HTML fallback. The plugin publishes public declarations only. It does not detect agents, collect telemetry, verify Sessions, implement browser join or run an authorization server.

## Existing APIs and sign-in

Add only interfaces that already support the protocol. For example, replace the registration above with:

```ts
await app.register(poppy, {
  organization: { name: "Example", domain: "example.com", logo_uri: "https://example.com/logo.png" },
  apis: [
    { type: "openapi", url: "https://example.com/openapi.json", description: "Look up orders" },
    { type: "mcp", url: "https://example.com/mcp", description: "Search the catalog" },
  ],
  oauth: {
    issuer: "https://login.example.com",
    scopes_supported: ["orders:read"],
    scopes: { "orders:read": "View your orders" },
    scope_hints: { "orders:read": { changes: "none", personal_data: true } },
  },
});
```

`oauth` supplies `auth` in the Poppy document. The plugin publishes the issuer in `authorization_servers` and nonempty `scopes_supported` in [RFC 9728 metadata](https://www.rfc-editor.org/rfc/rfc9728) with `resource: "https://example.com"`. Your issuer must list each serving origin (no trailing slash) in `protected_resources`. Never put credentials here.

- `oauth.disabled: true` keeps issuer identity but advertises no agent sign-in. Omit supported scopes. Use `manageOAuthRoute: false` to leave the metadata route entirely to your application; maintain the issuer and scopes there.
- `web.browser_session_endpoint` advertises an existing [browser join flow](https://personalagentprotocol.org/docs/1.0/spec#web-browsing). Use an HTTPS base without a trailing slash, query or fragment. If you offer sign-in with join, support `poppy:browser-sign-in` and require it on the access token. If that scope gives full account access, set `web.unscoped: true`, describe the full access in the scope description and ask the user to approve it in Direct and Device Sign-In. To request no browser access, set `web.disabled: true`, omit join, and list an API or Company Agent.
- `agent.protocols` is a nonempty list of `{ type, endpoint, description }`. A `poppy` entry may specify `access: "session"` or `"signed_in"`. Signed-in access and Mediated Sign-In require an enabled issuer. `tasks: { endpoint }` points to your tasks service.
- `extensions` maps standard or domain-prefixed names to nonempty lists, e.g. `{ "example.com/gift-wrap": [{ version: "1", endpoint: "https://example.com/wrap" }] }`. Browser Control v1 and Operations with an endpoint require browser join. Extra extension fields must be plain JSON data, never accessors or functions. You are responsible for their extension-specific semantics.
- `supported_versions` links other versions to documents on the same single serving host, e.g. `{ "0.4": "https://example.com/poppy/0.4.json" }`. The root document always declares 1.0.

## Deployment

- Options are checked and documents serialized at registration. Use absolute HTTPS URLs without credentials, fragments, dot segments or explicit `:443`. Issuers cannot contain queries. Use a dotted DNS name or canonical IPv4 address, optionally with a non-default port. For a local test, use `hosts: ["127.0.0.1:3000"]` and request that exact authority. `localhost` and `[::1]` are not accepted.
- `hosts: ["example.com", "shop.example.com"]` **replaces** the default host. Each response names the matching lowercase authority. Preserve the public Host (or HTTP/2 authority) at the proxy; forwarding headers are ignored even with `trustProxy`. Unlisted hosts and `enabled: false` return JSON 404 with `Cache-Control: no-store`. An empty list is invalid.
- Register global Helmet, CORS, compression, rate limiting and custom HTTP methods first. Exempt both paths from global authentication. Swagger hides these routes. Keep the exact routes public and ahead of authentication, rewrites and SPA fallbacks at the edge. GET and HEAD use the same representation headers. Other Fastify methods return 405 with `Allow: GET, HEAD` unless an earlier hook handles the request, such as the default CORS preflight. With `preflightContinue: true`, handle OPTIONS before Poppy.
- Successes vary by Host and can be cached for five minutes. Preserve Vary and the authority in the CDN cache key. Purge cached responses when disabling discovery. Verify both paths on the public host and a denied preview host after deployment.

## Development

For Node ESM bundles, keep packages external (for example, esbuild `--packages=external`).

Use Node 24 and run `npm ci && npm run typecheck && npm test && npm pack`. The tests include live HTTP requests with Helmet, CORS, compression, static files and a custom fallback. Releases use an npm trusted publisher for this repository's `release.yml` workflow and the protected `npm` environment. Matching version tags publish prereleases to `next` and stable versions to `latest`.

[MIT](LICENSE)
