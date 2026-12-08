import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";

const VALID_KEY = /^[A-F0-9]{64}$/;

function validatePeers(peers) {
  assert(Array.isArray(peers), "Invalid trusted peer registry");
  for (const key of peers) {
    assert(
      typeof key === "string" && VALID_KEY.test(key),
      "Invalid trusted peer public key"
    );
  }
  assert.equal(new Set(peers).size, peers.length, "Duplicate trusted peer");
}

export function loadTrustedPeers(filePath) {
  assert(typeof filePath === "string" && filePath.length > 0);

  const absolutePath = path.resolve(filePath);
  fs.mkdirSync(path.dirname(absolutePath), {
    recursive: true,
    mode: 0o700
  });

  if (!fs.existsSync(absolutePath)) {
    try {
      fs.writeFileSync(
        absolutePath,
        JSON.stringify({ version: 1, peers: [] }, null, 2),
        { flag: "wx", mode: 0o600 }
      );
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
  }

  const stat = fs.lstatSync(absolutePath);
  assert(stat.isFile() && !stat.isSymbolicLink(), "Registry must be a regular file");

  fs.chmodSync(absolutePath, 0o600);

  return readTrustedPeers(absolutePath);
}

export function saveTrustedPeers(filePath, peers) {
  assert(peers instanceof Set, "Trusted peers must be a Set");

  const entries = [...peers].sort();
  validatePeers(entries);

  const absolutePath = path.resolve(filePath);
  fs.mkdirSync(path.dirname(absolutePath), {
    recursive: true,
    mode: 0o700
  });

  const temporaryPath = `${absolutePath}.tmp-${process.pid}`;

  try {
    fs.writeFileSync(
      temporaryPath,
      JSON.stringify({ version: 1, peers: entries }, null, 2),
      { flag: "wx", mode: 0o600 }
    );
    fs.renameSync(temporaryPath, absolutePath);
    fs.chmodSync(absolutePath, 0o600);
  } finally {
    try {
      fs.unlinkSync(temporaryPath);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
}

export function addTrustedPeer(filePath, publicKeyHex) {
  assert(VALID_KEY.test(publicKeyHex), "Invalid peer public key");
  const peers = loadTrustedPeers(filePath);
  peers.add(publicKeyHex);
  saveTrustedPeers(filePath, peers);
  return peers;
}

export function removeTrustedPeer(filePath, publicKeyHex) {
  assert(VALID_KEY.test(publicKeyHex), "Invalid peer public key");
  const peers = loadTrustedPeers(filePath);
  peers.delete(publicKeyHex);
  saveTrustedPeers(filePath, peers);
  return peers;
}


export function readTrustedPeers(filePath) {
  assert(
    typeof filePath === "string" &&
    filePath.length > 0,
    "Registry file path required"
  );

  const absolutePath = path.resolve(filePath);
  let stat;

  try {
    stat = fs.lstatSync(absolutePath);
  } catch (error) {
    if (error.code === "ENOENT") {
      return new Set();
    }
    throw error;
  }

  assert(
    stat.isFile() && !stat.isSymbolicLink(),
    "Registry must be a regular file"
  );

  const data = JSON.parse(
    fs.readFileSync(absolutePath, "utf8")
  );

  assert.equal(
    data.version,
    1,
    "Unsupported registry version"
  );

  validatePeers(data.peers);

  return new Set(data.peers);
}
