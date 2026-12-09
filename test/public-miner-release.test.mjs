import test from "node:test"
import assert from "node:assert/strict"
import {spawnSync} from "node:child_process"

const mock=String.raw`
import assert from "node:assert/strict"

import {
  calculateBlockHash
} from "./genesis-v4-miner.mjs"


import {
  requiresStateRoot
} from "./genesis-v4-state-root.mjs"

const scenario=process.argv[1]

const address="TGEN4AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA309916C"
const origin="https://example.invalid"

const header={
  version:4,
  chainId:"GENESIS-V4-TESTNET-1",
  index:1833,
  previousHash:"1".repeat(64),
  timestamp:Date.now(),
  difficulty:4,
  nonce:0,
  transactionRoot:"2".repeat(64),
  miner:address
}


if(requiresStateRoot(header.index)){
  header.stateRoot="3".repeat(64)
}

console.log(
  "MOCK_HEADER_FIELDS",
  Object.keys(header).sort().join(",")
)

const jobId="a".repeat(32)

const args=[address,origin]

if(scenario==="invalid-address"){
  args[0]="INVALID"
}

if(scenario==="invalid-origin"){
  args[1]="http://example.invalid"
}

if(scenario==="credential-origin"){
  args[1]="https://user:password@example.invalid"
}

process.argv=[
  process.execPath,
  "genesis-public-miner.mjs",
  ...args
]

let requests=0

globalThis.fetch=async(url,options)=>{

  requests++

  console.log("MOCK_FETCH",requests)

  assert(url.startsWith(origin+"/"))
  assert.equal(options.method,"POST")
  assert.equal(options.redirect,"error")

  const headers=new Headers(options.headers)

  assert(!headers.has("authorization"))

  const body=JSON.parse(options.body)

  if(requests===1){

    assert.equal(url,origin+"/v1/mining/work")
    assert.equal(body.miner,address)

    return Response.json({
      status:"WORK",
      jobId,
      header:{
        ...header,
        miner:scenario==="wrong-miner"
          ?"TGEN4BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBABD930F5"
          :address
      },
      maxNonce:10000,
      expiresInMs:120000
    })
  }

  assert.equal(requests,2)

  assert.equal(url,origin+"/v1/mining/submit")
  assert.equal(body.jobId,jobId)

  if(scenario==="unknown"){
    throw new Error("Simulated connection loss")
  }

  return Response.json({
    status:"MINED",
    height:header.index,
    blockHash:calculateBlockHash({
      ...header,
      nonce:body.nonce
    })
  })
}

await import("./genesis-public-miner.mjs")
`

function run(scenario){
  const result=spawnSync(
    process.execPath,
    ["--input-type=module","-e",mock,scenario],
    {
      encoding:"utf8",
      timeout:15000
    }
  )

  assert.ifError(result.error)

  return {
    status:result.status,
    output:result.stdout+result.stderr
  }
}

test("configurable address and token-free mining",()=>{
  const result=run("success")

  assert.equal(result.status,0,result.output)

  assert.match(
    result.output,/LIVE EXTERNAL MINING PASSED/
  )

  assert.equal(
    (result.output.match(/MOCK_FETCH/g)??[]).length,
    2
  )
})

for(const scenario of [
  "invalid-address",
  "invalid-origin",
  "credential-origin"
]){
  test(scenario+" rejected before networking",()=>{

    const result=run(scenario)

    assert.equal(result.status,1,result.output)

    assert.doesNotMatch(
      result.output,/MOCK_FETCH/
    )
  })
}

test("incorrect reward address rejected",()=>{

  const result=run("wrong-miner")

  assert.equal(result.status,1,result.output)

  assert.equal(
    (result.output.match(/MOCK_FETCH/g)??[]).length,
    1
  )
})

test("ambiguous submission never retried",()=>{

  const result=run("unknown")

  assert.equal(result.status,2,result.output)

  assert.match(
    result.output,/SUBMISSION_UNKNOWN/
  )

  assert.equal(
    (result.output.match(/MOCK_FETCH/g)??[]).length,
    2
  )
})
