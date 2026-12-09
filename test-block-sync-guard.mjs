import test from "node:test"
import assert from "node:assert/strict"

import {
  createBlockSyncGuard
} from "./genesis-v4-block-sync-guard.mjs"

test("Synchronization returns original result",async()=>{

  const guard=createBlockSyncGuard()

  assert.equal(
    await guard(async()=>42),
    42
  )
})

test("Concurrent synchronization prevented",async()=>{

  const guard=createBlockSyncGuard()

  let release
  let secondStarted=false

  const first=guard(
    ()=>new Promise(resolve=>{
      release=resolve
    })
  )

  try{

    await assert.rejects(
      guard(async()=>{
        secondStarted=true
      }),
      error=>error.code==="BLOCK_SYNC_BUSY"
    )

    assert.equal(secondStarted,false)

  }finally{

    release()
    await first
  }
})

test("Guard releases after successful synchronization",async()=>{

  const guard=createBlockSyncGuard()

  await guard(async()=>1)

  assert.equal(
    await guard(async()=>2),
    2
  )
})

test("Guard releases after failed synchronization",async()=>{

  const guard=createBlockSyncGuard()

  await assert.rejects(
    guard(async()=>{
      throw new Error("Peer disconnected")
    })
  )

  assert.equal(
    await guard(async()=>"RECOVERED"),
    "RECOVERED"
  )
})

test("Independent nodes have independent guards",async()=>{

  const guardA=createBlockSyncGuard()
  const guardB=createBlockSyncGuard()

  let release

  const first=guardA(
    ()=>new Promise(resolve=>{
      release=resolve
    })
  )

  try{

    assert.equal(
      await guardB(async()=>42),
      42
    )

  }finally{

    release()
    await first
  }
})
