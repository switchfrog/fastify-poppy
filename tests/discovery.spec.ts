import Fastify from "fastify";
import { expect, it } from "vitest";
import swagger from "@fastify/swagger";
import poppy, { type PoppyOptions } from "../src/index";

const domain = "example.test";
const organization = { name: "Example", domain };
const issuer = "https://login.example.test/%7Btenant%7D";
const discovery = "/.well-known/poppy.json";
const metadata = "/.well-known/oauth-protected-resource";
const headers = { host: domain };
const protocol = {
  type: "poppy",
  endpoint: "https://example.test/support",
  description: "Returns",
};
const mcp = { type: "mcp" as const, url: "https://example.test/mcp", description: "Search" };
const join = "https://example.test/join";

it("publishes a snapshot of the public fields and separates RFC 9728 scopes", async ({
  onTestFinished,
}) => {
  const app = Fastify({ exposeHeadRoutes: false, trustProxy: true });
  onTestFinished(() => app.close());
  const scopes = { "orders:read": "View orders" };
  const scope_hints = { "orders:read": { changes: "none", personal_data: true } } as const;
  const agent = { protocols: [{ ...protocol, access: "signed_in" }] } as const;
  const tasks = { endpoint: "https://example.test/tasks" };
  const extensions = {
    "example.test/delivery": [
      { version: "1", endpoint: "https://example.test/delivery", modes: ["pickup"] },
    ],
    "mediated-sign-in": [
      {
        version: "1",
        fields: [{ name: "pin", label: "PIN", secret: true }],
        scopes: ["orders:read"],
      },
    ],
  };
  const web = { unscoped: true, browser_session_endpoint: join };
  const apis = [
    mcp,
    { type: "openapi" as const, url: "https://example.test/openapi.json", description: "Orders" },
  ];
  const hosts = [domain, "SHOP.EXAMPLE.TEST:8443"];
  await app.register(poppy, {
    organization,
    hosts,
    web,
    apis,
    agent,
    tasks,
    extensions,
    oauth: { issuer, scopes, scope_hints, scopes_supported: ["orders:read", "orders:read"] },
  });
  hosts.push("other.test");
  const domain2 = "shop.example.test:8443";
  const requestHeaders = { host: domain2, "x-forwarded-host": "other.test" };
  const response = await app.inject({ url: discovery, headers: requestHeaders });
  expect(response.json()).toEqual({
    protocol_version: "1.0",
    organization: { name: "Example", domain: domain2 },
    web,
    apis,
    agent,
    tasks,
    extensions,
    auth: { issuer, scopes, scope_hints },
  });
  const resource = await app.inject({ url: metadata, headers: requestHeaders });
  expect(resource.json()).toEqual({
    resource: "https://" + domain2,
    authorization_servers: [issuer],
    scopes_supported: ["orders:read"],
  });
  for (const url of [metadata, discovery]) {
    const head = await app.inject({ method: "HEAD", url, headers: requestHeaders });
    expect(head.statusCode).toBe(200);
    expect(head.body).toBe("");
    expect(head.headers.vary).toBe("Host");
    for (const host of ["other.test", domain2 + ":443", "example.test:444", "example.test."]) {
      const denied = await app.inject({ url, headers: { host, "x-forwarded-host": domain } });
      expect(denied.statusCode).toBe(404);
      expect(denied.headers["cache-control"]).toBe("no-store");
      expect(denied.json()).toEqual({ statusCode: 404 });
    }
  }
});

it("keeps disabled sign-in discoverable and omits empty supported scopes", async ({
  onTestFinished,
}) => {
  const app = Fastify();
  onTestFinished(() => app.close());
  const supported_versions = { "0.4": "https://example.test/v04.json" };
  await app.register(poppy, {
    organization,
    web: { disabled: true },
    agent: { protocols: [protocol] },
    supported_versions,
    oauth: { issuer, disabled: true, scopes_supported: [] },
  });
  const result = await app.inject({ url: discovery, headers: { host: "EXAMPLE.TEST:443" } });
  expect(result.json()).toMatchObject({
    organization,
    supported_versions,
    web: { disabled: true },
    auth: { issuer, disabled: true },
  });
  expect((await app.inject({ url: metadata, headers })).json()).toEqual({
    resource: "https://example.test",
    authorization_servers: [issuer],
  });
});

it("leaves app-owned metadata alone and reserves disabled discovery", async ({
  onTestFinished,
}) => {
  const app = Fastify();
  onTestFinished(() => app.close());
  app.get(metadata, () => ({ custom: true }));
  await app.register(poppy, { organization, enabled: false, manageOAuthRoute: false });
  expect((await app.inject({ url: metadata, headers })).json()).toEqual({ custom: true });
  const response = await app.inject({ url: discovery, headers });
  expect(response.statusCode).toBe(404);
  expect(response.headers["cache-control"]).toBe("no-store");
});

it("rejects writes before parsing a body, and never endorses a query URL", async ({
  onTestFinished,
}) => {
  const app = Fastify();
  onTestFinished(() => app.close());
  await app.register(poppy, { organization });
  for (const url of [discovery, metadata]) {
    for (const method of ["POST", "PUT", "DELETE", "PATCH", "OPTIONS"] as const) {
      const res = await app.inject({
        url,
        method,
        headers: { ...headers, "content-type": "application/json" },
        payload: "[",
      });
      expect(res.statusCode).toBe(405);
      expect(res.headers.allow).toBe("GET, HEAD");
      expect(res.headers["cache-control"]).toBe("no-store");
    }
  }
  expect((await app.inject({ url: discovery + "?preview", headers })).statusCode).toBe(404);
});

it("accepts Fastify registration settings while hiding discovery from Swagger", async ({
  onTestFinished,
}) => {
  const app = Fastify();
  onTestFinished(() => app.close());
  await app.register(swagger, {
    openapi: { openapi: "3.0.3", info: { title: "Store", version: "1" } },
  });
  app.get("/orders", () => []);
  const logSerializers = { req: () => "request" };
  await app.register(poppy, { organization, prefix: "", logLevel: "warn", logSerializers });
  await app.ready();
  expect(Object.keys(app.swagger().paths ?? {})).toEqual(["/orders"]);
  const result = await app.inject({ url: discovery, headers });
  expect(result.json()).toEqual({ organization, protocol_version: "1.0", web: {} });
  expect((await app.inject({ url: metadata, headers })).statusCode).toBe(404);
});

it("rejects a route prefix with root registration guidance", async ({ onTestFinished }) => {
  const app = Fastify();
  onTestFinished(() => app.close());
  await expect(app.register(poppy, { organization, prefix: "/app" }).ready()).rejects.toThrow(
    "register at the origin root",
  );
});

it("keeps existing wildcard OAuth metadata available when opted out", async ({
  onTestFinished,
}) => {
  const app = Fastify();
  onTestFinished(() => app.close());
  app.get("/.well-known/:file", () => ({ resource: "https://example.test" }));
  await app.register(poppy, { organization, hosts: ["127.0.0.1:3000"], manageOAuthRoute: false });
  const local = { host: "127.0.0.1:3000" };
  expect((await app.inject({ url: metadata, headers: local })).json()).toEqual({
    resource: "https://example.test",
  });
  expect((await app.inject({ url: discovery, headers: local })).json().organization.domain).toBe(
    local.host,
  );
});

it("publishes normalized versions and agent and extension fields for every host", async ({
  onTestFinished,
}) => {
  const app = Fastify();
  onTestFinished(() => app.close());
  const hosts = [domain, "other.test"];
  const fields = [{ name: " pin ", label: " PIN ", secret: true }];
  const tasks = { endpoint: join };
  await app.register(poppy, {
    organization,
    hosts,
    oauth: { issuer },
    web: { browser_session_endpoint: join },
    tasks,
    agent: {
      protocols: [{ ...protocol, type: " poppy ", description: " Returns ", access: "signed_in" }],
    },
    extensions: {
      "browser-control": [{ version: "1" }],
      operations: [{ version: "3", endpoint: "https://example.test/ops" }],
      "mediated-sign-in": [{ version: " 1 ", scopes: ["orders"], fields }],
    },
  });
  fields[0].secret = false;
  tasks.endpoint = "http://other.example";
  for (const host of hosts) {
    const response = await app.inject({ url: discovery, headers: { host } });
    expect(response.json()).toMatchObject({
      tasks: { endpoint: join },
      agent: { protocols: [{ ...protocol, access: "signed_in" }] },
      extensions: {
        "mediated-sign-in": [
          {
            version: "1",
            scopes: ["orders"],
            fields: [{ name: "pin", label: "PIN", secret: true }],
          },
        ],
      },
    });
  }
});

const field = { name: "pin", label: "PIN", secret: true };
it.each([
  [{ scopes: ["bad token"] }, "scope token"],
  [{ fields: [{ ...field, name: " client_secret " }] }, "reserved sign-in parameter"],
  [{ fields: [{ ...field, secret: "no" }] }, "expected a boolean"],
  [{ fields: [] }, "expected at least one entry"],
] as const)("validates padded Mediated Sign-In v1: %j", async (changes, reason) => {
  const app = Fastify();
  try {
    const entry = { version: " 1 ", scopes: ["read"], fields: [field], ...changes };
    await expect(
      app
        .register(poppy, {
          organization,
          oauth: { issuer },
          extensions: { "mediated-sign-in": [entry] },
        })
        .ready(),
    ).rejects.toThrow(reason);
  } finally {
    await app.close();
  }
});

const cycle: Record<string, unknown> = {};
cycle.self = cycle;
it.each([
  NaN,
  Infinity,
  1n,
  undefined,
  Symbol(),
  () => 0,
  new Date(),
  cycle,
  { toJSON: () => 42 },
  {
    get value() {
      throw Error("getter ran");
    },
  },
])("rejects non-JSON extensions even when disabled (#%#)", async (value) => {
  const app = Fastify();
  try {
    const extensions = { "example.test/demo": [{ version: "1", extra: { value } }] };
    await expect(
      app.register(poppy, { organization, enabled: false, extensions } as PoppyOptions).ready(),
    ).rejects.toThrow("extensions.example.test/demo.0");
  } finally {
    await app.close();
  }
});

it.each(["Origin, HOST", "*"])(
  "preserves Vary %s and clears targeted denial caching",
  async (vary) => {
    const app = Fastify();
    app.addHook("onRequest", async (_request, reply) => {
      reply
        .header("Vary", vary)
        .header("CDN-Cache-Control", "public")
        .header("Surrogate-Control", "max-age=30");
    });
    try {
      await app.register(poppy, { organization });
      expect((await app.inject({ url: discovery, headers })).headers.vary).toBe(vary);
      for (const response of [
        await app.inject({ url: discovery, headers: { Host: [domain, "other.test"] } }),
        await app.inject({ url: metadata, headers, method: "POST" }),
      ]) {
        expect(response.headers["cache-control"]).toBe("no-store");
        expect(response.headers["cdn-cache-control"]).toBeUndefined();
        expect(response.headers["surrogate-control"]).toBeUndefined();
        expect(response.headers["x-content-type-options"]).toBe("nosniff");
      }
    } finally {
      await app.close();
    }
  },
);

it.each([
  { unknownSetting: true },
  { extensions: { "browser-control": [{ version: " 1 " }] } },
  { extensions: { operations: [{ version: "3", endpoint: "https://example.test/ops" }] } },
  { supported_versions: { "0.4": "https://example.test" + discovery } },
  { supported_versions: { "0.4": "https://example.test" + metadata } },
  { tasks: Object.defineProperty({}, "endpoint", { value: join }) },
  {
    agent: {
      get protocols() {
        return [protocol];
      },
    },
  },
  ...[
    "999.999.999.999",
    "0177.0.0.1",
    "0.0.0.0",
    "127.1",
    "0x7f.0.0.1",
    domain + ":443",
    domain + ":8443:443",
    domain + ":065",
    "*.example.test",
  ].map((host) => ({ hosts: [host] })),
  { hosts: [] },
  { protocol_version: "1.1" },
  { organization: { name: " ", domain } },
  { web: { disabled: true } },
  { web: { unscoped: true } },
  { web: { disabled: true, browser_session_endpoint: join }, apis: [mcp] },
  { web: { browser_session_endpoint: join + "?query" } },
  { oauth: { issuer: "https://example.test:443" } },
  { oauth: { issuer: issuer + "/{tenant}" } },
  { oauth: { issuer: issuer + "#" } },
  { oauth: { issuer, scopes_supported: ["bad token"] } },
  { oauth: { issuer, scopes: { read: "" } } },
  { oauth: { issuer, scope_hints: { read: { changes: "none" } } } },
  { apis: [{ ...mcp, url: mcp.url + "#fragment" }] },
  { apis: [{ ...mcp, url: "https://user@example.test/mcp" }] },
  { agent: { protocols: [] } },
  { agent: { protocols: [{ ...protocol, access: "signed_in" }] } },
  { tasks: { endpoint: "http://example.test/tasks" } },
  { extensions: { "example.test/foo": [] } },
  { extensions: { unregistered: [{ version: "1" }] } },
  { extensions: { "mediated-sign-in": [{ version: "1" }] } },
  { supported_versions: { "0.3": "https://other.test/version" } },
])("rejects invalid declarations at registration: %j", async (options) => {
  const app = Fastify();
  try {
    await expect(
      app.register(poppy, { organization, ...options } as PoppyOptions).ready(),
    ).rejects.toThrow("[fastify-poppy]");
  } finally {
    await app.close();
  }
});
