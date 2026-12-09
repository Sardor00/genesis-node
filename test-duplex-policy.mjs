import test from "node:test"
import assert from "node:assert/strict"

import {
  createRequestBudget,
  createPublicSyncGate,
  createDuplexPolicy
} from "./genesis-v4-duplex-policy.mjs"

test("Request budget rejects excessive requests",()=>{

  const budget=createRequestBudget({
    maxRequests:3
  })

  for(let i=0;i<3;i++){
    assert.equal(budget.take(),true)
  }

  assert.equal(budget.take(),false)
})

test("Request budget resets after window",()=>{

  let clock=0

  const budget=createRequestBudget({
    maxRequests:1,
    windowMs:1000,
    now:()=>clock
  })

  assert(budget.take())
  assert(!budget.take())

  clock=999

  assert(!budget.take())

  clock=1000

  assert(budget.take())
})

test("Peer request limits are isolated",()=>{

  const globalBudget=createRequestBudget({
    maxRequests:10
  })

  const syncGate=createPublicSyncGate()

  const options={
    globalBudget,syncGate,maxRequests:1
  }

  const a=createDuplexPolicy(options)
  const b=createDuplexPolicy(options)

  assert(a.allowRequest())
  assert(!a.allowRequest())
  assert(b.allowRequest())
})

test("Global budget limits multiple peers",()=>{

  const globalBudget=createRequestBudget({
    maxRequests:2
  })

  const syncGate=createPublicSyncGate()

  const options={
    globalBudget,syncGate,maxRequests:10
  }

  const a=createDuplexPolicy(options)
  const b=createDuplexPolicy(options)

  assert(a.allowRequest())
  assert(b.allowRequest())
  assert(!a.allowRequest())
  assert(!b.allowRequest())
})

test("Only one public synchronization may run",()=>{

  const gate=createPublicSyncGate()

  const release=gate.tryAcquire()

  assert.equal(typeof release,"function")
  assert(gate.isActive())
  assert.equal(gate.tryAcquire(),null)

  release()

  assert(!gate.isActive())
})

test("Synchronization gate is shared across peers",()=>{

  const globalBudget=createRequestBudget()
  const syncGate=createPublicSyncGate()

  const a=createDuplexPolicy({
    globalBudget,syncGate
  })

  const b=createDuplexPolicy({
    globalBudget,syncGate
  })

  const release=a.tryStartSync()

  assert(release)
  assert.equal(b.tryStartSync(),null)

  release()

  const next=b.tryStartSync()

  assert(next)

  next()
})

test("Repeated release cannot unlock another task",()=>{

  const gate=createPublicSyncGate()

  const first=gate.tryAcquire()

  first()

  const second=gate.tryAcquire()

  first()

  assert(gate.isActive())
  assert.equal(gate.tryAcquire(),null)

  second()

  assert(!gate.isActive())
})

test("Closed peer cannot start new work",()=>{

  const policy=createDuplexPolicy({
    globalBudget:createRequestBudget(),
    syncGate:createPublicSyncGate()
  })

  policy.close()

  assert(!policy.allowRequest())
  assert.equal(policy.tryStartSync(),null)
})

test("Invalid resource limits rejected",()=>{

  assert.throws(()=>
    createRequestBudget({maxRequests:0})
  )

  assert.throws(()=>
    createRequestBudget({windowMs:-1})
  )

  assert.throws(()=>
    createRequestBudget({maxRequests:1000000})
  )
})
