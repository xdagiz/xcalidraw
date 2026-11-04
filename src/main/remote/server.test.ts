import { request } from "node:http";

import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { startRemoteServer } from "./server";
import type { RemoteServer } from "./server";
import { createRemoteSession } from "./session";

const assets = {
  html: "<!doctype html><html><body>phone remote</body></html>",
  css: "body { color: black; }",
  js: "console.log('remote');",
};

const servers: RemoteServer[] = [];

const start = async (options: Partial<Parameters<typeof startRemoteServer>[0]> = {}) => {
  const session = options.session ?? createRemoteSession();
  const server = await startRemoteServer({
    address: "127.0.0.1",
    session,
    assets,
    onCommand: () => undefined,
    onPaired: () => undefined,
    port: 0,
    ...options,
  });
  servers.push(server);
  return { server, session };
};

const postJson = (
  origin: string,
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
) =>
  fetch(`${origin}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin, ...headers },
    body: JSON.stringify(body),
  });

const pairToken = async (origin: string, code: string) => {
  const response = await postJson(origin, "/pair", { code });
  expect(response.status).toBe(200);
  const payload = (await response.json()) as { token: string };
  return payload.token;
};

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

const readEvent = async (
  reader: ReadableStreamDefaultReader<Uint8Array>,
  decoder: TextDecoder,
  getBuffer: () => string,
  setBuffer: (value: string) => void,
) => {
  while (true) {
    const buffer = getBuffer();
    const split = buffer.indexOf("\n\n");
    if (split !== -1) {
      const block = buffer.slice(0, split);
      setBuffer(buffer.slice(split + 2));
      return block;
    }
    const { value, done } = await reader.read();
    if (done) return null;
    setBuffer(buffer + decoder.decode(value, { stream: true }));
  }
};

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

describe("remote server", () => {
  it("serves the phone page with security headers", async () => {
    const { server } = await start();
    const response = await fetch(server.origin);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/html");
    expect(response.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.text()).toContain("phone remote");
  });

  it("rejects a foreign Host header", async () => {
    const { server } = await start();
    const status = await new Promise<number>((resolve, reject) => {
      const req = request(
        {
          hostname: "127.0.0.1",
          port: server.port,
          path: "/",
          method: "GET",
          headers: { Host: "evil.example" },
        },
        (response) => {
          response.resume();
          resolve(response.statusCode ?? 0);
        },
      );
      req.on("error", reject);
      req.end();
    });
    expect(status).toBe(403);
  });

  it("requires the same origin for pairing", async () => {
    const { server } = await start();
    const missing = await fetch(`${server.origin}/pair`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: "ABCDEFGH" }),
    });
    expect(missing.status).toBe(403);

    const wrong = await postJson(
      server.origin,
      "/pair",
      { code: "ABCDEFGH" },
      { Origin: "http://evil.example" },
    );
    expect(wrong.status).toBe(403);
  });

  it("pairs once with the issued code", async () => {
    const { server, session } = await start();
    const { code } = session.issueCode();

    const wrong = await postJson(server.origin, "/pair", { code: "ZZZZZZZZ" });
    expect(wrong.status).toBe(401);

    const first = await postJson(server.origin, "/pair", { code });
    expect(first.status).toBe(200);
    const payload = (await first.json()) as { token: string; state: unknown };
    expect(payload.token).toHaveLength(43);
    expect(payload.state).toEqual({ index: 0, slideNames: [] });

    const second = await postJson(server.origin, "/pair", { code });
    expect(second.status).toBe(401);
  });

  it("rejects an oversized pairing body", async () => {
    const { server } = await start();
    const response = await postJson(server.origin, "/pair", { code: "A".repeat(2000) });
    expect(response.status).toBe(413);
  });

  it("guards state and commands with the bearer token", async () => {
    const onCommand = vi.fn();
    const { server, session } = await start({ onCommand });
    const { code } = session.issueCode();
    const token = await pairToken(server.origin, code);

    expect((await fetch(`${server.origin}/api/state`)).status).toBe(401);
    const state = await fetch(`${server.origin}/api/state`, { headers: bearer(token) });
    expect(state.status).toBe(200);
    expect(await state.json()).toEqual({ index: 0, slideNames: [] });

    expect((await postJson(server.origin, "/api/command", { command: "next" })).status).toBe(401);

    const next = await postJson(server.origin, "/api/command", { command: "next" }, bearer(token));
    expect(next.status).toBe(202);
    expect(onCommand).toHaveBeenCalledWith({ type: "next" });
  });

  it("rejects an out-of-range slide selection", async () => {
    const onCommand = vi.fn();
    const { server, session } = await start({ onCommand });
    const { code } = session.issueCode();
    const token = await pairToken(server.origin, code);
    server.broadcastState({ index: 0, slideNames: ["Intro", "Demo"] });

    const invalid = await postJson(
      server.origin,
      "/api/command",
      { command: "select", index: 5 },
      bearer(token),
    );
    expect(invalid.status).toBe(400);

    const valid = await postJson(
      server.origin,
      "/api/command",
      { command: "select", index: 1 },
      bearer(token),
    );
    expect(valid.status).toBe(202);
    expect(onCommand).toHaveBeenCalledWith({ type: "select", index: 1 });
  });

  it("rate limits pairing attempts", async () => {
    const { server } = await start({ pairLimit: { windowMs: 60_000, max: 2 } });
    expect((await postJson(server.origin, "/pair", { code: "AAAAAAAA" })).status).toBe(401);
    expect((await postJson(server.origin, "/pair", { code: "AAAAAAAA" })).status).toBe(401);
    const limited = await postJson(server.origin, "/pair", { code: "AAAAAAAA" });
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("60");
  });

  it("streams state and end events", async () => {
    const { server, session } = await start();
    const { code } = session.issueCode();
    const token = await pairToken(server.origin, code);
    server.broadcastState({ index: 1, slideNames: ["Intro", "Demo"] });

    const response = await fetch(`${server.origin}/api/events`, { headers: bearer(token) });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    if (response.body === null) throw new Error("missing stream");

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    const next = () =>
      readEvent(
        reader,
        decoder,
        () => buffer,
        (value) => {
          buffer = value;
        },
      );

    const initial = await next();
    expect(initial).toContain("event: state");
    expect(initial).toContain('"slideNames":["Intro","Demo"]');

    server.broadcastState({ index: 0, slideNames: ["Intro", "Demo"] });
    const update = await next();
    expect(update).toContain("event: state");
    expect(update).toContain('"index":0');

    server.end("ended");
    const end = await next();
    expect(end).toContain("event: end");
    expect(end).toContain('"reason":"ended"');

    const done = await reader.read();
    expect(done.done).toBe(true);
  });

  it("closes the listener and active streams", async () => {
    const { server, session } = await start();
    const { code } = session.issueCode();
    const token = await pairToken(server.origin, code);
    const origin = server.origin;

    const response = await fetch(`${origin}/api/events`, { headers: bearer(token) });
    if (response.body === null) throw new Error("missing stream");
    const reader = response.body.getReader();

    await server.close();
    await server.close();

    let done = false;
    while (!done) {
      const result = await reader.read();
      done = result.done;
    }
    await expect(fetch(origin)).rejects.toBeTruthy();
  });
});
