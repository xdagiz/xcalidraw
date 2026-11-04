import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

import type { RemotePresentationState } from "@shared/remote";
import { REMOTE_MAX_PHONES, REMOTE_PAIRING_TTL_MS } from "@shared/remote";

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

const digestOf = (value: string) => createHash("sha256").update(value).digest();

const encodeCode = (bytes: Buffer) => {
  let bits = 0n;
  for (const byte of bytes) bits = (bits << 8n) | BigInt(byte);
  let code = "";
  for (let index = 7; index >= 0; index -= 1) {
    code += CROCKFORD[Number((bits >> BigInt(index * 5)) & 31n)];
  }
  return code;
};

export type RemoteSession = ReturnType<typeof createRemoteSession>;

export const createRemoteSession = (
  options: {
    now?: () => number;
    maxPhones?: number;
    pairingTtlMs?: number;
    randomBytes?: (size: number) => Buffer;
  } = {},
) => {
  const now = options.now ?? Date.now;
  const maxPhones = options.maxPhones ?? REMOTE_MAX_PHONES;
  const pairingTtlMs = options.pairingTtlMs ?? REMOTE_PAIRING_TTL_MS;
  const random = options.randomBytes ?? randomBytes;

  let codeDigest: Buffer | null = null;
  let codeExpiresAt: number | null = null;
  const tokenDigests = new Set<string>();
  let state: RemotePresentationState = { index: 0, slideNames: [] };

  const clearCode = () => {
    codeDigest = null;
    codeExpiresAt = null;
  };

  const dropExpiredCode = () => {
    if (codeExpiresAt !== null && now() >= codeExpiresAt) clearCode();
  };

  const issueCode = () => {
    const code = encodeCode(random(5));
    codeDigest = digestOf(code);
    codeExpiresAt = now() + pairingTtlMs;
    return { code, expiresAt: codeExpiresAt };
  };

  return {
    issueCode,
    hasCode: () => {
      dropExpiredCode();
      return codeDigest !== null;
    },
    expiresAt: () => {
      dropExpiredCode();
      return codeExpiresAt;
    },
    pair: (
      input: string,
    ): { ok: true; token: string } | { ok: false; reason: "invalid" | "expired" | "full" } => {
      if (codeDigest === null) return { ok: false, reason: "invalid" };
      const candidate = digestOf(input.trim().toUpperCase());
      if (!timingSafeEqual(candidate, codeDigest)) return { ok: false, reason: "invalid" };
      if (codeExpiresAt !== null && now() >= codeExpiresAt) {
        clearCode();
        return { ok: false, reason: "expired" };
      }
      if (tokenDigests.size >= maxPhones) return { ok: false, reason: "full" };

      const token = random(32).toString("base64url");
      tokenDigests.add(digestOf(token).toString("hex"));
      clearCode();
      return { ok: true, token };
    },
    authorize: (token: string) => {
      if (!TOKEN_PATTERN.test(token)) return false;
      const candidate = digestOf(token);
      let matched = false;
      for (const stored of tokenDigests) {
        matched = timingSafeEqual(candidate, Buffer.from(stored, "hex")) || matched;
      }
      return matched;
    },
    disconnectAll: () => {
      tokenDigests.clear();
      clearCode();
    },
    pairedCount: () => tokenDigests.size,
    setState: (next: RemotePresentationState) => {
      state = { index: next.index, slideNames: [...next.slideNames] };
    },
    getState: () => ({ index: state.index, slideNames: [...state.slideNames] }),
  };
};
