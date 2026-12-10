import {
  GenesisInboundTlsDeadline
} from "./genesis-v4-inbound-tls-deadline.mjs";

import assert from "node:assert/strict";
import crypto from "node:crypto";
import tls from "node:tls";
import canonicalize from "canonicalize";

import {
  MAX_SUPPLY,
  BLOCK_SUBSIDY,
  INITIAL_BLOCK_SUBSIDY,
  MONETARY_ACTIVATION_HEIGHT,
  HALVING_INTERVAL
} from "./genesis-v4-state.mjs";

import {
  STATE_ROOT_ACTIVATION_HEIGHT,
  STATE_ROOT_DOMAIN
} from "./genesis-v4-state-root.mjs";

import { CONSENSUS_ACTIVATION_HEIGHT } from "./genesis-v4-upgrade-activation.mjs";
import { GENESIS_DIFFICULTY, TARGET_INTERVAL_MS, MIN_DIFFICULTY, MAX_DIFFICULTY } from "./genesis-v4-difficulty.mjs";
import { MAX_BLOCK_TRANSACTIONS, MAX_BLOCK_BYTES } from "./genesis-v4-consensus.mjs";

const CHAIN_ID = "GENESIS-V4-TESTNET-1";
const PROTOCOL_VERSION = 4;

export const MONETARY_RULES = Object.freeze({
  chainId: CHAIN_ID,
  revision: "V4-MONETARY-1",
  maxSupplyUnits: MAX_SUPPLY.toString(),
  legacySubsidyUnits: BLOCK_SUBSIDY.toString(),
  initialSubsidyUnits: INITIAL_BLOCK_SUBSIDY.toString(),
  activationHeight: MONETARY_ACTIVATION_HEIGHT,
  halvingInterval: HALVING_INTERVAL,
  decimals: 8,
  genesisAllocationUnits: "0",
  subsidyRounding: "integer-floor",
  capPolicy: "clip-to-remaining",
  feePolicy: "miner"
});

export const MONETARY_FINGERPRINT = crypto
  .createHash("sha256")
  .update("GENESIS-V4-MONETARY-RULES")
  .update(Buffer.from([0]))
  .update(canonicalize(MONETARY_RULES), "utf8")
  .digest("hex");
export const CONSENSUS_RULES = Object.freeze({
  chainId: CHAIN_ID,
  revision: "V4-CONSENSUS-HARDENING-1",
  consensusActivationHeight: CONSENSUS_ACTIVATION_HEIGHT,
  difficultyGenesis: GENESIS_DIFFICULTY,
  difficultyMinimum: MIN_DIFFICULTY,
  difficultyMaximum: MAX_DIFFICULTY,
  difficultyTargetIntervalMs: TARGET_INTERVAL_MS,
  difficultyWindowBlocks: 10,
  difficultyRetargetHeightRemainder: 1,
  difficultyLegacyLowerWindowMs: 75000,
  difficultyLegacyUpperWindowMs: 1200000,
  difficultyLowerWindowMs: 10 * TARGET_INTERVAL_MS / 2,
  difficultyUpperWindowMs: 10 * TARGET_INTERVAL_MS * 2,
  difficultyAdjustmentBits: 1,
  difficultyBoundaryPolicy: "strict-outside-inclusive-hold",
  maxBlockTransactions: MAX_BLOCK_TRANSACTIONS,
  maxCanonicalBlockBytes: MAX_BLOCK_BYTES,
  canonicalBlockEncoding: "RFC8785-JCS-UTF8",
  requiredBlockFields: Object.freeze(["blockHash", "header", "transactions"]),
  monetaryFingerprint: MONETARY_FINGERPRINT,
  stateRootActivationHeight: STATE_ROOT_ACTIVATION_HEIGHT,
  stateRootHeaderField: "stateRoot",
  stateRootDomain: STATE_ROOT_DOMAIN,
  stateRootHash: "SHA-256",
  stateRootSerialization: "RFC8785-JCS",
  stateRootDomainSeparator: "00",
  stateRootEncoding: "lowercase-hex",
  stateRootTiming: "post-transactions-and-miner-reward",
  stateRootRequiredAfterActivation: true,
  stateRootForbiddenBeforeActivation: true,
  stateRootScope: "complete-ledger-state"
});

export const CONSENSUS_FINGERPRINT = crypto
  .createHash("sha256")
  .update("GENESIS-V4-CONSENSUS-RULES", "ascii")
  .update(Buffer.from([0]))
  .update(canonicalize(CONSENSUS_RULES), "utf8")
  .digest("hex");

const ALPN = "genesis-v4";
const EXPORTER_LABEL = "GENESIS-V4-P2P-CHANNEL-BINDING";
const EXPORTER_LENGTH = 32;
const HANDSHAKE_DOMAIN = Buffer.from("GENESIS-V4-P2P-HANDSHAKE\0", "ascii");
const ACK_DOMAIN = Buffer.from(
  "GENESIS-V4-P2P-ACK\0", "ascii"
);
const PEER_ID_DOMAIN = Buffer.from("GENESIS-V4-PEER-ID\0", "ascii");
const PUBLIC_KEY_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const MAX_FRAME_BYTES = 16 * 1024;
const DEFAULT_HANDSHAKE_TIMEOUT_MS = 5000;

function publicKeyObject(publicKeyHex) {
  assert.match(publicKeyHex, /^[A-F0-9]{64}$/);
  return crypto.createPublicKey({
    key: Buffer.concat([PUBLIC_KEY_PREFIX, Buffer.from(publicKeyHex, "hex")]),
    format: "der",
    type: "spki"
  });
}

export function genesisPeerId(publicKeyHex) {
  assert.match(publicKeyHex, /^[A-F0-9]{64}$/);
  return crypto.createHash("sha256")
    .update(PEER_ID_DOMAIN)
    .update(Buffer.from(publicKeyHex, "hex"))
    .digest("hex");
}

export function createTlsBoundHandshakeTranscript({
  chainId = CHAIN_ID,
  version = PROTOCOL_VERSION,
  monetaryFingerprint = MONETARY_FINGERPRINT,
  consensusFingerprint = CONSENSUS_FINGERPRINT,
  initiatorPublicKeyHex,
  responderPublicKeyHex,
  initiatorChallenge,
  responderChallenge,
  channelBindingHex
}) {
  assert.equal(chainId, CHAIN_ID, "Wrong GENESIS chain ID");
  assert.equal(
    monetaryFingerprint,
    MONETARY_FINGERPRINT,
    "Incompatible monetary consensus rules"
  );
  assert.equal(
    consensusFingerprint,
    CONSENSUS_FINGERPRINT,
    "Incompatible GENESIS consensus rules"
  );

  assert.equal(version, PROTOCOL_VERSION, "Unsupported GENESIS peer protocol version");
  assert.match(initiatorPublicKeyHex, /^[A-F0-9]{64}$/);
  assert.match(responderPublicKeyHex, /^[A-F0-9]{64}$/);
  assert.notEqual(initiatorPublicKeyHex, responderPublicKeyHex, "Peer reflection is forbidden");
  assert.match(initiatorChallenge, /^[0-9a-f]{64}$/);
  assert.match(responderChallenge, /^[0-9a-f]{64}$/);
  assert.notEqual(initiatorChallenge, responderChallenge, "Handshake challenges must differ");
  assert.match(channelBindingHex, /^[0-9a-f]{64}$/);

  return Object.freeze({
    version,
    chainId,
    monetaryFingerprint,
    consensusFingerprint,
    initiatorPeerId: genesisPeerId(initiatorPublicKeyHex),
    responderPeerId: genesisPeerId(responderPublicKeyHex),
    initiatorPublicKeyHex,
    responderPublicKeyHex,
    initiatorChallenge,
    responderChallenge,
    channelBindingHex
  });
}

export function signTlsBoundHandshake(identity, transcript) {
  assertIdentity(identity);

  assert(
    identity.publicKeyHex === transcript.initiatorPublicKeyHex ||
    identity.publicKeyHex === transcript.responderPublicKeyHex,
    "Identity does not match a transcript role"
  );

  const bytes = Buffer.concat([
    HANDSHAKE_DOMAIN,
    Buffer.from(canonicalize(transcript), "utf8")
  ]);

  return crypto.sign(
    null, bytes, identity.privateKey
  ).toString("hex");
}

export function verifyTlsBoundHandshakeSignature(publicKeyHex, transcript, signatureHex) {
  assert.match(signatureHex, /^[0-9a-f]{128}$/);
  const bytes = Buffer.concat([HANDSHAKE_DOMAIN, Buffer.from(canonicalize(transcript), "utf8")]);
  return crypto.verify(null, bytes, publicKeyObject(publicKeyHex), Buffer.from(signatureHex, "hex"));
}

export function signTlsBoundAcknowledgement(
  identity, transcript
) {
  assertIdentity(identity);

  assert.equal(
    identity.publicKeyHex,
    transcript.responderPublicKeyHex,
    "Only the responder may sign an acknowledgement"
  );

  const bytes = Buffer.concat([
    ACK_DOMAIN,
    Buffer.from(canonicalize(transcript), "utf8")
  ]);

  return crypto.sign(
    null, bytes, identity.privateKey
  ).toString("hex");
}

export function verifyTlsBoundAcknowledgement(
  publicKeyHex, transcript, signatureHex
) {
  assert.equal(
    publicKeyHex,
    transcript.responderPublicKeyHex,
    "Acknowledgement signer must be the responder"
  );

  assert.match(signatureHex, /^[0-9a-f]{128}$/);

  const bytes = Buffer.concat([
    ACK_DOMAIN,
    Buffer.from(canonicalize(transcript), "utf8")
  ]);

  return crypto.verify(
    null,
    bytes,
    publicKeyObject(publicKeyHex),
    Buffer.from(signatureHex, "hex")
  );
}

function exporter(socket) {
  assert.equal(socket.getProtocol(), "TLSv1.3", "GENESIS V4 requires TLS 1.3");
  assert.equal(socket.alpnProtocol, ALPN, "GENESIS V4 ALPN negotiation failed");
  assert.equal(typeof socket.exportKeyingMaterial, "function", "TLS exporter unavailable");
  const value = socket.exportKeyingMaterial(EXPORTER_LENGTH, EXPORTER_LABEL, Buffer.alloc(0));
  assert(Buffer.isBuffer(value) && value.length === EXPORTER_LENGTH, "Invalid TLS exporter output");
  return value.toString("hex");
}

function writeFrame(socket, value) {
  const body = Buffer.from(canonicalize(value), "utf8");
  assert(body.length > 0 && body.length <= MAX_FRAME_BYTES, "Handshake frame size invalid");
  const header = Buffer.alloc(4);
  header.writeUInt32BE(body.length);
  return new Promise((resolve, reject) => {
    socket.write(Buffer.concat([header, body]), error => error ? reject(error) : resolve());
  });
}

function readFrame(socket, timeoutMs) {
  return new Promise((resolve, reject) => {
    let buffer = Buffer.alloc(0);
    let expected = null;
    const timer = setTimeout(() => finish(new Error("GENESIS peer handshake timed out")), timeoutMs);
    timer.unref?.();
    const cleanup = () => {
      clearTimeout(timer);
      socket.off("data", onData);
      socket.off("error", onError);
      socket.off("close", onClose);
    };
    const finish = (error, value) => {
      cleanup();
      if (error) reject(error); else resolve(value);
    };
    const onError = error => finish(error);
    const onClose = () => finish(new Error("Peer closed during handshake"));
    const onData = chunk => {
      buffer = Buffer.concat([buffer, chunk]);
      if (expected === null && buffer.length >= 4) {
        expected = buffer.readUInt32BE(0);
        buffer = buffer.subarray(4);
        if (expected < 2 || expected > MAX_FRAME_BYTES) return finish(new Error("Invalid handshake frame length"));
      }
      if (expected !== null && buffer.length >= expected) {
        if (buffer.length !== expected) return finish(new Error("Unexpected pipelined handshake data"));
        try {
          const decoded = new TextDecoder(
            "utf-8",
            { fatal: true, ignoreBOM: true }
          ).decode(buffer);

          const parsed = JSON.parse(decoded);

          const canonical = canonicalize(parsed);

          if (
            typeof canonical !== "string" ||
            canonical !== decoded
          ) {
            throw new Error(
              "Non-canonical handshake JSON"
            );
          }
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid handshake object");
          finish(null, parsed);
        } catch (error) { finish(new Error(`Malformed handshake frame: ${error.message}`)); }
      }
    };
    socket.on("data", onData);
    socket.once("error", onError);
    socket.once("close", onClose);
  });
}

function assertIdentity(identity) {
  assert(
    identity?.privateKey?.type === "private" &&
    identity.privateKey.asymmetricKeyType === "ed25519",
    "Ed25519 peer private key required"
  );

  assert.match(
    identity.publicKeyHex,
    /^[A-F0-9]{64}$/
  );

  const derived = crypto.createPublicKey(
    identity.privateKey
  ).export({
    format: "der",
    type: "spki"
  });

  assert.equal(
    derived.length,
    PUBLIC_KEY_PREFIX.length + 32,
    "Invalid Ed25519 public key length"
  );

  assert(
    derived.subarray(
      0,
      PUBLIC_KEY_PREFIX.length
    ).equals(PUBLIC_KEY_PREFIX),
    "Invalid Ed25519 public key encoding"
  );

  const derivedPublicKeyHex = derived
    .subarray(PUBLIC_KEY_PREFIX.length)
    .toString("hex")
    .toUpperCase();

  assert.equal(
    derivedPublicKeyHex,
    identity.publicKeyHex,
    "Peer public key does not match private key"
  );
}

function assertTrusted(trustedPeers, publicKeyHex) {
  assert(trustedPeers instanceof Set, "Trusted peer set required");
  assert(trustedPeers.has(publicKeyHex), "Untrusted GENESIS peer identity");
}

function challenge() { return crypto.randomBytes(32).toString("hex"); }

function verifyHello(
  hello,
  trustedPeers,
  admissionMode = "trusted"
) {
  assert.deepEqual(Object.keys(hello).sort(), ["chainId", "challenge", "peerId", "publicKeyHex", "type", "version", "monetaryFingerprint", "consensusFingerprint"].sort());
  assert.equal(hello.type, "GENESIS_HELLO");
  assert.equal(hello.version, PROTOCOL_VERSION);
  assert.equal(hello.chainId, CHAIN_ID);
  assert.equal(
    hello.monetaryFingerprint,
    MONETARY_FINGERPRINT,
    "Incompatible monetary consensus rules"
  );
  assert.equal(
    hello.consensusFingerprint,
    CONSENSUS_FINGERPRINT,
    "Incompatible GENESIS consensus rules"
  );

  assert.match(hello.challenge, /^[0-9a-f]{64}$/);
  assert.match(hello.publicKeyHex, /^[A-F0-9]{64}$/);
  assert.equal(hello.peerId, genesisPeerId(hello.publicKeyHex));
  assert(
    admissionMode === "trusted" ||
    admissionMode === "permissionless",
    "Invalid peer admission mode"
  );

  if (admissionMode === "trusted") {
    assertTrusted(trustedPeers, hello.publicKeyHex);
  }
}

function getTranscriptFromMessage(message, expectedBinding) {
  assert.deepEqual(Object.keys(message).sort(), ["channelBindingHex", "initiatorChallenge", "initiatorPeerId", "initiatorPublicKeyHex", "responderChallenge", "responderPeerId", "responderPublicKeyHex", "signature", "type", "version", "chainId", "monetaryFingerprint", "consensusFingerprint"].sort());
  assert.equal(message.type, "GENESIS_CHALLENGE");
  const transcript = createTlsBoundHandshakeTranscript({
    chainId: message.chainId,
    monetaryFingerprint: message.monetaryFingerprint,
    consensusFingerprint: message.consensusFingerprint,
    version: message.version,
    initiatorPublicKeyHex: message.initiatorPublicKeyHex,
    responderPublicKeyHex: message.responderPublicKeyHex,
    initiatorChallenge: message.initiatorChallenge,
    responderChallenge: message.responderChallenge,
    channelBindingHex: message.channelBindingHex
  });
  assert.equal(message.initiatorPeerId, transcript.initiatorPeerId);
  assert.equal(message.responderPeerId, transcript.responderPeerId);
  assert.equal(transcript.channelBindingHex, expectedBinding, "TLS channel-binding mismatch");
  return transcript;
}

async function performInitiatorHandshake(socket, { identity, trustedPeers, timeoutMs }) {
  const binding = exporter(socket);
  const ownChallenge = challenge();
  await writeFrame(socket, {
    type: "GENESIS_HELLO", version: PROTOCOL_VERSION, chainId: CHAIN_ID,
    monetaryFingerprint: MONETARY_FINGERPRINT,
    consensusFingerprint: CONSENSUS_FINGERPRINT,
    publicKeyHex: identity.publicKeyHex, peerId: genesisPeerId(identity.publicKeyHex),
    challenge: ownChallenge
  });
  const challengeMessage = await readFrame(socket, timeoutMs);
  assert.equal(challengeMessage.type, "GENESIS_CHALLENGE");
  assert.equal(challengeMessage.initiatorChallenge, ownChallenge, "Initiator challenge mismatch");
  assertTrusted(trustedPeers, challengeMessage.responderPublicKeyHex);
  const transcript = getTranscriptFromMessage(challengeMessage, binding);

  assert.equal(
    transcript.initiatorPublicKeyHex,
    identity.publicKeyHex,
    "Initiator public key mismatch"
  );
  const responderSignature = challengeMessage.signature;
  assert(verifyTlsBoundHandshakeSignature(transcript.responderPublicKeyHex, transcript, responderSignature), "Responder handshake signature invalid");
  const signature = signTlsBoundHandshake(identity, transcript);
  await writeFrame(socket, { type: "GENESIS_FINISH", signature });
  const ack = await readFrame(socket, timeoutMs);
  assert.deepEqual(Object.keys(ack).sort(), ["signature", "type"].sort());
  assert.equal(ack.type, "GENESIS_ACK");
  assert(verifyTlsBoundAcknowledgement(transcript.responderPublicKeyHex, transcript, ack.signature), "Responder acknowledgement signature invalid");
  return Object.freeze({ peerPublicKeyHex: transcript.responderPublicKeyHex, peerId: transcript.responderPeerId, transcript });
}

async function performResponderHandshake(socket, {
  identity,
  trustedPeers,
  timeoutMs,
  admissionMode = "trusted"
}) {
  const binding = exporter(socket);
  const hello = await readFrame(socket, timeoutMs);
  verifyHello(hello, trustedPeers, admissionMode);
  assert.notEqual(hello.publicKeyHex, identity.publicKeyHex, "Self-connection is forbidden");
  const responderChallenge = challenge();
  const transcript = createTlsBoundHandshakeTranscript({
    monetaryFingerprint: hello.monetaryFingerprint,
    consensusFingerprint: hello.consensusFingerprint,
    initiatorPublicKeyHex: hello.publicKeyHex,
    responderPublicKeyHex: identity.publicKeyHex,
    initiatorChallenge: hello.challenge,
    responderChallenge,
    channelBindingHex: binding
  });
  const signature = signTlsBoundHandshake(identity, transcript);
  await writeFrame(socket, {
    type: "GENESIS_CHALLENGE", version: PROTOCOL_VERSION, chainId: CHAIN_ID,
    monetaryFingerprint: MONETARY_FINGERPRINT,
    consensusFingerprint: CONSENSUS_FINGERPRINT,
    initiatorPeerId: transcript.initiatorPeerId,
    responderPeerId: transcript.responderPeerId,
    initiatorPublicKeyHex: transcript.initiatorPublicKeyHex,
    responderPublicKeyHex: transcript.responderPublicKeyHex,
    initiatorChallenge: transcript.initiatorChallenge,
    responderChallenge: transcript.responderChallenge,
    channelBindingHex: binding,
    signature
  });
  const finish = await readFrame(socket, timeoutMs);
  assert.deepEqual(Object.keys(finish).sort(), ["signature", "type"].sort());
  assert.equal(finish.type, "GENESIS_FINISH");
  assert(verifyTlsBoundHandshakeSignature(transcript.initiatorPublicKeyHex, transcript, finish.signature), "Initiator handshake signature invalid");
  const acknowledgementSignature =
    signTlsBoundAcknowledgement(identity, transcript);

  await writeFrame(socket, {
    type: "GENESIS_ACK",
    signature: acknowledgementSignature
  });
  return Object.freeze({ peerPublicKeyHex: transcript.initiatorPublicKeyHex, peerId: transcript.initiatorPeerId, transcript });
}

export function createSecurePeerServer({
  host = "127.0.0.1",
  port = 0,
  key,
  cert,
  ca,
  identity,
  trustedPeers,
  handshakeTimeoutMs = DEFAULT_HANDSHAKE_TIMEOUT_MS,
  maxConnections = 128,
  admissionMode = "trusted",
  maxConnectionsPerIp = maxConnections,
  allowConnection = null,
  onSecurePeer
}) {
  assertIdentity(identity);
  assert(trustedPeers instanceof Set);
  assert(key && cert, "TLS server key and certificate are required");

  assert(
    admissionMode === "trusted" ||
    admissionMode === "permissionless",
    "Invalid peer admission mode"
  );
  assert(Number.isSafeInteger(handshakeTimeoutMs) && handshakeTimeoutMs >= 500);
  assert(Number.isSafeInteger(maxConnections) && maxConnections > 0);
  const peers = new Set();
  const rawSockets = new Set();

  const tlsDeadlines =
    new GenesisInboundTlsDeadline(
      Math.min(handshakeTimeoutMs,3000)
    );
  const rawPeerCounts = new Map();

  assert(
    allowConnection===null ||
    typeof allowConnection==="function"
  )

  assert(
    Number.isSafeInteger(maxConnectionsPerIp) &&
    maxConnectionsPerIp >= 1 &&
    maxConnectionsPerIp <= maxConnections,
    "Invalid per-IP connection limit"
  );
  let closing = false;
  let closePromise = null;
  const server = tls.createServer({
    key, cert, ...(ca ? { ca } : {}),
    minVersion: "TLSv1.3", maxVersion: "TLSv1.3",
    ALPNProtocols: [ALPN],
    handshakeTimeout: handshakeTimeoutMs,
    requestCert: false,
    rejectUnauthorized: false
  }, socket => {
    if (closing || peers.size >= maxConnections) {
      socket.destroy();
      return;
    }
    peers.add(socket);
    if(!tlsDeadlines.complete(socket)){

      socket.destroy();

      return;
    }

    const handshakeDeadline=setTimeout(
      ()=>socket.destroy(),
      handshakeTimeoutMs
    );

    handshakeDeadline.unref?.();

    socket.once("close",()=>{
      clearTimeout(handshakeDeadline);
    });
    performResponderHandshake(socket, {
      identity,
      trustedPeers,
      timeoutMs: handshakeTimeoutMs,
      admissionMode
    })
      .then(peer => {
        if (closing || socket.destroyed) {
          socket.destroy();
          return;
        }

        clearTimeout(handshakeDeadline);

        socket.setTimeout(0);
        socket.peerIdentity = peer;
        if (typeof onSecurePeer === "function") onSecurePeer(socket, peer);
      })
      .catch(() => socket.destroy())
      .finally(() => { if (socket.destroyed) peers.delete(socket); });
    socket.once("close", () => peers.delete(socket));
  });
  server.on("connection", socket => {
    if (closing || rawSockets.size >= maxConnections) {
      socket.destroy();
      return;
    }

    const address=socket.remoteAddress
      ?.replace(/^::ffff:/,"");

    if(!address) {

      socket.destroy();

      return;
    }

    const count=rawPeerCounts.get(address)??0;

    if(count>=maxConnectionsPerIp) {

      socket.destroy();

      return;
    }

    if(allowConnection){

      try{

        if(!allowConnection(address)){

          socket.destroy()

          return
        }

      }catch{

        socket.destroy()

        return
      }
    }

    rawPeerCounts.set(address,count+1);

    rawSockets.add(socket);

    tlsDeadlines.begin(socket);

    socket.once("close", () => {
      rawSockets.delete(socket);

      const remaining=
        (rawPeerCounts.get(address)??1)-1;

      if(remaining<=0) {

        rawPeerCounts.delete(address);

      } else {

        rawPeerCounts.set(address,remaining);
      }
    });
  });

  server.on("tlsClientError", () => {});
  return {
    server,
    listen: () => new Promise((resolve, reject) => {
      if (closing) {
        reject(new Error("Secure peer server is closing"));
        return;
      }
      const onError = error => { server.off("listening", onListening); reject(error); };
      const onListening = () => { server.off("error", onError); resolve(server.address()); };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(port, host);
    }),
    close: () => {
      if (closePromise) return closePromise;

      closing = true;

      const sockets = new Set([
        ...peers,
        ...rawSockets
      ]);

      const socketClosures = [...sockets].map(socket =>
        new Promise(resolve => {
          socket.once("close", resolve);
        })
      );

      const listenerClosure = new Promise((resolve, reject) => {
        server.close(error => {
          if (error && error.code !== "ERR_SERVER_NOT_RUNNING") {
            reject(error);
            return;
          }

          resolve();
        });
      });

      closePromise = Promise.all([
        listenerClosure,
        ...socketClosures
      ]).then(() => {
        assert.equal(peers.size, 0,
          "TLS peer registry not drained");

        assert.equal(rawSockets.size, 0,
          "Raw socket registry not drained");
      });

      for (const socket of sockets) {
        socket.destroy();
      }

      return closePromise;
    },
    getConnectionCount: () => peers.size,
    getInboundTlsDeadlineStatus:
      () => tlsDeadlines.snapshot(),

    getRawConnectionCount: () => rawSockets.size,
    getAddressCount: () => rawPeerCounts.size
  };
}

import {
  isIPv4 as isPinnedIPv4
} from "node:net";

import {
  X509Certificate as PinnedCertificate
} from "node:crypto";

export async function connectSecurePeer({
  host,
  port,
  servername = host,
  ca,
  identity,
  trustedPeers,
  handshakeTimeoutMs = DEFAULT_HANDSHAKE_TIMEOUT_MS,
  expectedRemoteAddress = null,
  expectedCertificatePem = null
}) {
  assertIdentity(identity);
  assert(trustedPeers instanceof Set);
  assert(typeof host === "string" && host.length > 0);
  assert(Number.isInteger(port) && port > 0 && port <= 65535);
  assert(ca, "A trusted CA certificate is required; insecure TLS verification is forbidden");
  const pinned =
    expectedRemoteAddress !== null ||
    expectedCertificatePem !== null;

  let expectedCertificate = null;

  if (pinned) {

    assert(
      isPinnedIPv4(expectedRemoteAddress),
      "Invalid pinned remote IPv4 address"
    );

    assert.equal(
      host, expectedRemoteAddress,
      "Connection host differs from pinned IP"
    );

    assert.equal(
      servername, expectedRemoteAddress,
      "TLS name differs from pinned IP"
    );

    assert.equal(
      typeof expectedCertificatePem,
      "string"
    );

    assert(
      Buffer.byteLength(
        expectedCertificatePem, "utf8"
      ) <= 16384
    );

    expectedCertificate =
      new PinnedCertificate(
        expectedCertificatePem
      );

    assert.equal(
      expectedCertificate.toString().trim(),
      expectedCertificatePem.trim()
    );

    assert.equal(
      expectedCertificate.checkIP(host),
      host,
      "Pinned certificate IP mismatch"
    );
  }

  const socket = tls.connect({
    host, port,
    servername: pinned ? undefined : servername,
    ca,
    minVersion: "TLSv1.3", maxVersion: "TLSv1.3",
    ALPNProtocols: [ALPN],
    rejectUnauthorized: true,
    checkServerIdentity: pinned
      ? (_hostname, certificate) =>
          tls.checkServerIdentity(
            expectedRemoteAddress,
            certificate
          )
      : tls.checkServerIdentity
  });
  try {
    await new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        socket.off("secureConnect", onSecure);
        socket.off("error", onError);
        socket.off("close", onClose);
      };

      const onSecure = () => {
        cleanup();
        resolve();
      };

      const onError = error => {
        cleanup();
        reject(error);
      };

      const onClose = () => {
        onError(
          new Error(
            "TLS connection closed before authentication"
          )
        );
      };

      const timer = setTimeout(
        () => onError(
          new Error("TLS connection timeout")
        ),
        handshakeTimeoutMs
      );

      socket.once("secureConnect", onSecure);
      socket.once("error", onError);
      socket.once("close", onClose);
    });
    assert.equal(
      socket.authorized,true,
      "TLS connection unauthorized"
    );

    assert.equal(
      socket.getProtocol(),"TLSv1.3"
    );

    if (pinned) {

      assert.equal(
        socket.remoteAddress,
        expectedRemoteAddress,
        "Connected IP differs from pinned endpoint"
      );

      const presented =
        socket.getPeerCertificate();

      assert(
        Buffer.isBuffer(presented.raw),
        "Missing TLS peer certificate"
      );

      assert(
        presented.raw.equals(
          expectedCertificate.raw
        ),
        "TLS certificate pin mismatch"
      );
    }

    // GENESIS identity authentication starts
    // only after endpoint verification.

    const peer = await performInitiatorHandshake(socket, { identity, trustedPeers, timeoutMs: handshakeTimeoutMs });
    socket.setTimeout(0);
    socket.peerIdentity = peer;
    return { socket, peer };
  } catch (error) {
    socket.destroy();
    throw error;
  }
}
