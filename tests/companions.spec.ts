import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { buffer } from "node:stream/consumers";
import { request, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import Fastify from "fastify";
import compress from "@fastify/compress";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import serveStatic from "@fastify/static";
import { expect, it } from "vitest";
import poppy from "../src/index";

it("serves gzip GET and bodyless HEAD alongside security, CORS and a static SPA", async ({
  onTestFinished,
}) => {
  const root = await mkdtemp(join(tmpdir(), "fastify-poppy-"));
  const app = Fastify();
  onTestFinished(async () => {
    await app.close();
    await rm(root, { recursive: true, force: true });
  });
  await writeFile(join(root, "index.html"), "<main>Store</main>");
  await app.register(helmet);
  await app.register(cors, { origin: true });
  await app.register(compress, { threshold: 0 });
  await app.register(serveStatic, { root });
  app.setNotFoundHandler((_request, reply) => reply.sendFile("index.html"));
  const organization = { name: "Store", domain: "store.example" };
  await app.register(poppy, { organization });
  const origin = await app.listen({ host: "127.0.0.1", port: 0 });

  async function send(path: string, method: string, host: string) {
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      const headers = { host, origin: "https://shop.example", "accept-encoding": "gzip" };
      request(origin + path, { method, headers }, resolve)
        .on("error", reject)
        .end();
    });
    return { status: response.statusCode, headers: response.headers, body: await buffer(response) };
  }
  const discovery = "/.well-known/poppy.json";
  const preflight = await app.inject({
    method: "OPTIONS",
    url: discovery,
    headers: {
      host: organization.domain,
      origin: "https://shop.example",
      "access-control-request-method": "GET",
    },
  });
  expect(preflight.statusCode).toBe(204);
  expect(preflight.headers["access-control-allow-origin"]).toBe("https://shop.example");
  const duplicate = await new Promise<IncomingMessage>((resolve, reject) => {
    request(
      origin + discovery,
      { headers: ["Host", organization.domain, "Host", "other.example"] },
      resolve,
    )
      .on("error", reject)
      .end();
  });
  duplicate.resume();
  expect(duplicate.statusCode).toBe(404);
  expect(duplicate.headers["cache-control"]).toBe("no-store");
  for (const [path, host, status] of [
    [discovery, organization.domain, 200],
    ["/.well-known/oauth-protected-resource", organization.domain, 404],
    [discovery, "preview.example", 404],
  ] as const) {
    const get = await send(path, "GET", host);
    const head = await send(path, "HEAD", host);
    expect(get.status).toBe(status);
    expect(head.status).toBe(status);
    expect(get.headers["content-encoding"]).toBe("gzip");
    expect(get.headers["content-security-policy"]).toBeTruthy();
    expect(get.headers["access-control-allow-origin"]).toBe("https://shop.example");
    expect(get.headers["content-type"]).toBe("application/json; charset=utf-8");
    expect(head.body.length).toBe(0);
    for (const key of [
      "vary",
      "cache-control",
      "content-encoding",
      "content-length",
      "content-type",
    ])
      expect(head.headers[key]).toBe(get.headers[key]);
    const json = JSON.parse(gunzipSync(get.body).toString());
    if (status === 200) {
      expect(json).toEqual({ protocol_version: "1.0", organization, web: {} });
      expect(get.headers.vary?.toLowerCase().split(/, */)).toEqual(
        expect.arrayContaining(["origin", "host", "accept-encoding"]),
      );
    } else {
      expect(json).toEqual({ statusCode: 404 });
      expect(get.headers["cache-control"]).toBe("no-store");
    }
  }
  for (const path of ["/index.html", "/checkout"])
    expect(await (await fetch(origin + path)).text()).toBe("<main>Store</main>");
});
