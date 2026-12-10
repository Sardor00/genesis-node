
import {
  startGenesisDuplexRuntime
} from "./genesis-v4-duplex-runtime.mjs"

import assert from "node:assert/strict"


import {
  createBlockSyncGuard
} from "./genesis-v4-block-sync-guard.mjs"

import { GenesisMultiPeerSync } from "./genesis-v4-multipeer-sync.mjs";
import path from "node:path";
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
  syncEndpoints:configuredSyncEndpoints
} = config;

const duplexMode=
  process.env.GENESIS_DUPLEX_MODE??"off"

assert(
  ["off","listen","connect"].includes(duplexMode),
  "Invalid duplex runtime mode"
)

if(duplexMode==="connect"){

  assert(
    configuredSyncEndpoints.length>=1 &&
    configuredSyncEndpoints.length<=4,
    "One to four duplex endpoints required"
  )
}

const syncEndpoints=duplexMode==="connect"
  ?[]
  :configuredSyncEndpoints

const duplexAdmissionMode=
  process.env.GENESIS_DUPLEX_ADMISSION_MODE??"trusted"

assert(
  ["trusted","permissionless"].includes(
    duplexAdmissionMode
  ),
  "Invalid duplex admission mode"
)

assert(
  duplexMode==="listen" ||
  duplexAdmissionMode==="trusted",
  "Permissionless admission requires listen mode"
)

const duplexPort=Number(
  process.env.GENESIS_DUPLEX_PORT??"0"
)

if(duplexMode==="listen"){

  assert(Number.isInteger(duplexPort))
  assert(duplexPort>=1 && duplexPort<=65535)
  assert.notEqual(duplexPort,PORT)
}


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
let duplex=null
let address;
let initialized = false;

const blockSyncGuard=createBlockSyncGuard()

function relayCommittedTip(excludePeerKey=null){

  if(!gossip || gossip.closed){
    return
  }

  if(node.recoveryRequired){
    return
  }

  const tip=node.chainHistory.at(-1)

  if(!tip || tip.header.index===0){
    return
  }

  try{

    duplex?.announceTip(tip)

    const result=gossip.announceBlock(
      tip,{excludePeerKey}
    )

    console.log(
      "BLOCK RELAY QUEUED:",
      result.queuedCount
    )

  }catch(error){

    console.error(
      "Block relay scheduling failed:",
      error.message
    )
  }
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

    blockSynchronize:connection=>
      blockSyncGuard(()=>
        syncFromSecurePeer(node,connection,{
          maxBlocksPerSync:128,
          maxSyncDurationMs:20000,
          maxRequestTimeoutMs:10000
        })
      ),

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
      gossip.handleAnnouncement(message),

    onBlockAnnouncement:message=>
      gossip.handleBlockAnnouncement(message)
  });

  address = await service.listen();

  if(duplexMode!=="off"){

    duplex=await startGenesisDuplexRuntime({
      node,
      mode:duplexMode,
      admissionMode:duplexAdmissionMode,
      host:HOST,
      port:duplexPort,
      key:config.key,
      cert:config.cert,
      identity,
      trustedPeers,
      endpoints:configuredSyncEndpoints,
      runSync:blockSyncGuard,
      intervalMs:SYNC_INTERVAL_MS,

      onError:error=>console.error(
        "Duplex network:",
        error instanceof AggregateError
          ? {
              message:error.message,
              causes:error.errors.map(cause=>({
                name:cause.name,
                message:cause.message,
                code:cause.code
              }))
            }
          :error.message
      )
    })

    console.log(
      "DUPLEX runtime:",duplexMode
    )
  }

} catch (startupError) {
  const cleanup = await Promise.allSettled([
    Promise.resolve().then(()=>duplex?.close()),
    Promise.resolve().then(() => gossip?.close()),
    Promise.resolve().then(() => service?.close())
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
console.log("HTTP fallback: disabled")

console.log(
  "Autonomous block propagation: enabled"
)

console.log(
  "Block announcement retries: enabled"
)

console.log(
  "Shared blockchain synchronization guard: enabled"
)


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

  synchronize:(connection,peer,limits)=>
    blockSyncGuard(async()=>{

      const before=
        node.getStatus().lastBlockHash

      const result=await syncFromSecurePeer(
        node,connection,{
          ...limits,
          maxBlocksPerSync:128
        }
      )

      const after=
        node.getStatus().lastBlockHash

      if(before!==after){

        relayCommittedTip(peer.publicKeyHex)
      }

      return result
    })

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

        relayCommittedTip()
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
    miningClosure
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
