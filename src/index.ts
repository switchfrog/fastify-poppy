import type { FastifyPluginAsync, FastifyReply, FastifySchema, RegisterOptions } from "fastify";
import {
  discoveryPath,
  metadataPath,
  parseOptions,
  type PoppyOptions as Options,
} from "./options.js";

function deny(reply: FastifyReply, statusCode: 404 | 405) {
  // Targeted cache policies override Cache-Control at shared caches.
  for (const header of [
    "CDN-Cache-Control",
    "Netlify-CDN-Cache-Control",
    "Vercel-CDN-Cache-Control",
    "Cloudflare-CDN-Cache-Control",
    "Surrogate-Control",
  ]) {
    reply.removeHeader(header);
  }
  return reply.header("Cache-Control", "no-store").code(statusCode).send({ statusCode });
}

// Node coalesces duplicate Host values and injected requests lack headersDistinct.
function duplicateHost(headers: string[]) {
  let seen = false;
  for (let i = 0; i < headers.length; i += 2) {
    if (headers[i].toLowerCase() !== "host") continue;
    if (seen) return true;
    seen = true;
  }
  return false;
}

const plugin: FastifyPluginAsync<Options & RegisterOptions> = async (
  app,
  { prefix, logLevel, logSerializers, ...options },
) => {
  if (app.prefix || prefix) throw new TypeError("[fastify-poppy] register at the origin root");
  const { documents, manageOAuthRoute } = parseOptions(options);

  function publish(path: string, key: "discovery" | "metadata") {
    // Fastify's implicit HEAD strips the payload before @fastify/compress negotiates encoding.
    app.all(
      path,
      {
        logLevel,
        logSerializers,
        schema: { hide: true } as FastifySchema,
        onRequest(request, reply, done) {
          reply.header("X-Content-Type-Options", "nosniff");
          if (request.method === "GET" || request.method === "HEAD") return done();
          deny(reply.header("Allow", "GET, HEAD"), 405);
        },
      },
      (request, reply) => {
        // request.host can prefer X-Forwarded-Host when trustProxy is on.
        const { host, ":authority": h2 } = request.raw.headers;
        const incoming = h2 ?? host;
        const pair =
          typeof incoming === "string" ? documents.get(incoming.toLowerCase()) : undefined;
        const body = pair?.[key];
        if (
          !body ||
          request.raw.url !== path ||
          duplicateHost(request.raw.rawHeaders) ||
          (h2 !== undefined && host !== undefined && documents.get(host.toLowerCase()) !== pair)
        ) {
          return deny(reply, 404);
        }
        const vary = reply.getHeader("Vary");
        if (!vary || !/(?:^|,)\s*(?:\*|host)\s*(?:,|$)/i.test(String(vary))) {
          reply.header("Vary", vary ? `${vary}, Host` : "Host");
        }
        return reply
          .type("application/json; charset=utf-8")
          .header("Cache-Control", "public, max-age=300")
          .send(body);
      },
    );
  }
  publish(discoveryPath, "discovery");
  if (manageOAuthRoute) publish(metadataPath, "metadata");
};

declare namespace poppy {
  export type PoppyOptions = Options;
}

// Match fastify-plugin's callable CommonJS export and registration metadata without a dependency.
const poppy = Object.assign(plugin, {
  default: plugin,
  fastifyPoppy: plugin,
  [Symbol.for("skip-override")]: true,
  [Symbol.for("fastify.display-name")]: "fastify-poppy",
  [Symbol.for("plugin-meta")]: { name: "fastify-poppy", fastify: "5.x" },
});

export = poppy;
