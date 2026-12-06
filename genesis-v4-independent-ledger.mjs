import assert from "node:assert/strict";
import canonicalize from "canonicalize";

import {
  validateCandidateChain
} from "./genesis-v4-chain-validation.mjs";

export function verifyLedgerCandidate(
  genesis,candidate
) {

  assert.equal(
    canonicalize(candidate.genesis),
    canonicalize(genesis),
    "Unexpected genesis"
  );

  assert.ok(Array.isArray(candidate.blocks));

  const verified=validateCandidateChain({
    genesis,
    blocks:candidate.blocks
  });

  assert.equal(
    candidate.height,verified.height,
    "Incorrect candidate height"
  );

  assert.equal(
    candidate.tipHash,verified.tipHash,
    "Incorrect candidate tip"
  );

  assert.equal(
    candidate.cumulativeWork,
    String(verified.cumulativeWork),
    "Incorrect candidate work"
  );

  assert.match(
    candidate.totalSupplyUnits,
    /^(0|[1-9][0-9]*)$/
  );

  assert.equal(
    candidate.totalSupplyUnits,
    String(verified.state.totalSupply),
    "Incorrect candidate supply"
  );

  return verified;
}

export function inspectIndependentLedger(
  storage
) {

  const snapshot=storage.loadActiveGeneration();

  assert.ok(snapshot);

  const verified=validateCandidateChain({
    genesis:snapshot.blocks[0],
    blocks:snapshot.blocks.slice(1)
  });

  assert.equal(snapshot.height,verified.height);

  assert.equal(snapshot.tipHash,verified.tipHash);

  assert.equal(
    String(snapshot.cumulativeWork),
    String(verified.cumulativeWork)
  );

  assert.match(
    String(snapshot.state.totalSupply),
    /^(0|[1-9][0-9]*)$/
  );

  assert.equal(
    String(snapshot.state.totalSupply),
    String(verified.state.totalSupply)
  );

  return {
    height:verified.height,
    tipHash:verified.tipHash,
    cumulativeWork:String(
      verified.cumulativeWork
    ),
    totalSupplyUnits:String(
      verified.state.totalSupply
    )
  };
}

export function importVerifiedLedger({
  node,
  storage,
  genesis,
  candidate
}) {

  // Verify the complete candidate before
  // making any persistent ledger changes.

  verifyLedgerCandidate(genesis,candidate);

  const current=inspectIndependentLedger(
    storage
  );

  const snapshot=storage.loadActiveGeneration();

  assert.ok(
    candidate.height>=current.height,
    "Candidate would roll back local ledger"
  );

  for(let i=0;i<current.height;i++) {

    assert.equal(
      candidate.blocks[i].blockHash,
      snapshot.blocks[i+1].blockHash,
      "Candidate conflicts with local history"
    );
  }

  if(candidate.height===current.height) {

    assert.equal(
      candidate.tipHash,current.tipHash
    );

    return {
      status:"ALREADY_SYNCHRONIZED",
      ...current
    };
  }

  let committed=0;

  for(const block of candidate.blocks.slice(
    current.height
  )) {

    // Existing GENESIS consensus and
    // generation-based storage engine.

    node.appendBlock(block);

    assert.equal(
      node.getStatus().height,
      block.header.index,
      "Block was not committed"
    );

    committed++;
  }

  const final=inspectIndependentLedger(
    storage
  );

  assert.equal(final.height,candidate.height);
  assert.equal(final.tipHash,candidate.tipHash);

  assert.equal(
    final.cumulativeWork,
    candidate.cumulativeWork
  );

  assert.equal(
    final.totalSupplyUnits,
    candidate.totalSupplyUnits
  );

  return {
    status:"SYNCHRONIZED",
    committed,
    ...final
  };
}
