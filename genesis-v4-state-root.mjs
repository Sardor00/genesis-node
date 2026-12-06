import assert from "node:assert/strict";
import crypto from "node:crypto";
import canonicalize from "canonicalize";

export const STATE_ROOT_ACTIVATION_HEIGHT = 21;

export const STATE_ROOT_DOMAIN =
  "GENESIS-V4-STATE-ROOT";

export function requiresStateRoot(height) {
  assert(Number.isSafeInteger(height) && height >= 0);

  return height >= STATE_ROOT_ACTIVATION_HEIGHT;
}

export function calculateStateRoot(state) {
  assert(state && typeof state === "object");

  const canonical = canonicalize(state);

  assert.equal(typeof canonical, "string");

  return crypto.createHash("sha256")
    .update(STATE_ROOT_DOMAIN, "ascii")
    .update(Buffer.from([0]))
    .update(canonical, "utf8")
    .digest("hex");
}
