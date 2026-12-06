import assert from "node:assert/strict";
import canonicalize from "canonicalize";
import {performance} from "node:perf_hooks";

import {
  validateCandidateChain
} from "./genesis-v4-chain-validation.mjs";

import {
  inspectIndependentLedger,
  importVerifiedLedger
} from "./genesis-v4-independent-ledger.mjs";

function requireForkCheck(condition,message) {

  if(!condition) {

    const error=new Error(message);

    error.code="GENESIS_FORK_CHECK_REQUIRED";

    throw error;
  }
}

export async function synchronizeBatch({
  rpc,
  node,
  storage,
  genesis,
  maxBlocks=32,
  maxBytes=8*1024*1024,
  maxDurationMs=60000
}) {

  assert.ok(
    Number.isSafeInteger(maxBlocks) &&
    maxBlocks>=1 &&
    maxBlocks<=128,
    "Invalid synchronization batch limit"
  );

  assert.ok(
    Number.isSafeInteger(maxBytes) &&
    maxBytes>=1024 &&
    maxBytes<=8*1024*1024
  );

  assert.ok(
    Number.isSafeInteger(maxDurationMs) &&
    maxDurationMs>=1000 &&
    maxDurationMs<=60000
  );

  const started=performance.now();

  function remainingTime() {

    const remaining=Math.floor(
      maxDurationMs-
      (performance.now()-started)
    );

    assert.ok(
      remaining>0,
      "Synchronization deadline exceeded"
    );

    return remaining;
  }

  async function request(path) {

    const response=await rpc.request({
      method:"GET",
      path,
      timeoutMs:Math.min(
        remainingTime(),5000
      )
    });

    remainingTime();

    assert.equal(
      response.status,200,
      "Remote resource unavailable"
    );

    return response.body;
  }

  const current=inspectIndependentLedger(
    storage
  );

  const snapshot=storage.loadActiveGeneration();

  assert.equal(
    canonicalize(snapshot.blocks[0]),
    canonicalize(genesis),
    "Local genesis mismatch"
  );

  const status=await request("/v1/status");

  assert.equal(
    status.chainId,
    "GENESIS-V4-TESTNET-1",
    "Wrong synchronization chain"
  );

  assert.ok(
    Number.isSafeInteger(status.height) &&
    status.height>=0 &&
    status.height<=100000,
    "Invalid remote height"
  );

  assert.equal(
    status.blockCount,
    status.height+1
  );

  assert.match(
    status.lastBlockHash,
    /^[a-f0-9]{64}$/
  );

  assert.match(
    status.cumulativeWork,
    /^(0|[1-9][0-9]{0,79})$/
  );

  assert.match(status.totalSupplyUnits,/^(0|[1-9][0-9]{0,15})$/);
  assert.ok(BigInt(status.totalSupplyUnits)<=2100000000000000n);

  requireForkCheck(
    status.height>=current.height,
    "Remote peer is behind local ledger"
  );

  if(status.height===current.height) {

    requireForkCheck(
      status.lastBlockHash===current.tipHash,
      "Remote tip conflicts with local ledger"
    );

    assert.equal(
      status.cumulativeWork,
      current.cumulativeWork,
      "False remote cumulative work"
    );

    assert.equal(status.totalSupplyUnits,current.totalSupplyUnits,"False remote monetary supply");

    return {
      status:"ALREADY_SYNCHRONIZED",
      downloaded:0,
      ...current
    };
  }

  const targetHeight=Math.min(
    status.height,
    current.height+maxBlocks
  );

  const downloaded=[];

  let previousHash=current.tipHash;

  let downloadedBytes=0;

  for(
    let height=current.height+1;
    height<=targetHeight;
    height++
  ) {

    const block=await request(
      "/v1/blocks/"+height
    );

    assert.ok(
      block &&
      typeof block==="object" &&
      !Array.isArray(block)
    );

    assert.equal(
      block.header.index,height,
      "Unexpected block height"
    );

    requireForkCheck(
      block.header.previousHash===previousHash,
      "Remote history conflicts with local ledger"
    );

    assert.match(
      block.blockHash,
      /^[a-f0-9]{64}$/
    );

    downloadedBytes+=Buffer.byteLength(
      canonicalize(block),"utf8"
    );

    assert.ok(
      downloadedBytes<=maxBytes,
      "Batch byte budget exceeded"
    );

    downloaded.push(block);

    previousHash=block.blockHash;
  }

  const blocks=[
    ...snapshot.blocks.slice(1),
    ...downloaded
  ];

  // Independently reconstruct consensus state.
  // Remote balances and work claims are not trusted.

  const verified=validateCandidateChain({
    genesis,
    blocks
  });

  assert.equal(
    verified.height,targetHeight
  );

  assert.equal(
    verified.tipHash,previousHash
  );

  const reachedTarget=
    targetHeight===status.height;

  if(reachedTarget) {

    assert.equal(
      verified.tipHash,
      status.lastBlockHash,
      "False remote blockchain tip"
    );

    assert.equal(
      String(verified.cumulativeWork),
      status.cumulativeWork,
      "False remote cumulative work"
    );
  }

  const supply=String(
    verified.state.totalSupply
  );

  assert.match(supply,/^(0|[1-9][0-9]*)$/);

  assert.ok(
    BigInt(supply)<=2100000000000000n
  );

  if(reachedTarget) assert.equal(supply,status.totalSupplyUnits,"False remote monetary supply");

  remainingTime();

  // Every downloaded block has passed consensus
  // before persistent import begins.

  const committed=importVerifiedLedger({
    node,
    storage,
    genesis,
    candidate:{
      genesis,
      blocks,
      height:verified.height,
      tipHash:verified.tipHash,
      cumulativeWork:String(
        verified.cumulativeWork
      ),
      totalSupplyUnits:supply
    }
  });

  assert.equal(
    committed.committed,
    downloaded.length
  );

  return {
    ...committed,
    status:reachedTarget
      ?"SYNCHRONIZED":"PARTIAL",
    downloaded:downloaded.length,
    downloadedBytes,
    remoteHeight:status.height
  };
}
