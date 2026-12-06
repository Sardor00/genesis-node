import crypto from "node:crypto";
import assert from "node:assert/strict";
import canonicalize from "canonicalize";

const CHAIN_ID = "GENESIS-V4-TESTNET-1";
const PREFIX = Buffer.from("GENESIS-V4-PEER-REQUEST", "ascii");
const PUBLIC_KEY_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

function payloadForRequest({
  publicKeyHex,
  method,
  path,
  timestamp,
  nonce,
  bodyHash
}) {
  const signedFields = {
    chainId: CHAIN_ID,
    publicKeyHex,
    method,
    path,
    timestamp,
    nonce
  };
  // Keep the historical GET signing payload byte-for-byte compatible.
  // A body hash is included only for body-bearing requests such as POST.
  if (bodyHash !== undefined) signedFields.bodyHash = bodyHash;
  return Buffer.concat([
    PREFIX,
    Buffer.from([0]),
    Buffer.from(canonicalize(signedFields), "utf8")
  ]);
}

export function createPeerIdentity() {
  const pair = crypto.generateKeyPairSync("ed25519");
  const der = pair.publicKey.export({
    format: "der",
    type: "spki"
  });

  return {
    privateKey: pair.privateKey,
    publicKeyHex: der.subarray(-32).toString("hex").toUpperCase()
  };
}

export function signPeerRequest(identity, {
  method,
  path,
  timestamp = Date.now(),
  nonce = crypto.randomBytes(32).toString("hex"),
  bodyHash
}) {
  assert(identity?.privateKey?.asymmetricKeyType === "ed25519");
  assert(/^[A-F0-9]{64}$/.test(identity.publicKeyHex));
  assert(Number.isSafeInteger(timestamp) && timestamp >= 0);
  assert(typeof method === "string" && method.length > 0);
  assert(typeof path === "string" && path.startsWith("/"));
  assert(/^[0-9a-f]{64}$/.test(nonce));
  if (bodyHash !== undefined) assert(/^[0-9a-f]{64}$/.test(bodyHash), "Invalid request body hash");

  const signature = crypto.sign(
    null,
    payloadForRequest({
      publicKeyHex: identity.publicKeyHex,
      method,
      path,
      timestamp,
      nonce,
      bodyHash
    }),
    identity.privateKey
  ).toString("hex");

  return {
    publicKeyHex: identity.publicKeyHex,
    timestamp,
    nonce,
    signature
  };
}

export function verifyPeerRequest(auth, {
  method,
  path,
  trustedPeers,
  replayCache,
  bodyHash,
  now = Date.now(),
  maxClockSkewMs = 30_000,
  maxReplayEntries = 10_000
}) {
  assert(auth && typeof auth === "object");
  assert(trustedPeers instanceof Set);
  assert(replayCache instanceof Map);

  const { publicKeyHex, timestamp, nonce, signature } = auth;

  assert(/^[A-F0-9]{64}$/.test(publicKeyHex), "Invalid peer public key");
  assert(trustedPeers.has(publicKeyHex), "Untrusted peer");
  assert(Number.isSafeInteger(timestamp), "Invalid peer timestamp");
  assert(Math.abs(now - timestamp) <= maxClockSkewMs, "Peer timestamp outside allowed window");
  assert(/^[0-9a-f]{64}$/.test(nonce), "Invalid peer nonce");
  assert(/^[0-9a-f]{128}$/.test(signature), "Invalid peer signature");
  if (bodyHash !== undefined) assert(/^[0-9a-f]{64}$/.test(bodyHash), "Invalid request body hash");

  const replayKey = `${publicKeyHex}:${nonce}`;

  for (const [key, expiresAt] of replayCache) {
    if (expiresAt < now) replayCache.delete(key);
  }

  assert(!replayCache.has(replayKey), "Replayed peer request");
  assert(replayCache.size < maxReplayEntries, "Peer replay cache is full");

  const publicKey = crypto.createPublicKey({
    key: Buffer.concat([
      PUBLIC_KEY_PREFIX,
      Buffer.from(publicKeyHex, "hex")
    ]),
    format: "der",
    type: "spki"
  });

  const valid = crypto.verify(
    null,
    payloadForRequest({
      publicKeyHex,
      method,
      path,
      timestamp,
      nonce,
      bodyHash
    }),
    publicKey,
    Buffer.from(signature, "hex")
  );

  assert(valid, "Invalid peer request signature");

  replayCache.set(replayKey, timestamp + maxClockSkewMs);

  return true;
}

const RESPONSE_PREFIX = Buffer.from(
  "GENESIS-V4-PEER-RESPONSE",
  "ascii"
);

function responsePayload({
  publicKeyHex,
  method,
  path,
  statusCode,
  timestamp,
  nonce,
  body
}) {
  return Buffer.concat([
    RESPONSE_PREFIX,
    Buffer.from([0]),
    Buffer.from(canonicalize({
      chainId: CHAIN_ID,
      publicKeyHex,
      method,
      path,
      statusCode,
      timestamp,
      nonce,
      body
    }), "utf8")
  ]);
}

export function signPeerResponse(identity, requestAuth, {
  method,
  path,
  statusCode = 200,
  body,
  timestamp = Date.now()
}) {
  assert(identity?.privateKey?.asymmetricKeyType === "ed25519");
  assert(/^[A-F0-9]{64}$/.test(identity.publicKeyHex));
  assert(/^[0-9a-f]{64}$/.test(requestAuth?.nonce));
  assert(Number.isInteger(statusCode) && statusCode >= 100 && statusCode <= 599);
  assert(Number.isSafeInteger(timestamp) && timestamp >= 0);
  assert(typeof method === "string" && method.length > 0);
  assert(typeof path === "string" && path.startsWith("/"));
  assert(body !== null && typeof body === "object" && !Array.isArray(body));

  const signature = crypto.sign(
    null,
    responsePayload({
      publicKeyHex: identity.publicKeyHex,
      method,
      path,
      statusCode,
      timestamp,
      nonce: requestAuth.nonce,
      body
    }),
    identity.privateKey
  ).toString("hex");

  return {
    publicKeyHex: identity.publicKeyHex,
    timestamp,
    statusCode,
    nonce: requestAuth.nonce,
    body,
    signature
  };
}

export function verifyPeerResponse(response, {
  method,
  path,
  requestAuth,
  trustedPeers,
  now = Date.now(),
  maxClockSkewMs = 30_000
}) {
  assert(response && typeof response === "object" && !Array.isArray(response));
  assert(trustedPeers instanceof Set);
  assert(/^[0-9a-f]{64}$/.test(requestAuth?.nonce));

  const {
    publicKeyHex,
    timestamp,
    statusCode,
    nonce,
    body,
    signature
  } = response;

  assert(/^[A-F0-9]{64}$/.test(publicKeyHex), "Invalid response public key");
  assert(trustedPeers.has(publicKeyHex), "Untrusted response signer");
  assert.equal(nonce, requestAuth.nonce, "Response does not match request nonce");
  assert(Number.isInteger(statusCode) && statusCode >= 100 && statusCode <= 599,
    "Invalid response status code");
  assert(Number.isSafeInteger(timestamp), "Invalid response timestamp");
  assert(
    Math.abs(now - timestamp) <= maxClockSkewMs,
    "Response timestamp outside allowed window"
  );
  assert(body !== null && typeof body === "object" && !Array.isArray(body),
    "Invalid response body");
  assert(/^[0-9a-f]{128}$/.test(signature), "Invalid response signature");

  const publicKey = crypto.createPublicKey({
    key: Buffer.concat([
      PUBLIC_KEY_PREFIX,
      Buffer.from(publicKeyHex, "hex")
    ]),
    format: "der",
    type: "spki"
  });

  const valid = crypto.verify(
    null,
    responsePayload({
      publicKeyHex,
      method,
      path,
      statusCode,
      timestamp,
      nonce,
      body
    }),
    publicKey,
    Buffer.from(signature, "hex")
  );

  assert(valid, "Invalid peer response signature");

  return { statusCode, body };
}
