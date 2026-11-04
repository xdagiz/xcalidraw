import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";

import { codedError } from "@shared/errors";
import type { RemoteCommand, RemotePresentationState } from "@shared/remote";

import type { RemoteSession } from "./session";

export type RemoteAssets = {
  html: string;
  css: string;
  js: string;
};

export type RemoteLogger = {
  info: (...args: unknown[]) => void;
  warn: (...args: unknown[]) => void;
};

export type RemoteRateLimit = {
  windowMs: number;
  max: number;
};

export type RemoteServer = {
  origin: string;
  port: number;
  broadcastState: (state: RemotePresentationState) => void;
  end: (reason: "ended" | "disconnected") => void;
  close: () => Promise<void>;
};

type Options = {
  address: string;
  session: RemoteSession;
  assets: RemoteAssets;
  onCommand: (command: RemoteCommand) => void;
  onPaired: () => void;
  port?: number;
  pairLimit?: RemoteRateLimit;
  commandLimit?: RemoteRateLimit;
  logger?: RemoteLogger;
};

const DEFAULT_PAIR_LIMIT: RemoteRateLimit = { windowMs: 60_000, max: 10 };
const DEFAULT_COMMAND_LIMIT: RemoteRateLimit = { windowMs: 1_000, max: 30 };
const MAX_SSE_CLIENTS = 8;
const SSE_KEEPALIVE_MS = 25_000;
const MAX_PAIR_BODY = 1024;
const MAX_COMMAND_BODY = 256;

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  "Content-Security-Policy": [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "connect-src 'self'",
    "img-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; "),
  "Cache-Control": "no-store",
};

const JSON_TYPE = "application/json; charset=utf-8";

const send = (
  res: ServerResponse,
  status: number,
  headers: Record<string, string>,
  body?: string,
) => {
  res.writeHead(status, { ...SECURITY_HEADERS, ...headers });
  res.end(body);
};

const sendJson = (
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
) => send(res, status, { "Content-Type": JSON_TYPE, ...headers }, JSON.stringify(body));

const sendEmpty = (res: ServerResponse, status: number, headers: Record<string, string> = {}) =>
  send(res, status, headers);

const readBody = (req: IncomingMessage, limit: number) =>
  new Promise<Buffer | null>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = false;

    req.on("data", (chunk: Buffer) => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > limit) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(tooLarge ? null : Buffer.concat(chunks)));
    req.on("error", reject);
  });

const createLimiter = (limit: RemoteRateLimit) => {
  const buckets = new Map<string, { count: number; resetAt: number }>();
  return (key: string) => {
    const now = Date.now();
    const bucket = buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      buckets.set(key, { count: 1, resetAt: now + limit.windowMs });
      return true;
    }
    if (bucket.count >= limit.max) return false;
    bucket.count += 1;
    return true;
  };
};

const originHeader = (req: IncomingMessage) => {
  const value = req.headers.origin;
  return typeof value === "string" ? value : null;
};

const bearerToken = (req: IncomingMessage) => {
  const value = req.headers.authorization;
  if (typeof value !== "string") return null;
  const match = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(value);
  return match ? match[1] : null;
};

const isJson = (req: IncomingMessage) => {
  const value = req.headers["content-type"];
  if (typeof value !== "string") return false;
  return value.split(";")[0].trim().toLowerCase() === "application/json";
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const writeEvent = (res: ServerResponse, event: string, data: unknown) => {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
};

const handleClientError = (_error: Error, socket: Duplex) => {
  if (!socket.writable) return;
  socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
};

const parseCommand = (body: Buffer): RemoteCommand | null => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body.toString("utf8"));
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  if (parsed.command === "next" || parsed.command === "previous") {
    return { type: parsed.command };
  }
  if (parsed.command === "select" && typeof parsed.index === "number") {
    if (!Number.isInteger(parsed.index)) return null;
    return { type: "select", index: parsed.index };
  }
  return null;
};

export const startRemoteServer = async (options: Options): Promise<RemoteServer> => {
  const {
    address,
    session,
    assets,
    onCommand,
    onPaired,
    port: requestedPort,
    pairLimit = DEFAULT_PAIR_LIMIT,
    commandLimit = DEFAULT_COMMAND_LIMIT,
  } = options;
  const logger = options.logger ?? { info: () => undefined, warn: () => undefined };

  const pairAllowed = createLimiter(pairLimit);
  const commandAllowed = createLimiter(commandLimit);
  const clients = new Set<ServerResponse>();
  let keepAlive: ReturnType<typeof setInterval> | null = null;
  let origin = "";
  let expectedHost = "";
  let closePromise: Promise<void> | null = null;
  let closed = false;

  const stopKeepAlive = () => {
    if (keepAlive === null) return;
    clearInterval(keepAlive);
    keepAlive = null;
  };

  const endClients = (reason: "ended" | "disconnected") => {
    for (const client of clients) {
      writeEvent(client, "end", { reason });
      client.end();
    }
    clients.clear();
    stopKeepAlive();
  };

  const ensureKeepAlive = () => {
    if (keepAlive !== null || clients.size === 0) return;
    keepAlive = setInterval(() => {
      for (const client of clients) client.write(": ping\n\n");
    }, SSE_KEEPALIVE_MS);
    keepAlive.unref();
  };

  const close = () => {
    if (closePromise) return closePromise;
    closed = true;
    stopKeepAlive();
    for (const client of clients) client.end();
    clients.clear();
    closePromise = new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
    return closePromise;
  };

  const serveAsset = (
    req: IncomingMessage,
    res: ServerResponse,
    contentType: string,
    body: string,
  ) => {
    if (req.method !== "GET") {
      sendEmpty(res, 405, { Allow: "GET" });
      return;
    }
    send(res, 200, { "Content-Type": contentType }, body);
  };

  const handlePair = async (req: IncomingMessage, res: ServerResponse) => {
    if (req.method !== "POST") {
      sendEmpty(res, 405, { Allow: "POST" });
      return;
    }
    if (originHeader(req) !== origin) {
      sendEmpty(res, 403);
      return;
    }
    if (!pairAllowed(req.socket.remoteAddress ?? "unknown")) {
      sendJson(
        res,
        429,
        { error: "rate" },
        { "Retry-After": String(Math.ceil(pairLimit.windowMs / 1000)) },
      );
      return;
    }
    if (!isJson(req)) {
      sendEmpty(res, 415);
      return;
    }

    const body = await readBody(req, MAX_PAIR_BODY);
    if (body === null) {
      sendJson(res, 413, { error: "large" });
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(body.toString("utf8"));
    } catch {
      sendJson(res, 400, { error: "request" });
      return;
    }
    if (!isRecord(parsed) || typeof parsed.code !== "string") {
      sendJson(res, 400, { error: "request" });
      return;
    }

    const result = session.pair(parsed.code);
    if (!result.ok) {
      if (result.reason === "full") {
        sendJson(res, 409, { error: "full" });
        return;
      }
      sendJson(res, 401, { error: "pairing" });
      return;
    }

    onPaired();
    sendJson(res, 200, { token: result.token, state: session.getState() });
  };

  const handleState = (req: IncomingMessage, res: ServerResponse) => {
    if (req.method !== "GET") {
      sendEmpty(res, 405, { Allow: "GET" });
      return;
    }
    sendJson(res, 200, session.getState());
  };

  const handleCommand = async (req: IncomingMessage, res: ServerResponse, token: string) => {
    if (req.method !== "POST") {
      sendEmpty(res, 405, { Allow: "POST" });
      return;
    }
    if (originHeader(req) !== origin) {
      sendEmpty(res, 403);
      return;
    }
    if (!commandAllowed(token)) {
      sendJson(res, 429, { error: "rate" });
      return;
    }
    if (!isJson(req)) {
      sendEmpty(res, 415);
      return;
    }

    const body = await readBody(req, MAX_COMMAND_BODY);
    if (body === null) {
      sendJson(res, 413, { error: "large" });
      return;
    }

    const command = parseCommand(body);
    if (!command) {
      sendJson(res, 400, { error: "command" });
      return;
    }
    if (command.type === "select") {
      const count = session.getState().slideNames.length;
      if (command.index < 0 || command.index >= count) {
        sendJson(res, 400, { error: "command" });
        return;
      }
    }

    onCommand(command);
    sendJson(res, 202, { ok: true });
  };

  const handleEvents = (req: IncomingMessage, res: ServerResponse) => {
    if (req.method !== "GET") {
      sendEmpty(res, 405, { Allow: "GET" });
      return;
    }
    if (clients.size >= MAX_SSE_CLIENTS) {
      sendJson(res, 503, { error: "busy" });
      return;
    }

    res.writeHead(200, {
      ...SECURITY_HEADERS,
      "Content-Type": "text/event-stream; charset=utf-8",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.flushHeaders();
    res.socket?.setNoDelay(true);
    clients.add(res);
    writeEvent(res, "state", session.getState());
    ensureKeepAlive();

    res.on("close", () => {
      clients.delete(res);
      if (clients.size === 0) stopKeepAlive();
    });
  };

  const route = async (req: IncomingMessage, res: ServerResponse) => {
    const host = req.headers.host;
    if (host !== expectedHost) {
      sendEmpty(res, 403);
      return;
    }

    const pathname = new URL(req.url ?? "/", "http://localhost").pathname;

    if (pathname === "/") {
      serveAsset(req, res, "text/html; charset=utf-8", assets.html);
      return;
    }
    if (pathname === "/app.css") {
      serveAsset(req, res, "text/css; charset=utf-8", assets.css);
      return;
    }
    if (pathname === "/app.js") {
      serveAsset(req, res, "text/javascript; charset=utf-8", assets.js);
      return;
    }
    if (pathname === "/favicon.ico") {
      if (req.method !== "GET") {
        sendEmpty(res, 405, { Allow: "GET" });
        return;
      }
      sendEmpty(res, 204);
      return;
    }
    if (pathname === "/pair") {
      await handlePair(req, res);
      return;
    }

    if (pathname !== "/api/state" && pathname !== "/api/events" && pathname !== "/api/command") {
      sendEmpty(res, 404);
      return;
    }

    const token = bearerToken(req);
    if (token === null || !session.authorize(token)) {
      sendJson(res, 401, { error: "auth" });
      return;
    }

    if (pathname === "/api/state") {
      handleState(req, res);
      return;
    }
    if (pathname === "/api/events") {
      handleEvents(req, res);
      return;
    }
    await handleCommand(req, res, token);
  };

  const server: Server = createServer((req, res) => {
    void route(req, res).catch((error) => {
      logger.warn("[remote] request failed", error);
      if (!res.headersSent) {
        sendJson(res, 500, { error: "server" });
      } else if (!res.writableEnded) {
        res.end();
      }
    });
  });

  server.on("clientError", handleClientError);
  server.requestTimeout = 5_000;
  server.headersTimeout = 5_000;
  server.keepAliveTimeout = 5_000;

  await new Promise<void>((resolve, reject) => {
    const onError = (error: NodeJS.ErrnoException) => {
      server.off("listening", onListening);
      if (error.code === "EADDRINUSE") {
        reject(
          codedError("The phone remote port is in use", {
            code: "UNKNOWN",
            reason: "port-in-use",
          }),
        );
        return;
      }
      if (error.code === "EADDRNOTAVAIL" || error.code === "ENETUNREACH") {
        reject(
          codedError("No private LAN address is available", {
            code: "UNKNOWN",
            reason: "no-lan-address",
          }),
        );
        return;
      }
      reject(
        codedError(
          "Could not start the phone remote",
          { code: "UNKNOWN", reason: "io" },
          {
            cause: error,
          },
        ),
      );
    };
    const onListening = () => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(requestedPort ?? 0, address);
  });

  const addressInfo = server.address();
  if (addressInfo === null || typeof addressInfo === "string") {
    await close();
    throw codedError("Could not start the phone remote", { code: "UNKNOWN", reason: "io" });
  }

  const port = addressInfo.port;
  expectedHost = `${address}:${port}`;
  origin = `http://${expectedHost}`;

  server.on("error", (error) => {
    if (closed) return;
    logger.warn("[remote] server error", error);
    void close();
  });

  logger.info("[remote] listening", { address, port });

  return {
    origin,
    port,
    broadcastState: (state) => {
      session.setState(state);
      const current = session.getState();
      for (const client of clients) writeEvent(client, "state", current);
    },
    end: (reason) => endClients(reason),
    close,
  };
};
