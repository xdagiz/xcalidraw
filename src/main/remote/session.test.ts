import { describe, expect, it } from "vite-plus/test";

import { createRemoteSession } from "./session";

const CROCKFORD = /^[0-9A-HJKMNP-TV-Z]{8}$/;

const makeSession = (options: { maxPhones?: number } = {}) => {
  let now = 1_000_000;
  let next = 0;
  const session = createRemoteSession({
    now: () => now,
    maxPhones: options.maxPhones,
    randomBytes: (size) => Buffer.alloc(size, next++),
  });
  return {
    session,
    advance: (ms: number) => {
      now += ms;
    },
  };
};

describe("remote session", () => {
  it("issues an eight-character Crockford code with a five-minute expiry", () => {
    const { session } = makeSession();
    const { code, expiresAt } = session.issueCode();
    expect(code).toMatch(CROCKFORD);
    expect(code).toHaveLength(8);
    expect(expiresAt).toBe(1_000_000 + 5 * 60 * 1000);
    expect(session.hasCode()).toBe(true);
    expect(session.expiresAt()).toBe(expiresAt);
  });

  it("does not consume the code on a wrong guess", () => {
    const { session } = makeSession();
    const { code } = session.issueCode();
    const wrong = code === "00000000" ? "11111111" : "00000000";
    expect(session.pair(wrong)).toEqual({ ok: false, reason: "invalid" });
    expect(session.hasCode()).toBe(true);
    expect(session.pair(code)).toMatchObject({ ok: true });
  });

  it("exchanges a code for a token once", () => {
    const { session } = makeSession();
    const { code } = session.issueCode();
    const result = session.pair(code);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.token).toHaveLength(43);
    expect(session.hasCode()).toBe(false);
    expect(session.pairedCount()).toBe(1);
    expect(session.authorize(result.token)).toBe(true);
    expect(session.pair(code)).toEqual({ ok: false, reason: "invalid" });
  });

  it("rejects an expired code", () => {
    const { session, advance } = makeSession();
    const { code } = session.issueCode();
    advance(5 * 60 * 1000);
    expect(session.pair(code)).toEqual({ ok: false, reason: "expired" });
    expect(session.hasCode()).toBe(false);
    expect(session.expiresAt()).toBeNull();
  });

  it("replaces the previous code", () => {
    const { session } = makeSession();
    const first = session.issueCode();
    const second = session.issueCode();
    expect(session.pair(first.code)).toEqual({ ok: false, reason: "invalid" });
    expect(session.pair(second.code)).toMatchObject({ ok: true });
  });

  it("caps paired phones and keeps the code usable at the cap", () => {
    const { session } = makeSession({ maxPhones: 2 });
    for (let index = 0; index < 2; index += 1) {
      const { code } = session.issueCode();
      expect(session.pair(code)).toMatchObject({ ok: true });
    }
    const blocked = session.issueCode();
    expect(session.pair(blocked.code)).toEqual({ ok: false, reason: "full" });
    expect(session.hasCode()).toBe(true);
    expect(session.pair(blocked.code)).toEqual({ ok: false, reason: "full" });
  });

  it("rejects tampered, malformed, and disconnected tokens", () => {
    const { session } = makeSession();
    const { code } = session.issueCode();
    const result = session.pair(code);
    if (!result.ok) throw new Error("pairing failed");

    const tampered = `${result.token[0] === "A" ? "B" : "A"}${result.token.slice(1)}`;
    expect(session.authorize(tampered)).toBe(false);
    expect(session.authorize("short")).toBe(false);
    expect(session.authorize("x".repeat(43))).toBe(false);

    session.disconnectAll();
    expect(session.authorize(result.token)).toBe(false);
    expect(session.pairedCount()).toBe(0);
  });

  it("copies state arrays", () => {
    const { session } = makeSession();
    const names = ["One", "Two"];
    session.setState({ index: 1, slideNames: names });
    names[0] = "Changed";
    expect(session.getState()).toEqual({ index: 1, slideNames: ["One", "Two"] });

    const state = session.getState();
    state.slideNames[1] = "Changed";
    expect(session.getState()).toEqual({ index: 1, slideNames: ["One", "Two"] });
  });
});
