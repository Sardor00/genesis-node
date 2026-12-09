
import {
  parseBlockAnnouncement
} from "./genesis-v4-block-announcement.mjs"

import assert from "node:assert/strict";
import { createSecurePeerServer } from "./genesis-v4-secure-peer-transport.mjs";
import { createSecurePeerConnection } from "./genesis-v4-secure-peer-rpc.mjs";
import { transactionId } from "./genesis-v4-transaction.mjs";

const CHAIN_ID = "GENESIS-V4-TESTNET-1";
const MAX_REMOTE_HEIGHT = 100_000;
const TX_ID_RE = /^[0-9a-f]{64}$/;

function jsonObject(value) { return value && typeof value === "object" && !Array.isArray(value); }

export function createGenesisSecurePeerService(node, {
  host = "127.0.0.1", port = 0, key, cert, identity, trustedPeers,
  maxConnections = 128, maxFrameBytes = 2 * 1024 * 1024,
  onTransactionAnnouncement = () => ({ reason: "UNAVAILABLE" }),
  onBlockAnnouncement = () => ({ reason: "UNAVAILABLE" })
} = {}) {
  assert(node?.initialized, "Initialize GENESIS node before starting secure peer service");
  assert(typeof onTransactionAnnouncement === "function");
  const connections = new Set();
  const announcements = new Set();

  let closing = false;
  let closePromise = null;
  const secureServer = createSecurePeerServer({
    host, port, key, cert, identity, trustedPeers, maxConnections,
    onSecurePeer(socket, peer) {
      if (closing) {
        socket.destroy();
        return;
      }

      const rpc = createSecurePeerConnection(socket, {
        peerIdentity: peer,
        maxFrameBytes,
        onRequest: async request => {
          if (closing) {
            return {
              status: 503,
              body: { error: "Secure peer service is closing" }
            };
          }

          const { method, path, body } = request;
          if (method === "GET" && path === "/v1/status") return { status: 200, body: node.getStatus() };
          if (method === "GET") {
            const hash = path.match(/^\/v1\/block-hash\/(\d+)$/);
            if (hash) {
              const height = Number(hash[1]);
              if (!Number.isSafeInteger(height) || height < 0 || height > node.getStatus().height) return { status: 404, body: { error: "Block not found" } };
              const block = node.chainHistory[height];
              return { status: 200, body: { height, blockHash: block.blockHash } };
            }
            const blockMatch = path.match(/^\/v1\/blocks\/(\d+)$/);
            if (blockMatch) {
              const height = Number(blockMatch[1]);
              if (!Number.isSafeInteger(height) || height < 0 || height > node.getStatus().height) return { status: 404, body: { error: "Block not found" } };
              return { status: 200, body: node.chainHistory[height] };
            }
            const txMatch = path.match(/^\/v1\/transactions\/([0-9a-f]{64})$/);
            if (txMatch) {
              const transaction = node.getMempoolTransaction?.(txMatch[1]) ?? null;
              return transaction ? { status: 200, body: { txId: txMatch[1], transaction } } : { status: 404, body: { error: "Transaction not found" } };
            }
          }
          if (method === "POST" && path === "/v1/transactions") {
            if (!jsonObject(body)) return { status: 400, body: { accepted: false, error: "Invalid transaction body" } };
            try {
              const result = node.submitTransaction(body);
              return result.accepted
                ? { status: 202, body: { accepted: true, txId: result.id, status: result.status } }
                : { status: 409, body: { accepted: false, reason: result.reason, txId: result.id ?? null } };
            } catch { return { status: 422, body: { accepted: false, error: "Transaction rejected" } }; }
          }
          if (method === "POST" && path === "/v1/messages/TX_ANNOUNCE") {
            if (!jsonObject(body) || Object.keys(body).sort().join(",") !== "chainId,messageType,payload,requestId,version" ||
              body.version !== 4 || body.chainId !== CHAIN_ID || body.messageType !== "TX_ANNOUNCE" || body.requestId !== null ||
              !jsonObject(body.payload) || Object.keys(body.payload).sort().join(",") !== "txId" || (typeof body.payload.txId !== "string" || !TX_ID_RE.test(body.payload.txId))) {
              return { status: 400, body: { accepted: false, error: "Invalid TX_ANNOUNCE message" } };
            }
            const txId = body.payload.txId;

            const reply = (status, accepted, reason, known = false) => ({
              status,
              body: { accepted, known, txId, reason }
            });

            if (closing) {
              return reply(503, false, "CLOSED");
            }

            if (node.getMempoolTransaction?.(txId)) {
              return reply(200, true, "ALREADY_KNOWN", true);
            }

            const task = Promise.resolve().then(() => {
              if (closing) {
                return { reason: "CLOSED" };
              }

              return onTransactionAnnouncement({
                txId,
                fromPeerKey: peer.peerPublicKeyHex
              });
            });

            announcements.add(task);

            try {
              const result = await task;

              if (closing) {
                return reply(503, false, "CLOSED");
              }

              switch (result?.reason) {
                case "ALREADY_KNOWN":
                  return reply(200, true, "ALREADY_KNOWN", true);

                case "QUEUED":
                  if (result.queued === true) {
                    return reply(202, true, "QUEUED");
                  }
                  return reply(503, false, "INVALID_QUEUE_RESULT");

                case "DUPLICATE":
                case "DUPLICATE_ANNOUNCEMENT":
                  return reply(202, true, "DUPLICATE_ANNOUNCEMENT");

                case "QUEUE_FULL":
                  return reply(429, false, "QUEUE_FULL");

                case "UNKNOWN_PEER_ENDPOINT":
                  return reply(403, false, "UNKNOWN_PEER_ENDPOINT");

                case "CLOSED":
                  return reply(503, false, "CLOSED");

                default:
                  return reply(503, false, "UNAVAILABLE");
              }
            } catch {
              return reply(503, false, "ANNOUNCEMENT_FAILED");
            } finally {
              announcements.delete(task);
            }
          }

          if(method==="POST" &&
             path==="/v1/messages/BLOCK_ANNOUNCE"){

            let notice

            try{

              notice=parseBlockAnnouncement(body)

            }catch{

              return {
                status:400,
                body:{
                  accepted:false,
                  reason:"INVALID_ANNOUNCEMENT"
                }
              }
            }

            const result=onBlockAnnouncement({
              ...notice,
              fromPeerKey:peer.peerPublicKeyHex
            })

            const reason=result?.reason

            const statuses={
              QUEUED:202,
              ALREADY_KNOWN:200,
              DUPLICATE:202,
              BUSY:429,
              UNKNOWN_PEER_ENDPOINT:403,
              CLOSED:503,
              UNAVAILABLE:503
            }

            const status=
              statuses[reason]??503

            return {
              status,
              body:{
                accepted:status===200 || status===202,
                ...notice,
                reason:reason??"UNAVAILABLE"
              }
            }
          }

          if (method === "POST" && path === "/v1/messages/GET_TX") {
            if (!jsonObject(body) || Object.keys(body).sort().join(",") !== "chainId,messageType,payload,requestId,version" ||
              body.version !== 4 || body.chainId !== CHAIN_ID || body.messageType !== "GET_TX" ||
              typeof body.requestId !== "string" || !/^[0-9a-f]{64}$/.test(body.requestId) ||
              !jsonObject(body.payload) || Object.keys(body.payload).sort().join(",") !== "txId" || (typeof body.payload.txId !== "string" || !TX_ID_RE.test(body.payload.txId))) {
              return { status: 400, body: { error: "Invalid GET_TX message" } };
            }
            const transaction = node.getMempoolTransaction?.(body.payload.txId) ?? null;
            if (!transaction) return { status: 404, body: { version: 4, chainId: CHAIN_ID, messageType: "ERROR", requestId: body.requestId, payload: { code: "NOT_FOUND", description: "Transaction not found" } } };
            if (transactionId(transaction) !== body.payload.txId) return { status: 500, body: { error: "Stored transaction identifier mismatch" } };
            return { status: 200, body: { version: 4, chainId: CHAIN_ID, messageType: "TX", requestId: body.requestId, payload: { transaction } } };
          }
          return { status: 404, body: { error: "Unknown secure peer endpoint" } };
        }
      });
      connections.add(rpc);
      socket.once("close", () => {
        rpc.close();

        void rpc.drain().then(() => {
          connections.delete(rpc);
        });
      });
    }
  });
  return {
    listen: () => secureServer.listen(),
    address: () => secureServer.server.address(),
    getConnectionCount: () => secureServer.getConnectionCount(),
    close: () => {
      if (closePromise) return closePromise;

      closing = true;

      const activeConnections = [...connections];

      const transportClosure = secureServer.close();

      for (const connection of activeConnections) {
        connection.close();
      }

      closePromise = Promise.allSettled([
        transportClosure,
        ...activeConnections.map(connection => connection.drain()),
        // Announcement failures are handled by their RPC
        // handlers. Shutdown must await settlement without
        // treating those failures as transport failures.
        Promise.allSettled([...announcements])
      ]).then(results => {
        const failures = results.filter(
          result => result.status === "rejected"
        );

        if (failures.length > 0) {
          throw new AggregateError(
            failures.map(result => result.reason),
            "Secure peer service shutdown failed"
          );
        }

        connections.clear();

        assert.equal(announcements.size, 0,
          "Transaction announcements not drained");
      });

      return closePromise;
    }
  };
}

export async function connectGenesisSecurePeer(endpoint, { identity, trustedPeers, requestTimeoutMs = 10_000 } = {}) {
  assert(endpoint && typeof endpoint.host === "string" && Number.isInteger(endpoint.port));
  assert(typeof endpoint.servername === "string" && endpoint.servername.length > 0);
  assert(endpoint.ca, "Trusted TLS CA certificate is required");
  const { connectSecurePeer } = await import("./genesis-v4-secure-peer-transport.mjs");
  const { socket, peer } = await connectSecurePeer({
    host: endpoint.host, port: endpoint.port, servername: endpoint.servername,
    ca: endpoint.ca, identity, trustedPeers
  });
  if (endpoint.publicKeyHex && peer.peerPublicKeyHex !== endpoint.publicKeyHex) {
    socket.destroy();
    throw new Error("Connected TLS peer identity does not match configured endpoint");
  }
  const rpc = createSecurePeerConnection(socket, { peerIdentity: peer, requestTimeoutMs, onRequest: async () => ({ status: 405, body: { error: "Client RPC does not accept inbound requests" } }) });
  return Object.freeze({
    peer,
    closed: () => rpc.closed,
    close: () => rpc.close(),
    request: async ({ method, path, body = null, timeoutMs }) => {
      const result = await rpc.request({ method, path, body, ...(timeoutMs ? { timeoutMs } : {}) });
      if (result.status < 200 || result.status >= 300) {
        const error = new Error(`Secure peer returned status ${result.status}`);
        error.status = result.status;
        error.body = result.body;
        throw error;
      }
      return result.body;
    }
  });
}

export async function syncFromSecurePeer(node, connection, { maxRemoteHeight = MAX_REMOTE_HEIGHT, maxBlocksPerSync = 128, maxSyncDurationMs = 60_000, maxRequestTimeoutMs = 20_000 } = {}) {
  assert(node?.initialized && connection && typeof connection.request === "function");
  assert(Number.isSafeInteger(maxBlocksPerSync) && maxBlocksPerSync >= 1, "Invalid per-sync block budget");

  assert(Number.isSafeInteger(maxSyncDurationMs) && maxSyncDurationMs >= 1, "Invalid sync deadline");
  assert(Number.isSafeInteger(maxRequestTimeoutMs) && maxRequestTimeoutMs >= 1, "Invalid request timeout");

  assert(
    Number.isSafeInteger(maxRemoteHeight) &&
    maxRemoteHeight >= 0 &&
    maxRemoteHeight <= MAX_REMOTE_HEIGHT,
    "Invalid maximum remote chain height"
  );

  const deadline = Date.now() + maxSyncDurationMs;

  assert(
    Number.isSafeInteger(deadline),
    "Invalid synchronization deadline"
  );

  function captureLocalChain() {
    assert(node.initialized, "Synchronization node is closed");

    const height = node.getStatus().height;
    const tip = node.chainHistory.at(-1);

    assert(
      Number.isSafeInteger(height) &&
      height >= 0 &&
      node.chainHistory.length === height + 1 &&
      typeof tip?.blockHash === "string",
      "Invalid local synchronization snapshot"
    );

    return {
      height,
      tipHash: tip.blockHash,
      history: node.chainHistory
    };
  }

  let expectedLocalChain = captureLocalChain();

  function assertLocalChainUnchanged() {
    const current = captureLocalChain();

    assert(
      current.height === expectedLocalChain.height &&
      current.tipHash === expectedLocalChain.tipHash &&
      current.history === expectedLocalChain.history,
      "Local blockchain changed during secure synchronization"
    );
  }

  function refreshLocalChain() {
    expectedLocalChain = captureLocalChain();
  }

  async function request(args) {
    assertLocalChainUnchanged();
    const remaining = deadline - Date.now();
    assert(remaining > 0, "Secure synchronization deadline exceeded");

    const timeoutMs = Math.min(
      args.timeoutMs ?? maxRequestTimeoutMs,
      maxRequestTimeoutMs,
      remaining
    );

    let timer;
    try {
      const response = await Promise.race([
        connection.request({ ...args, timeoutMs }),
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(new Error("Secure synchronization request timed out")),
            timeoutMs
          );
        })
      ]);

      assertLocalChainUnchanged();

      return response;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  const remote = await request({ method: "GET", path: "/v1/status" });
  assert.equal(remote.chainId, CHAIN_ID, "Wrong secure peer chain ID");
  assert(Number.isSafeInteger(remote.height) && remote.height >= 0 && remote.height <= maxRemoteHeight, "Invalid remote chain height");
  const localHeight = expectedLocalChain.height;
  if (!node.generationMode) {
    assert(remote.height >= localHeight, "Secure peer chain is behind local chain");
    const localBlock = await request({ method: "GET", path: `/v1/blocks/${localHeight}` });
    assert.equal(localBlock.blockHash, node.chainHistory[localHeight].blockHash, "Secure peer has conflicting chain history");
    const results = [];
    for (let height = localHeight + 1; height <= Math.min(remote.height, localHeight + maxBlocksPerSync); height++) {
      const block = await request({ method: "GET", path: `/v1/blocks/${height}`, timeoutMs: 20_000 });
      assert.equal(block?.header?.index, height);
      assertLocalChainUnchanged();

      const result = node.appendBlock(block);

      if (result.committed) refreshLocalChain();
      if (!result.committed) return { synchronized: false, deferred: Boolean(result.deferred), height: node.getStatus().height, results };
      results.push({ height, blockHash: result.blockHash });
    }
    const height = node.getStatus().height;
    const partial = height < remote.height;
    return { synchronized: !partial, partial, height, receivedBlockCount: results.length, results };
  }
  assert(Number.isSafeInteger(node.maxReorgDepth) && node.maxReorgDepth >= 0, "Invalid local reorganization depth limit");

  const lowestAllowedAncestor = Math.max(0, localHeight - node.maxReorgDepth);
  let commonAncestor = -1;

  for (let height = Math.min(localHeight, remote.height); height >= lowestAllowedAncestor; height--) {
    const remoteHash = await request({ method: "GET", path: "/v1/block-hash/" + height });
    assert.equal(remoteHash.height, height);
    if (remoteHash.blockHash === node.chainHistory[height].blockHash) {
      commonAncestor = height;
      break;
    }
  }

  assert(commonAncestor >= 0, "No common ancestor within configured reorganization detach limit");
  if (commonAncestor === localHeight && remote.height > localHeight) {
    const results = [];
    for (let height = localHeight + 1; height <= Math.min(remote.height, localHeight + maxBlocksPerSync); height++) {
      const block = await request({ method: "GET", path: `/v1/blocks/${height}`, timeoutMs: 20_000 });
      assert.equal(block?.header?.index, height);
      assertLocalChainUnchanged();

      const appended = node.appendBlock(block);

      if (appended.committed) refreshLocalChain();
      if (!appended.committed) return { synchronized: false, deferred: Boolean(appended.deferred), height: node.getStatus().height, results };
      results.push({ height, blockHash: appended.blockHash });
    }
    const height = node.getStatus().height;
      const partial = height < remote.height;
      return { synchronized: !partial, partial, switched: false, commonAncestorHeight: commonAncestor, height, cumulativeWork: node.getStatus().cumulativeWork, receivedBlockCount: results.length, results };
  }
  assert(remote.height - commonAncestor <= node.maxReorgDepth, "Secure peer fork exceeds configured reorganization attach limit");
  assert(
    remote.height - commonAncestor <= maxBlocksPerSync,
    "Secure peer fork exceeds per-sync block budget"
  );

  const candidateBlocks = node.chainHistory.slice(
    1, commonAncestor + 1
  );
  for (let height = commonAncestor + 1; height <= remote.height; height++) {
    const block = await request({ method: "GET", path: `/v1/blocks/${height}`, timeoutMs: 20_000 });
    assert.equal(block?.header?.index, height);
    candidateBlocks.push(block);
  }
  assertLocalChainUnchanged();

  const selection = node.reorganizeChain(candidateBlocks, { metadata: { securePeerSync: true } });
  if (selection.deferred) {
    return {
      synchronized: false, switched: false, deferred: true,
      reason: selection.reason, eligibleAt: selection.eligibleAt,
      commonAncestorHeight: commonAncestor,
      height: node.getStatus().height,
      cumulativeWork: node.getStatus().cumulativeWork,
      receivedBlockCount: Math.max(0, remote.height - commonAncestor),
      results: []
    };
  }
  return { synchronized: true, switched: Boolean(selection.switched), reason: selection.reason ?? "HIGHER_CUMULATIVE_WORK", commonAncestorHeight: commonAncestor, height: node.getStatus().height, cumulativeWork: node.getStatus().cumulativeWork, receivedBlockCount: Math.max(0, remote.height - commonAncestor), results: selection.switched ? [{ height: node.getStatus().height, blockHash: node.getStatus().lastBlockHash }] : [] };
}
