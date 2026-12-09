
import {
  startGenesisDuplexRuntime
} from "./genesis-v4-duplex-runtime.mjs"

import {
  createBlockSyncGuard
} from "./genesis-v4-block-sync-guard.mjs"

import { GenesisMultiPeerSync } from "./genesis-v4-multipeer-sync.mjs";
import path from "node:path";
import { createExplorerHealthService } from "./genesis-v4-explorer-health.mjs";
import { fileURLToPath } from "node:url";
import { GenesisNode } from "./genesis-v4-node.mjs";
import { GenesisOnlineMiner } from "./genesis-v4-online-miner.mjs";
import { validateAddress } from "./genesis-v4-state.mjs";
import {
  loadOrCreatePeerIdentity,
  readExistingPeerIdentity
} from "./genesis-v4-peer-identity.mjs";
import {
  loadTrustedPeers,
  readTrustedPeers
} from "./genesis-v4-peer-registry.mjs";

import {
  loadSecureConfig,
  validateConfiguredPeerTrust
} from "./genesis-v4-secure-config.mjs";
import { createGenesisSecurePeerService, connectGenesisSecurePeer, syncFromSecurePeer } from "./genesis-v4-secure-peer-service.mjs";
import { GenesisSecurePeerManager } from "./genesis-v4-secure-peer-manager.mjs";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const config = loadSecureConfig({
  root: ROOT
});

const {
  dataDir: DATA_DIR,
  host: HOST,
  port: PORT,
  syncIntervalMs: SYNC_INTERVAL_MS,
  reconciliationIntervalMs: RECONCILIATION_INTERVAL_MS,
  reconciliationBatchSize: RECONCILIATION_BATCH_SIZE,
  peers,
  syncEndpoints
} = config;

const identityFile = path.join(
  DATA_DIR, "peer-identity.json"
);

const registryFile = path.join(
  DATA_DIR, "trusted-peers.json"
);

// Read-only configuration preflight.
// No blockchain ownership or storage creation yet.
const existingIdentity =
  readExistingPeerIdentity(identityFile);

const existingTrust =
  readTrustedPeers(registryFile);

validateConfiguredPeerTrust(
  config,
  existingTrust,
  existingIdentity?.publicKeyHex ?? null
);

const node = new GenesisNode({
  directory: DATA_DIR,
  genesisFile: path.join(ROOT, "genesis-v4-testnet-genesis.json"),
  genesisValidator: path.join(ROOT, "genesis-v4-validate.mjs"),
  generationMode: true,
  mempoolOptions: {
    storagePath: path.join(DATA_DIR, "mempool.json")
  }
});
let identity;
let trustedPeers;
let gossip;
let service;
let healthService;
let address;
let initialized = false;

let duplex = null

const blockSyncGuard=createBlockSyncGuard()

const duplexPilotKey=
  process.env.GENESIS_DUPLEX_PILOT_KEY??null

if(duplexPilotKey &&
   !/^[A-F0-9]{64}$/.test(duplexPilotKey)){

  throw new Error("Invalid duplex pilot identity")
}


const miningAddress =
  process.env.GENESIS_MINING_ADDRESS || null;

if (miningAddress) {
  validateAddress(miningAddress);
}

const onlineMiner = miningAddress
  ? new GenesisOnlineMiner(node)
  : null;

try {
  node.initialize();
  initialized = true;

  identity = loadOrCreatePeerIdentity(identityFile);
  trustedPeers = loadTrustedPeers(registryFile);

  // Revalidate after acquiring blockchain ownership.
  validateConfiguredPeerTrust(
    config,
    trustedPeers,
    identity.publicKeyHex
  );

  gossip = new GenesisSecurePeerManager({
    node,
    identity,
    trustedPeers,
    peers,
    reconciliation: {
      intervalMs: RECONCILIATION_INTERVAL_MS,
      batchSize: RECONCILIATION_BATCH_SIZE
    },
    onError: error => console.error(
      "Secure gossip retry:",
      error.error || error.reason || "unknown"
    )
  });

  service = createGenesisSecurePeerService(node, {
    host: HOST,
    port: PORT,
    key: config.key,
    cert: config.cert,
    identity,
    trustedPeers,
    onTransactionAnnouncement: message =>
      gossip.handleAnnouncement(message)
  });

  address = await service.listen();

  healthService = createExplorerHealthService(node);
  await healthService.listen();

  if(duplexPilotKey){

    duplex=await startGenesisDuplexRuntime({
      node,
      mode:"listen",
      host:"127.0.0.1",
      port:44003,
      key:config.key,
      cert:config.cert,
      identity,
      trustedPeers:new Set([duplexPilotKey]),

      runSync:task=>blockSyncGuard(async()=>{

        const before=node.getStatus().lastBlockHash

        const result=await task()

        const after=node.getStatus()

        if(before!==after.lastBlockHash){

          console.log(
            "DUPLEX BLOCK COMMITTED:",
            after.height,
            after.lastBlockHash
          )
        }

        return result
      }),

      onError:error=>console.error(
        "Duplex pilot:",
        error.message
      )
    })

    console.log(
      "GENESIS PRIVATE DUPLEX LISTENER: 127.0.0.1:44003"
    )
  }


} catch (startupError) {
  const cleanup = await Promise.allSettled([
    Promise.resolve().then(()=>duplex?.close()),
    Promise.resolve().then(() => gossip?.close()),
    Promise.resolve().then(() => service?.close()),
    Promise.resolve().then(() => healthService?.close())
  ]);

  const failures = cleanup
    .filter(result => result.status === "rejected")
    .map(result => result.reason);

  if (failures.length > 0) {
    throw new AggregateError(
      [startupError, ...failures],
      "Secure node startup and cleanup failed"
    );
  }

  if (initialized) {
    try {
      node.close();
    } catch (error) {
      throw new AggregateError(
        [startupError, error],
        "Secure node startup and ownership cleanup failed"
      );
    }
  }

  throw startupError;
}

console.log("GENESIS V4 TLS 1.3 secure peer node is running");
console.log("Chain ID: GENESIS-V4-TESTNET-1");
console.log(`Height: ${node.getStatus().height}`);
console.log(`Secure peer address: ${HOST}:${address.port}`);
console.log(`Peer public key: ${identity.publicKeyHex}`);
console.log(`Trusted peer identities: ${trustedPeers.size}`);
console.log(`Configured secure gossip peers: ${peers.length}`);
console.log(`Data directory: ${DATA_DIR}`);
console.log("Transport: TLS 1.3 + GENESIS Ed25519 mutual peer handshake + TLS exporter channel binding");
console.log("HTTP fallback: disabled");
console.log("Explorer health: http://127.0.0.1:8081/v1/health");

let shuttingDown = false;
let syncTimer = null;
let syncPromise = null;
let shutdownPromise = null;


const syncCoordinator = new GenesisMultiPeerSync({
  peers: syncEndpoints,
  connect: endpoint =>
    connectGenesisSecurePeer(
      endpoint,
      { identity, trustedPeers }
    ),
  synchronize: (connection, peer, limits) =>
    blockSyncGuard(()=>syncFromSecurePeer(
      node,
      connection,
      {
        ...limits,
        maxBlocksPerSync: 128
      }
    ))
});

function synchronize() {
  if (!syncEndpoints.length || shuttingDown) {
    return Promise.resolve();
  }

  if (syncPromise) return syncPromise;

  syncPromise = syncCoordinator.runRound()
    .then(results => {
      if (shuttingDown) return;

      for (const item of results) {
        if (!item.ok) {
          console.error(
            "MULTI-PEER SYNC FAILURE:",
            JSON.stringify(item)
          );
        } else if (item.result?.results?.length) {
          console.log(
            "MULTI-PEER SYNC SUCCESS:",
            JSON.stringify(item)
          );
        }
      }
    })
    .catch(error => {
      if (!shuttingDown) {
        console.error(
          "Multi-peer synchronization failed:",
          error.message
        );
      }
    })
    .finally(() => {
      syncPromise = null;
    });

  return syncPromise;
}

async function requestMining() {
  if (shuttingDown || !onlineMiner) return;

  if (onlineMiner.active) {
    console.log("Mining already in progress");
    return;
  }

  try {
    console.log("ONLINE MINING STARTED");

    const result = await onlineMiner.mine({
      miner: miningAddress,
      maxNonce: 10000000
    });

    console.log("Mining result:", result.status);

    if (result.status === "MINED") {

      if(!shuttingDown){

        duplex?.announceTip(result.block)
      }

      console.log("Block height:", result.block.header.index);
      console.log("Block hash:", result.block.blockHash);
      console.log("Transactions:", result.transactionsMined);
      console.log("Hashes tried:", result.hashesTried);
      console.log("Mining time:", result.elapsedMs, "ms");

      if (result.commit.mempoolPersistenceError ||
          result.commit.deferredCleanupError) {
        console.error(
          "Mining commit completed with storage warnings",
          result.commit.mempoolPersistenceError,
          result.commit.deferredCleanupError
        );
      }
    }
  } catch (error) {
    console.error("Online mining failed:", error);
  }
}

function shutdown(signal) {
  if (shutdownPromise) return shutdownPromise;

  shuttingDown = true;

  const miningClosure = onlineMiner
    ? onlineMiner.close()
    : Promise.resolve();

  if (syncTimer) {
    clearInterval(syncTimer);
    syncTimer = null;
  }

  console.log(
    `\n${signal} received; stopping secure peer node...`
  );

  const activeSync = Promise.all([
    syncCoordinator.close(),
    syncPromise
  ]);



  const gossipClosure = Promise.resolve()
    .then(() => gossip.close());

  const serviceClosure = Promise.resolve()
    .then(() => service.close());

  shutdownPromise = Promise.allSettled([
    Promise.resolve().then(()=>duplex?.close()),
    gossipClosure,
    serviceClosure,
    activeSync ?? Promise.resolve(),
    miningClosure,
    Promise.resolve().then(() => healthService.close())
  ]).then(results => {
    const failures = results.filter(
      result => result.status === "rejected"
    );

    if (failures.length > 0) {
      throw new AggregateError(
        failures.map(result => result.reason),
        "Secure node shutdown failed"
      );
    }

    console.log("PASS: Gossip operations drained");
    console.log("PASS: Secure service drained");
    console.log("PASS: Synchronization drained");
    console.log("PASS: Online mining drained");
    console.log("PASS: Explorer health service closed");

    node.close();

    console.log("PASS: Persistent mempool closed");
    console.log("PASS: Blockchain ownership released");
    console.log("GENESIS V4 secure peer node stopped");
  });

  return shutdownPromise;
}

function handleShutdown(signal) {
  void shutdown(signal).catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}

process.on("SIGINT", () => handleShutdown("SIGINT"));
process.on("SIGTERM", () => handleShutdown("SIGTERM"));

process.on("SIGUSR2", () => {
  if (!onlineMiner) {
    console.log("Online mining disabled");
    return;
  }

  void requestMining();
});

console.log(
  onlineMiner
    ? "Online mining enabled: SIGUSR2"
    : "Online mining disabled"
);

if (peers.length > 0) {
  gossip.startReconciliation();

  console.log(
    `Secure transaction reconciliation enabled every ${RECONCILIATION_INTERVAL_MS} ms`
  );

  console.log(
    `Reconciliation batch size: ${RECONCILIATION_BATCH_SIZE}`
  );

  console.log(
    "Startup transaction reannouncement enabled"
  );
} else {
  console.log(
    "Transaction reconciliation disabled: no configured gossip peers"
  );
}

if (syncEndpoints.length) {
  console.log(
    `Secure upstream synchronization enabled every ${SYNC_INTERVAL_MS} ms; peers: ${syncEndpoints.length}`
  );

  void synchronize();

  syncTimer = setInterval(() => {
    void synchronize();
  }, SYNC_INTERVAL_MS);
}
