import type { FastifyPluginAsync, FastifySchema, RegisterOptions } from "fastify";
import {
  createResponder,
  discoveryPath,
  metadataPath,
  parseOptions,
  staleHeaders,
  type Extension,
  type Json,
  type OAuth,
  type PoppyOptions,
} from "poppy-core";

interface Options extends Omit<PoppyOptions, "supabaseUrl" | "auth" | "oauth"> {
  oauth?: Omit<OAuth, "resourcePaths"> | undefined;
}

// Plugin options must be plain data. Reading a getter during registration can execute user code.
function checkData(value: unknown, path: string, parents = new Set<object>()) {
  if (!value || typeof value !== "object") return;
  if (parents.has(value)) throw new TypeError(`${path}: circular reference`);
  parents.add(value);
  for (const [key, field] of Object.entries(Object.getOwnPropertyDescriptors(value))) {
    if (key === "length" && Array.isArray(value)) continue;
    if (!field.enumerable || !("value" in field))
      throw new TypeError(`${path}.${key}: expected plain enumerable data`);
    checkData(field.value, `${path}.${key}`, parents);
  }
  parents.delete(value);
}

function trimName(field: Json): Json {
  if (!field || typeof field !== "object" || !("name" in field) || typeof field.name !== "string")
    return field;
  return { ...field, name: field.name.trim() };
}

function normalizeEntry(name: string, entry: Extension) {
  if (typeof entry?.version !== "string") return entry;
  const version = entry.version.trim();
  if (name === "mediated-sign-in" && version === "1" && Array.isArray(entry.fields))
    return { ...entry, version, fields: entry.fields.map(trimName) };
  return { ...entry, version };
}

function compile(options: Options) {
  try {
    checkData(options, "poppy");
    // Fastify configurations historically accept padded extension versions and sign-in names.
    const { extensions, manageOAuthRoute = true } = options;
    if (extensions && typeof extensions === "object" && !Array.isArray(extensions)) {
      options.extensions = Object.fromEntries(
        Object.entries(extensions).map(([name, entries]) => [
          name,
          Array.isArray(entries) ? entries.map((entry) => normalizeEntry(name, entry)) : entries,
        ]),
      );
    }
    // Guest sites reserve a root 404, not OAuth metadata for each advertised MCP URL.
    const config = parseOptions({
      ...options,
      manageOAuthRoute: !options.oauth && manageOAuthRoute === true ? false : manageOAuthRoute,
    });
    return createResponder({ ...config, manageOAuthRoute });
  } catch (cause) {
    if (!(cause instanceof TypeError)) throw cause;
    const message = cause.message
      .replace(/\[(\d+)\]/g, ".$1")
      .replace("reserved by OAuth", "reserved sign-in parameter")
      .replace("expected true or false", "expected a boolean")
      .replace("expected a non-empty array", "expected at least one entry");
    throw new TypeError(`[fastify-poppy] ${message}`, { cause });
  }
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
  const core = compile(options);

  function publish(path: string) {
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
          for (const header of staleHeaders) reply.removeHeader(header);
          reply
            .header("Allow", "GET, HEAD")
            .header("Cache-Control", "no-store")
            .code(405)
            .send({ statusCode: 405 });
        },
      },
      (request, reply) => {
        // request.host can prefer X-Forwarded-Host when trustProxy is on.
        const { host, ":authority": h2 } = request.raw.headers;
        const result = core.respond({
          path,
          // Fastify strips HEAD bodies after onSend hooks negotiate compression.
          method: "GET",
          host:
            request.raw.url === path && !duplicateHost(request.raw.rawHeaders)
              ? (h2 ?? host)
              : undefined,
          authority: host,
          ifMatch: request.raw.headers["if-match"],
          ifNoneMatch: request.raw.headers["if-none-match"],
        })!;
        for (const header of staleHeaders) reply.removeHeader(header);
        const vary = reply.getHeader("Vary");
        if (vary)
          result.headers.Vary = /(?:^|,)\s*(?:\*|host)\s*(?:,|$)/i.test(String(vary))
            ? String(vary)
            : `${vary}, Host`;
        if (result.status === 200 || result.status === 304)
          result.headers["Cache-Control"] = "public, max-age=300";
        return reply
          .headers(result.headers)
          .code(result.status)
          .send(result.status >= 400 ? { statusCode: result.status } : (result.body ?? undefined));
      },
    );
  }
  publish(discoveryPath);
  if (core.config.manageOAuthRoute) publish(metadataPath);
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
