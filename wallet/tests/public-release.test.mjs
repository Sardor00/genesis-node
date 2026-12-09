import test from "node:test"
import assert from "node:assert/strict"

import {
  walletBase,
  pilotAuthorization,
  PUBLIC_ORIGIN
} from "../engine/endpoint.mjs"

import {
  getAccount,
  formatGEN
} from "../engine/network-client.mjs"

import {
  validateAddress
} from "../integration/genesis-v4-state.mjs"

test("Default public endpoint",()=>{

  assert.equal(
    walletBase(PUBLIC_ORIGIN).origin,
    PUBLIC_ORIGIN
  )
})

test("Configurable HTTPS endpoint",()=>{

  assert.equal(
    walletBase("https://example.invalid").origin,
    "https://example.invalid"
  )
})

test("Local development endpoint",()=>{

  assert.equal(
    walletBase("http://127.0.0.1:8081").origin,
    "http://127.0.0.1:8081"
  )
})

for(const endpoint of [
  "http://example.invalid",
  "https://user:password@example.invalid",
  "https://example.invalid/api",
  "https://example.invalid/?secret=test",
  "https://example.invalid/#fragment",
  "file:///tmp/test"
]){

  test("Reject unsafe endpoint: "+endpoint,()=>{

    assert.throws(()=>walletBase(endpoint))
  })
}

test("No authorization credentials",()=>{

  for(const endpoint of [
    PUBLIC_ORIGIN,
    "https://example.invalid",
    "http://127.0.0.1:8081"
  ]){

    assert.deepEqual(
      pilotAuthorization(walletBase(endpoint)),
      {}
    )
  }
})

test("Exact GEN formatting",()=>{

  assert.equal(
    formatGEN("5126000000"),
    "51.26000000"
  )

  assert.equal(
    formatGEN("1"),
    "0.00000001"
  )
})

test("Credential-free account lookup",async()=>{

  const address=
    "TGEN4AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA309916C"

  assert.equal(validateAddress(address),true)

  const original=globalThis.fetch

  let requests=0

  try{

    globalThis.fetch=async(url,options)=>{

      requests++

      assert.equal(
        url.href,
        "https://example.invalid/v1/accounts/"+address
      )

      assert.equal(options.method,"GET")
      assert.equal(options.redirect,"error")

      const headers=new Headers(options.headers)

      assert(!headers.has("authorization"))

      return Response.json({
        online:true,
        chainId:"GENESIS-V4-TESTNET-1",
        address,
        balanceUnits:"5126000000",
        confirmedNonce:0,
        pendingNonces:[],
        nextNonce:1,
        height:1833,
        tipHash:"0".repeat(64)
      })
    }

    const result=await getAccount(
      address,
      "https://example.invalid"
    )

    assert.equal(requests,1)

    assert.equal(
      result.balanceGEN,
      "51.26000000"
    )

  }finally{

    globalThis.fetch=original
  }
})
