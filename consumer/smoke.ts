import { deepStrictEqual, equal } from "node:assert/strict";
import { fastify } from "fastify";
import poppy, { type PoppyOptions } from "fastify-poppy";

async function smoke() {
  const loaded = require("fastify-poppy");
  equal(typeof loaded, "function");
  equal(loaded, poppy);
  equal(loaded.default, poppy);
  equal(loaded.fastifyPoppy, poppy);
  equal((await import("fastify-poppy")).default, poppy);
  const options: PoppyOptions = { organization: { name: "Example", domain: "example.test" } };
  const headers = { host: options.organization.domain };
  const app = fastify();
  try {
    await app.register(poppy, options);
    const response = await app.inject({ url: "/.well-known/poppy.json", headers });
    equal(response.statusCode, 200);
    deepStrictEqual(response.json(), { protocol_version: "1.0", ...options, web: {} });
    const metadata = await app.inject({ url: "/.well-known/oauth-protected-resource", headers });
    equal(metadata.statusCode, 404);
    equal(metadata.headers["cache-control"], "no-store");
    deepStrictEqual(metadata.json(), { statusCode: 404 });
  } finally {
    await app.close();
  }
}

void smoke();
