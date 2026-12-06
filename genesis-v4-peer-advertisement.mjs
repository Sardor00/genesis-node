import assert from "node:assert/strict";
import crypto from "node:crypto";
import canonicalize from "canonicalize";

import {
  validatePeerDescriptor
} from "./genesis-v4-discovered-peer.mjs";

const DOMAIN=Buffer.from(
  "GENESIS-V4-PEER-ADVERTISEMENT\0",
  "ascii"
);

const KEY_PREFIX=Buffer.from(
  "302a300506032b6570032100","hex"
);

export const MAX_ADVERTISEMENT_TTL_MS=3600000;
export const MAX_CLOCK_SKEW_MS=30000;

function signingBytes(payload) {

  return Buffer.concat([
    DOMAIN,
    Buffer.from(
      canonicalize(payload),"utf8"
    )
  ]);
}

function validatePayload(
  payload,now,
  {networkMode="lab",blockedAddresses=[]}={}
) {

  assert.ok(
    payload &&
    typeof payload==="object" &&
    !Array.isArray(payload)
  );

  assert.deepEqual(
    Object.keys(payload).sort(),
    [
      "descriptor",
      "expiresAt",
      "issuedAt",
      "sequence",
      "type"
    ].sort()
  );

  assert.equal(
    payload.type,
    "GENESIS_PEER_ADVERTISEMENT"
  );

  assert.ok(Number.isSafeInteger(now));

  assert.ok(
    Number.isSafeInteger(payload.sequence) &&
    payload.sequence>=1,
    "Invalid advertisement sequence"
  );

  assert.ok(
    Number.isSafeInteger(payload.issuedAt) &&
    payload.issuedAt>=0
  );

  assert.ok(
    Number.isSafeInteger(payload.expiresAt)
  );

  assert.ok(
    payload.expiresAt>payload.issuedAt,
    "Invalid advertisement lifetime"
  );

  assert.ok(
    payload.expiresAt-payload.issuedAt
      <=MAX_ADVERTISEMENT_TTL_MS,
    "Advertisement lifetime exceeds limit"
  );

  assert.ok(
    payload.issuedAt<=now+MAX_CLOCK_SKEW_MS,
    "Advertisement issued in the future"
  );

  assert.ok(
    payload.expiresAt>now,
    "Advertisement expired"
  );

  const descriptor=validatePeerDescriptor(
    payload.descriptor,{
      now,networkMode,blockedAddresses
    }
  );

  const certificate=new crypto.X509Certificate(
    descriptor.certificatePem
  );

  assert.ok(
    payload.issuedAt>=Date.parse(
      certificate.validFrom
    ),
    "Advertisement predates certificate"
  );

  assert.ok(
    payload.expiresAt<=Date.parse(
      certificate.validTo
    ),
    "Advertisement outlives certificate"
  );

  return descriptor;
}

export function createPeerAdvertisement({
  descriptor,
  identity,
  sequence,
  ttlMs=MAX_ADVERTISEMENT_TTL_MS,
  now=Date.now(),
  networkMode="lab",
  blockedAddresses=[]
}) {

  assert.ok(
    identity?.privateKey?.type==="private" &&
    identity.privateKey.asymmetricKeyType==="ed25519"
  );

  assert.ok(
    Number.isSafeInteger(ttlMs) &&
    ttlMs>0 &&
    ttlMs<=MAX_ADVERTISEMENT_TTL_MS
  );

  const payload={
    type:"GENESIS_PEER_ADVERTISEMENT",
    descriptor:structuredClone(descriptor),
    sequence,
    issuedAt:now,
    expiresAt:now+ttlMs
  };

  validatePayload(payload,now,{
    networkMode,blockedAddresses
  });

  const publicKey=crypto.createPublicKey(
    identity.privateKey
  ).export({
    type:"spki",
    format:"der"
  });

  assert.ok(
    publicKey.subarray(0,KEY_PREFIX.length)
      .equals(KEY_PREFIX)
  );

  assert.equal(
    publicKey.length,
    KEY_PREFIX.length+32
  );

  const derivedKey=publicKey
    .subarray(KEY_PREFIX.length)
    .toString("hex")
    .toUpperCase();

  assert.equal(
    derivedKey,
    payload.descriptor.publicKeyHex,
    "Advertisement signer identity mismatch"
  );

  assert.equal(
    derivedKey,
    identity.publicKeyHex
  );

  const signature=crypto.sign(
    null,
    signingBytes(payload),
    identity.privateKey
  ).toString("hex");

  Object.freeze(payload.descriptor);
  Object.freeze(payload);

  return Object.freeze({
    payload,
    signature
  });
}

export function verifyPeerAdvertisement(
  advertisement,
  {
    now=Date.now(),
    networkMode="lab",
    blockedAddresses=[]
  }={}
) {

  assert.ok(
    advertisement &&
    typeof advertisement==="object" &&
    !Array.isArray(advertisement)
  );

  assert.deepEqual(
    Object.keys(advertisement).sort(),
    ["payload","signature"]
  );

  const {payload,signature}=advertisement;

  assert.match(
    signature,
    /^[a-f0-9]{128}$/,
    "Invalid advertisement signature encoding"
  );

  const descriptor=validatePayload(
    payload,now,{
      networkMode,blockedAddresses
    }
  );

  const publicKey=crypto.createPublicKey({
    key:Buffer.concat([
      KEY_PREFIX,
      Buffer.from(
        descriptor.publicKeyHex,"hex"
      )
    ]),
    type:"spki",
    format:"der"
  });

  assert.ok(
    crypto.verify(
      null,
      signingBytes(payload),
      publicKey,
      Buffer.from(signature,"hex")
    ),
    "Invalid advertisement signature"
  );

  const result=structuredClone(advertisement);

  Object.freeze(result.payload.descriptor);
  Object.freeze(result.payload);

  return Object.freeze(result);
}
