import fs from "node:fs";
import path from "node:path";
import { isIP } from "node:net";
import { createSecureContext } from "node:tls";
import { X509Certificate } from "node:crypto";

const PEER_KEY_RE = /^[A-F0-9]{64}$/;

function requireCondition(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function integerSetting(env, name, fallback, min, max) {
  const raw = env[name] ?? String(fallback);

  requireCondition(
    typeof raw === "string" &&
    /^[0-9]+$/.test(raw),
    `Invalid ${name}: expected decimal integer`
  );

  const value = Number(raw);

  requireCondition(
    Number.isSafeInteger(value) &&
    value >= min &&
    value <= max,
    `Invalid ${name}: expected ${min}..${max}`
  );

  return value;
}

function nonemptyString(value, name) {
  requireCondition(
    typeof value === "string" &&
    value.length > 0 &&
    value === value.trim() &&
    !/[\x00-\x1f\x7f]/.test(value),
    `Invalid ${name}`
  );

  return value;
}

function hostname(value, name) {
  nonemptyString(value, name);

  if (isIP(value)) {
    return value;
  }

  const normalized = value.endsWith(".")
    ? value.slice(0, -1)
    : value;

  requireCondition(
    normalized.length <= 253 &&
    normalized.split(".").every(label =>
      /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/
        .test(label)
    ),
    `Invalid ${name}`
  );

  return value;
}

function readRegularFile(filename, name) {
  nonemptyString(filename, name);

  const resolved = path.resolve(filename);
  const stat = fs.statSync(resolved);

  requireCondition(
    stat.isFile(),
    `${name} must be a regular file`
  );

  requireCondition(
    stat.size > 0 &&
    stat.size <= 1024 * 1024,
    `Invalid ${name} file size`
  );

  return fs.readFileSync(resolved);
}

function parseJSON(raw, name) {
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error(`Invalid JSON in ${name}`);
  }
}

function validateCertificateTime(cert, name) {
  const certificate = new X509Certificate(cert);
  const now = Date.now();

  requireCondition(
    now >= Date.parse(certificate.validFrom) &&
    now <= Date.parse(certificate.validTo),
    `${name} is expired or not yet valid`
  );
}

function parseEndpoint(endpoint, name) {
  requireCondition(
    endpoint !== null &&
    typeof endpoint === "object" &&
    !Array.isArray(endpoint),
    `Invalid ${name}`
  );

  const fields = [
    "host",
    "port",
    "servername",
    "caFile",
    "publicKeyHex"
  ];

  requireCondition(
    Object.keys(endpoint).length === fields.length &&
    fields.every(field =>
      Object.hasOwn(endpoint, field)
    ),
    `Invalid fields in ${name}`
  );

  const host = hostname(
    endpoint.host,
    `${name}.host`
  );

  requireCondition(
    host !== "0.0.0.0" &&
    host !== "::",
    `${name} cannot use a wildcard destination`
  );

  const servername = hostname(
    endpoint.servername,
    `${name}.servername`
  );

  requireCondition(
    Number.isInteger(endpoint.port) &&
    endpoint.port >= 1 &&
    endpoint.port <= 65535,
    `Invalid ${name}.port`
  );

  requireCondition(
    typeof endpoint.publicKeyHex === "string" &&
    PEER_KEY_RE.test(endpoint.publicKeyHex),
    `Invalid ${name}.publicKeyHex`
  );

  const caFile = path.resolve(
    nonemptyString(
      endpoint.caFile,
      `${name}.caFile`
    )
  );

  const ca = readRegularFile(
    caFile,
    `${name}.caFile`
  );

  validateCertificateTime(
    ca,
    `${name} CA certificate`
  );

  createSecureContext({
    ca,
    minVersion: "TLSv1.3",
    maxVersion: "TLSv1.3"
  });

  return {
    host,
    port: endpoint.port,
    servername,
    caFile,
    ca,
    publicKeyHex: endpoint.publicKeyHex
  };
}

export function loadSecureConfig({
  env = process.env,
  root
} = {}) {
  nonemptyString(root, "project root");

  const dataDir = path.resolve(
    nonemptyString(
      env.GENESIS_PEER_DATA_DIR ??
      path.join(root, "genesis-v4-peer-data"),
      "GENESIS_PEER_DATA_DIR"
    )
  );

  const host = hostname(
    env.GENESIS_PEER_HOST ?? "0.0.0.0",
    "GENESIS_PEER_HOST"
  );

  const port = integerSetting(
    env,
    "GENESIS_PEER_PORT",
    4002,
    1,
    65535
  );

  const syncIntervalMs = integerSetting(
    env,
    "GENESIS_SYNC_INTERVAL_MS",
    10000,
    1000,
    3_600_000
  );

  const reconciliationIntervalMs = integerSetting(
    env,
    "GENESIS_RECONCILIATION_INTERVAL_MS",
    30000,
    1000,
    3_600_000
  );

  const reconciliationBatchSize = integerSetting(
    env,
    "GENESIS_RECONCILIATION_BATCH_SIZE",
    32,
    1,
    256
  );

  const rawPeers = parseJSON(
    env.GENESIS_SECURE_PEER_ENDPOINTS ?? "[]",
    "GENESIS_SECURE_PEER_ENDPOINTS"
  );

  requireCondition(
    Array.isArray(rawPeers) &&
    rawPeers.length <= 64,
    "Expected a maximum of 64 secure gossip peers"
  );

  const peers = rawPeers.map(
    (endpoint, index) =>
      parseEndpoint(endpoint, `peer[${index}]`)
  );

  const addresses = new Set();
  const identities = new Set();

  for (const peer of peers) {
    const address = JSON.stringify([
      peer.host.toLowerCase().replace(/\.$/, ""),
      peer.port
    ]);

    requireCondition(
      !addresses.has(address) &&
      !identities.has(peer.publicKeyHex),
      "Duplicate secure peer endpoint or identity"
    );

    addresses.add(address);
    identities.add(peer.publicKeyHex);
  }


  requireCondition(
    !(env.GENESIS_SECURE_SYNC_PEER !== undefined &&
      env.GENESIS_SECURE_SYNC_PEERS !== undefined),
    "Configure legacy or multiple upstream peers, not both"
  );

  const rawSyncPeers =
    env.GENESIS_SECURE_SYNC_PEERS !== undefined
      ? parseJSON(
          env.GENESIS_SECURE_SYNC_PEERS,
          "GENESIS_SECURE_SYNC_PEERS"
        )
      : env.GENESIS_SECURE_SYNC_PEER !== undefined
        ? [parseJSON(
            env.GENESIS_SECURE_SYNC_PEER,
            "GENESIS_SECURE_SYNC_PEER"
          )]
        : [];

  requireCondition(
    Array.isArray(rawSyncPeers) &&
    rawSyncPeers.length <= 64,
    "Expected maximum 64 secure synchronization peers"
  );

  const syncEndpoints = rawSyncPeers.map(
    (endpoint,index) =>
      parseEndpoint(endpoint,`syncPeer[${index}]`)
  );

  const syncAddresses = new Set();
  const syncIdentities = new Set();

  for (const peer of syncEndpoints) {
    const address = JSON.stringify([
      peer.host.toLowerCase().replace(/\.$/, ""),
      peer.port
    ]);

    requireCondition(
      !syncAddresses.has(address) &&
      !syncIdentities.has(peer.publicKeyHex),
      "Duplicate secure synchronization endpoint or identity"
    );

    syncAddresses.add(address);
    syncIdentities.add(peer.publicKeyHex);
  }

  const syncEndpoint =
    syncEndpoints.length === 1
      ? syncEndpoints[0]
      : null;

  const key = readRegularFile(
    env.GENESIS_TLS_KEY_FILE,
    "GENESIS_TLS_KEY_FILE"
  );

  const cert = readRegularFile(
    env.GENESIS_TLS_CERT_FILE,
    "GENESIS_TLS_CERT_FILE"
  );

  validateCertificateTime(
    cert,
    "Local TLS certificate"
  );

  // Validate TLS material and key/certificate pairing.
  createSecureContext({
    key,
    cert,
    minVersion: "TLSv1.3",
    maxVersion: "TLSv1.3"
  });

  return {
    dataDir,
    host,
    port,
    syncIntervalMs,
    reconciliationIntervalMs,
    reconciliationBatchSize,
    key,
    cert,
    peers,
    syncEndpoint,
    syncEndpoints
  };
}

export function validateConfiguredPeerTrust(
  config,
  trustedPeers,
  localPublicKeyHex = null
) {
  requireCondition(
    trustedPeers instanceof Set,
    "Invalid trusted peer registry"
  );


  const endpoints = [
    ...config.peers,
    ...(config.syncEndpoints ??
      (config.syncEndpoint ? [config.syncEndpoint] : []))
  ];

  for (const peer of endpoints) {
    requireCondition(
      trustedPeers.has(peer.publicKeyHex),
      "Secure peer endpoint identity is not trusted"
    );

    requireCondition(
      peer.publicKeyHex !== localPublicKeyHex,
      "Secure peer endpoint cannot reference local identity"
    );
  }
}
