import assert from "node:assert/strict"
import { test } from "node:test"

import {
  createByteBudget,
  createConnectionAttemptBudget
} from "./genesis-v4-duplex-policy.mjs"

test("Byte burst allowance enforced",()=>{

  const budget=createByteBudget({
    bytesPerSecond:100,
    burstBytes:200,
    now:()=>0
  })

  assert.equal(budget.take(150),true)
  assert.equal(budget.take(51),false)
  assert.equal(budget.take(50),true)
  assert.equal(budget.take(1),false)
})

test("Byte budget refills over time",()=>{

  let time=0

  const budget=createByteBudget({
    bytesPerSecond:100,
    burstBytes:200,
    now:()=>time
  })

  assert(budget.take(200))

  time=500

  assert(budget.take(50))
  assert(!budget.take(1))

  time=1000

  assert(budget.take(50))
})

test("Refill cannot exceed burst capacity",()=>{

  let time=0

  const budget=createByteBudget({
    bytesPerSecond:100,
    burstBytes:200,
    now:()=>time
  })

  time=100000

  assert(!budget.take(201))
  assert(budget.take(200))
})

test("Global byte budget shared across peers",()=>{

  const global=createByteBudget({
    bytesPerSecond:100,
    burstBytes:200,
    now:()=>0
  })

  const makePeer=()=>{

    const local=createByteBudget({
      bytesPerSecond:100,
      burstBytes:150,
      now:()=>0
    })

    return bytes=>
      local.take(bytes) &&
      global.take(bytes)
  }

  const a=makePeer()
  const b=makePeer()

  assert(a(150))
  assert(b(50))
  assert(!b(1))
})

test("Repeated connections from one IP limited",()=>{

  const budget=createConnectionAttemptBudget({
    globalMax:4,
    perIpMax:2,
    now:()=>0
  })

  assert(budget.take("192.0.2.1"))
  assert(budget.take("192.0.2.1"))
  assert(!budget.take("192.0.2.1"))

  assert(budget.take("192.0.2.2"))
})

test("Global connection budget enforced",()=>{

  const budget=createConnectionAttemptBudget({
    globalMax:3,
    perIpMax:2,
    now:()=>0
  })

  assert(budget.take("192.0.2.1"))
  assert(budget.take("192.0.2.2"))
  assert(budget.take("192.0.2.3"))

  assert(!budget.take("192.0.2.4"))
})

test("Connection budget recovers after window",()=>{

  let time=0

  const budget=createConnectionAttemptBudget({
    globalMax:2,
    perIpMax:1,
    windowMs:1000,
    now:()=>time
  })

  assert(budget.take("192.0.2.1"))
  assert(!budget.take("192.0.2.1"))

  time=1000

  assert(budget.take("192.0.2.1"))
})

test("Invalid connection address rejected",()=>{

  const budget=createConnectionAttemptBudget()

  assert(!budget.take(null))
  assert(!budget.take(""))
  assert(!budget.take("X".repeat(129)))
})
