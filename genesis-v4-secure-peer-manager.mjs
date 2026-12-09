
import {
  sendBlockAnnouncement
} from "./genesis-v4-block-announcement.mjs"

import assert from "node:assert/strict";
import crypto from "node:crypto";
import { transactionId, verifyTransaction } from "./genesis-v4-transaction.mjs";
import { GenesisBoundedRetryQueue } from "./genesis-v4-retry-queue.mjs";
import { connectGenesisSecurePeer } from "./genesis-v4-secure-peer-service.mjs";

const TX_ID_RE = /^[0-9a-f]{64}$/;
const PEER_KEY_RE = /^[A-F0-9]{64}$/;

export class GenesisSecurePeerManager {
  constructor({ node, identity, trustedPeers, peers = [], retry = {},
    reconciliation = {},
    blockSynchronize = null,
    onError = () => {} } = {}) {
    assert(node && typeof node.submitTransaction === "function");
    assert(identity?.privateKey?.asymmetricKeyType === "ed25519");
    assert(trustedPeers instanceof Set && Array.isArray(peers) && peers.length <= 64);
    this.node = node; this.identity = identity; this.trustedPeers = trustedPeers;
    this.onError = onError; this.closed = false;

    assert(
      blockSynchronize===null ||
      typeof blockSynchronize==="function"
    )

    this.blockSynchronize=blockSynchronize
    this.blockSyncActive=false
    this.closePromise = null; this.connections = new Map();
    this.seen = new Map(); this.inboundSource = new Map();
    this.pendingFetches = new Set();
    this.connecting = new Map();

    const {
      intervalMs = 30_000,
      batchSize = 32
    } = reconciliation;

    assert(
      Number.isSafeInteger(intervalMs) &&
      intervalMs >= 1000 &&
      intervalMs <= 3_600_000,
      "Invalid reconciliation interval"
    );

    assert(
      Number.isSafeInteger(batchSize) &&
      batchSize >= 1 &&
      batchSize <= 256,
      "Invalid reconciliation batch size"
    );

    this.reconciliationIntervalMs = intervalMs;
    this.reconciliationBatchSize = batchSize;
    this.reconciliationCursor = null;
    this.reconciliationPeerIndex = 0;
    this.reconciliationPeerCursors = new Map();
    this.reconciliationTimer = null;
    this.reconciliationPromise = null;
    const urls = new Set(), keys = new Set();
    this.peers = peers.map(peer => {
      assert(peer && typeof peer === "object" && typeof peer.host === "string");
      assert(Number.isInteger(peer.port) && peer.port > 0 && peer.port <= 65535);
      assert(typeof peer.servername === "string" && peer.ca, "Secure peer endpoint requires servername and CA");
      assert(PEER_KEY_RE.test(peer.publicKeyHex) && trustedPeers.has(peer.publicKeyHex), "Secure peer endpoint identity is not trusted");
      const key = `${peer.host}:${peer.port}`;
      assert(!urls.has(key) && !keys.has(peer.publicKeyHex), "Duplicate secure peer endpoint or identity");
      urls.add(key); keys.add(peer.publicKeyHex);
      return { ...peer };
    });
    this.retryQueue = new GenesisBoundedRetryQueue({ ...retry,
      onError: item => { try { onError(item); } catch {} },
      onDrop: item => {
        if (item.metadata?.kind === "fetch") {
          this.pendingFetches.delete(item.metadata.txId);
          this.seen.delete(item.metadata.txId);
        }

        try { onError(item); } catch {}
      }
    });
    this.unsubscribe = node.onTransactionAccepted?.(txId => this.announceTransaction(txId, { excludePeerKey: this.inboundSource.get(txId) ?? null }));
  }

  async #connection(peer) {
    if (this.closed) {
      throw new Error("Secure peer manager is closed");
    }

    const key = peer.publicKeyHex;

    const current = this.connections.get(key);

    if (current && !current.closed()) {
      return current;
    }

    if (current) {
      this.connections.delete(key);
    }

    const pending = this.connecting.get(key);

    if (pending) {
      return pending;
    }

    const attempt = Promise.resolve()
      .then(async () => {
        if (this.closed) {
          throw new Error("Secure peer manager is closed");
        }

        const connection =
          await connectGenesisSecurePeer(peer, {
            identity: this.identity,
            trustedPeers: this.trustedPeers
          });

        if (this.closed) {
          connection.close();

          throw new Error(
            "Secure peer manager is closed"
          );
        }

        if (connection.closed()) {
          connection.close();

          throw new Error(
            "Secure peer connection closed during establishment"
          );
        }

        this.connections.set(key, connection);

        return connection;
      })
      .finally(() => {
        if (this.connecting.get(key) === attempt) {
          this.connecting.delete(key);
        }
      });

    this.connecting.set(key, attempt);

    return attempt;
  }

  #markSeen(txId) {
    const now = Date.now();
    for (const [id, expiry] of this.seen) if (expiry <= now) this.seen.delete(id);
    const existed = this.seen.has(txId); this.seen.delete(txId);
    while (this.seen.size >= 20_000) this.seen.delete(this.seen.keys().next().value);
    this.seen.set(txId, now + 600_000);
    return existed;
  }


  announceBlock(block,{excludePeerKey=null}={}){

    const height=block?.header?.index
    const blockHash=block?.blockHash

    assert(Number.isSafeInteger(height))
    assert(height>0 && height<=100000)
    assert.match(blockHash,/^[0-9a-f]{64}$/)

    if(this.closed){
      return {queuedCount:0,reason:"CLOSED"}
    }

    const isActive=()=>
      this.node.chainHistory[height]?.blockHash
      ===blockHash

    if(!isActive()){
      return {queuedCount:0,reason:"NOT_ACTIVE"}
    }

    let queuedCount=0

    const notice={
      header:{index:height},
      blockHash
    }

    for(const peer of this.peers){

      if(peer.publicKeyHex===excludePeerKey){
        continue
      }

      const key=
        "block:"+peer.publicKeyHex+":"+blockHash

      const queued=this.retryQueue.enqueue(
        key,
        async()=>{

          if(this.closed)return
          if(!isActive())return

          const connection=
            await this.#connection(peer)

          if(this.closed)return
          if(!isActive())return

          try{

            await sendBlockAnnouncement(
              connection,notice
            )

          }catch(error){

            if([400,401,403,404,405,422]
              .includes(error.status)){

              error.retryable=false
            }

            throw error
          }
        },
        {
          kind:"block-announcement",
          height,
          blockHash,
          peerKey:peer.publicKeyHex
        }
      )

      if(queued.queued)queuedCount++
    }

    return {queuedCount}
  }


  handleBlockAnnouncement({
    height,
    blockHash,
    fromPeerKey
  }){

    assert(Number.isSafeInteger(height))
    assert(height>0 && height<=100000)
    assert.match(blockHash,/^[0-9a-f]{64}$/)
    assert.match(fromPeerKey,/^[A-F0-9]{64}$/)

    if(this.closed){
      return {reason:"CLOSED"}
    }

    if(!this.blockSynchronize){
      return {reason:"UNAVAILABLE"}
    }

    const peer=this.peers.find(
      item=>item.publicKeyHex===fromPeerKey
    )

    if(!peer){
      return {reason:"UNKNOWN_PEER_ENDPOINT"}
    }

    if(
      this.node.chainHistory[height]?.blockHash
      ===blockHash
    ){
      return {reason:"ALREADY_KNOWN"}
    }

    const queued=this.retryQueue.enqueue(
      "block-sync:"+fromPeerKey,

      async()=>{

        if(this.closed)return

        if(this.blockSyncActive){
          throw new Error(
            "Block synchronization already active"
          )
        }

        this.blockSyncActive=true

        try{

          const connection=
            await this.#connection(peer)

          if(this.closed)return

          const before=
            this.node.getStatus().lastBlockHash

          await this.blockSynchronize(
            connection,peer
          )

          if(this.closed)return

          const after=
            this.node.getStatus().lastBlockHash

          if(
            before!==after &&
            !this.node.recoveryRequired
          ){

            const tip=this.node.chainHistory.at(-1)

            this.announceBlock(tip,{
              excludePeerKey:fromPeerKey
            })
          }

        }finally{

          this.blockSyncActive=false
        }
      },

      {
        kind:"block-sync",
        peerKey:fromPeerKey,
        height,
        blockHash
      }
    )

    if(queued.queued){
      return {reason:"QUEUED"}
    }

    if(queued.reason==="CLOSED"){
      return {reason:"CLOSED"}
    }

    return {reason:"BUSY"}
  }

  async announceTransaction(txId, {
    excludePeerKey = null,
    onlyPeerKey = null
  } = {}) {
    assert(typeof txId === "string" && TX_ID_RE.test(txId), "Invalid transaction ID");
    if (this.closed) return { queuedCount: 0 };
    this.#markSeen(txId);
    const targets = this.peers.filter(peer =>
      peer.publicKeyHex !== excludePeerKey &&
      (onlyPeerKey === null ||
        peer.publicKeyHex === onlyPeerKey)
    );
    let queuedCount = 0;
    for (const peer of targets) {
      const queued = this.retryQueue.enqueue(`announce:${peer.publicKeyHex}:${txId}`, async () => {
        if (!this.node.getMempoolTransaction?.(txId) &&
            typeof this.node.getMempoolTransactionIds === "function") {
          return;
        }

        const connection = await this.#connection(peer);

        if (!this.node.getMempoolTransaction?.(txId) &&
            typeof this.node.getMempoolTransactionIds === "function") {
          return;
        }

        const body = { version: 4, chainId: "GENESIS-V4-TESTNET-1", messageType: "TX_ANNOUNCE", requestId: null, payload: { txId } };
          let result;

          try {
            result = await connection.request({
              method: "POST",
              path: "/v1/messages/TX_ANNOUNCE",
              body
            });
          } catch (error) {
            if (
              Number.isInteger(error.status) &&
              error.status >= 400 &&
              error.status < 500 &&
              ![408, 429].includes(error.status)
            ) {
              error.retryable = false;
            }

            throw error;
          }
        if (result.accepted !== true || result.txId !== txId) { const error = new Error("Secure peer rejected transaction announcement"); error.retryable = false; throw error; }
      }, { kind: "announce", txId, peerKey: peer.publicKeyHex });
      if (queued.queued) queuedCount++;
    }
    return { queuedCount };
  }

  async handleAnnouncement({ txId, fromPeerKey }) {
    assert(
      typeof txId === "string" &&
      TX_ID_RE.test(txId),
      "Invalid announced transaction ID"
    );

    assert(
      typeof fromPeerKey === "string" &&
      PEER_KEY_RE.test(fromPeerKey),
      "Invalid announcing peer identity"
    );
    if (this.closed) return { accepted: false, reason: "CLOSED" };

    const peer = this.peers.find(
      item => item.publicKeyHex === fromPeerKey
    );

    if (!peer) {
      return {
        accepted: false,
        reason: "UNKNOWN_PEER_ENDPOINT"
      };
    }

    if (this.pendingFetches.has(txId)) {
      return {
        accepted: false,
        reason: "DUPLICATE_ANNOUNCEMENT"
      };
    }

    if (this.node.getMempoolTransaction?.(txId)) {
      return {
        accepted: false,
        reason: "ALREADY_KNOWN"
      };
    }

    this.#markSeen(txId);

    this.pendingFetches.add(txId);

    const queued = this.retryQueue.enqueue(`fetch:${txId}`, async () => {
      this.inboundSource.set(txId, fromPeerKey);
      try {
        const connection = await this.#connection(peer);
        const requestId = crypto.randomBytes(32).toString("hex");
        const result = await connection.request({ method: "POST", path: "/v1/messages/GET_TX", body: { version: 4, chainId: "GENESIS-V4-TESTNET-1", messageType: "GET_TX", requestId, payload: { txId } } });
        let transaction;

          try {
            assert(
              result &&
              typeof result === "object" &&
              !Array.isArray(result),
              "Invalid transaction response"
            );

            assert.equal(
              Object.keys(result).sort().join(","),
              "chainId,messageType,payload,requestId,version",
              "Unexpected transaction response fields"
            );

            assert.equal(result.version, 4);

            assert.equal(
              result.chainId,
              "GENESIS-V4-TESTNET-1"
            );

            assert.equal(result.messageType, "TX");
            assert.equal(result.requestId, requestId);

            assert(
              result.payload &&
              typeof result.payload === "object" &&
              !Array.isArray(result.payload),
              "Invalid transaction payload"
            );

            assert.equal(
              Object.keys(result.payload).join(","),
              "transaction",
              "Unexpected transaction payload fields"
            );

            transaction = result.payload.transaction;

            const actualId = transactionId(transaction);

            assert.equal(
              actualId,
              txId,
              "Fetched transaction ID mismatch"
            );

            verifyTransaction(transaction);

          } catch (error) {
            error.retryable = false;
            throw error;
          }

          if (this.closed) {
            throw new Error("Secure peer manager is closed");
          }

          const admission =
            this.node.submitTransaction(transaction);
        if (!admission.accepted) {
          const error = new Error(
            `Local transaction admission failed: ${admission.reason}`
          );

          error.retryable =
            admission.reason === "MEMPOOL_PERSISTENCE_FAILED";

          throw error;
        }

        this.pendingFetches.delete(txId);
      } catch (error) {
        if ([400, 404, 409, 422].includes(error.status)) error.retryable = false;
        throw error;
      } finally { this.inboundSource.delete(txId); }
    }, { kind: "fetch", txId, peerKey: fromPeerKey });
    if (!queued.queued && queued.reason !== "DUPLICATE") {
      this.pendingFetches.delete(txId);
      this.seen.delete(txId);
    }
    return { accepted: false, reason: queued.reason, queued: queued.queued };
  }

  reconcileTransactions() {
    if (this.closed) {
      return Promise.resolve({
        scanned: 0,
        queuedCount: 0
      });
    }

    if (this.reconciliationPromise) {
      return this.reconciliationPromise;
    }

    this.reconciliationPromise = Promise.resolve()
      .then(async () => {
        if (this.closed || this.peers.length === 0) {
          return { scanned: 0, queuedCount: 0 };
        }

        assert(
          typeof this.node.getMempoolTransactionIds === "function",
          "Live mempool inventory required"
        );

        const ids = this.node.getMempoolTransactionIds();

        if (ids.length === 0) {
          this.reconciliationCursor = null;
          this.reconciliationPeerIndex = 0;
          this.reconciliationPeerCursors.clear();

          return { scanned: 0, queuedCount: 0 };
        }

        const peers = [...this.peers];
        const keys = new Set(
          peers.map(peer => peer.publicKeyHex)
        );

        for (const key of this.reconciliationPeerCursors.keys()) {
          if (!keys.has(key)) {
            this.reconciliationPeerCursors.delete(key);
          }
        }

        const limit = Math.min(
          ids.length,
          this.reconciliationBatchSize
        ) * peers.length;

        let scanned = 0;
        let queuedCount = 0;

        for (let i = 0; i < limit; i++) {
          if (this.closed) break;

          const status = this.retryQueue.getStatus();

          if (status.queued >= status.maxQueue) {
            break;
          }

          const index =
            this.reconciliationPeerIndex % peers.length;

          const peer = peers[index];
          const key = peer.publicKeyHex;

          const cursor =
            this.reconciliationPeerCursors.get(key) ?? null;

          let next = cursor === null
            ? 0
            : ids.findIndex(id => id > cursor);

          if (next < 0) next = 0;

          const id = ids[next];

          if (this.node.getMempoolTransaction(id)) {
            const result = await this.announceTransaction(
              id,
              { onlyPeerKey: key }
            );

            queuedCount += result.queuedCount;
          }

          this.reconciliationPeerCursors.set(key, id);
          this.reconciliationCursor = id;

          this.reconciliationPeerIndex =
            (index + 1) % peers.length;

          scanned++;
        }

        return { scanned, queuedCount };
      })
      .finally(() => {
        this.reconciliationPromise = null;
      });

    return this.reconciliationPromise;
  }

  startReconciliation() {
    assert(!this.closed, "Secure peer manager is closed");

    if (this.reconciliationTimer) return false;

    assert(
      typeof this.node.getMempoolTransactionIds === "function",
      "Live mempool inventory required"
    );

    const tick = () => {
      void this.reconcileTransactions().catch(error => {
        if (!this.closed) {
          try {
            this.onError({
              kind: "reconciliation",
              error: error.message
            });
          } catch {}
        }
      });
    };

    this.reconciliationTimer = setInterval(
      tick,
      this.reconciliationIntervalMs
    );

    this.reconciliationTimer.unref?.();

    tick();

    return true;
  }

  stopReconciliation() {
    if (this.reconciliationTimer) {
      clearInterval(this.reconciliationTimer);
      this.reconciliationTimer = null;
    }
  }

  getRetryStatus() { return this.retryQueue.getStatus(); }
  close() {
    if (this.closePromise) return this.closePromise;

    this.closed = true;
    this.stopReconciliation();
    this.retryQueue.close();

    this.closePromise = Promise.resolve().then(async () => {
      this.unsubscribe?.();

      for (const connection of this.connections.values()) {
        connection.close();
      }

      await Promise.allSettled([
        this.reconciliationPromise ??
          Promise.resolve()
      ]);

      await Promise.allSettled(
        [...this.connecting.values()]
      );

      await this.retryQueue.drain();

      this.reconciliationPeerCursors.clear();
      this.reconciliationPeerIndex = 0;
      this.reconciliationCursor = null;
      this.connecting.clear();
      this.connections.clear();
      this.seen.clear();
      this.inboundSource.clear();
      this.pendingFetches.clear();
    });

    return this.closePromise;
  }
}
