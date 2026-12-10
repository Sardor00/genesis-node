import assert from "node:assert/strict"
import { test } from "node:test"

import {
  createDuplexSeedDialer
} from "./genesis-v4-duplex-runtime.mjs"

const a={publicKeyHex:"A".repeat(64)}
const b={publicKeyHex:"B".repeat(64)}
const c={publicKeyHex:"C".repeat(64)}

test("Unavailable first seed skipped",async()=>{

  const attempts=[]

  const dial=createDuplexSeedDialer({
    endpoints:[a,b,c],

    async connect(seed){

      attempts.push(seed)

      if(seed===a){

        throw new Error("Unavailable")
      }

      return seed
    }
  })

  assert.equal(await dial(),b)
  assert.deepEqual(attempts,[a,b])
})

test("Bootstrap rotation works",async()=>{

  const dial=createDuplexSeedDialer({
    endpoints:[a,b,c],
    connect:async seed=>seed
  })

  assert.equal(await dial(),a)
  assert.equal(await dial(),b)
  assert.equal(await dial(),c)
  assert.equal(await dial(),a)
})

test("All unavailable seeds fail safely",async()=>{

  const attempts=[]

  const dial=createDuplexSeedDialer({
    endpoints:[a,b,c],

    async connect(seed){

      attempts.push(seed)

      throw new Error("Unavailable")
    }
  })

  await assert.rejects(
    dial,
    /All configured duplex seeds unavailable/
  )

  assert.deepEqual(attempts,[a,b,c])
})

test("Single endpoint remains supported",async()=>{

  const dial=createDuplexSeedDialer({
    endpoints:[a],
    connect:async seed=>seed
  })

  assert.equal(await dial(),a)
})

test("Duplicate bootstrap identities rejected",()=>{

  assert.throws(()=>createDuplexSeedDialer({
    endpoints:[a,a],
    connect:async seed=>seed
  }),/Duplicate bootstrap identity/)
})

test("Invalid endpoint count rejected",()=>{

  assert.throws(()=>createDuplexSeedDialer({
    endpoints:[],
    connect:async seed=>seed
  }))

  assert.throws(()=>createDuplexSeedDialer({
    endpoints:[a,b,c,a,b],
    connect:async seed=>seed
  }))
})
