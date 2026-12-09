

import assert from "node:assert/strict"

import {
  calculateBlockHash,
  hasValidProof
} from "./genesis-v4-miner.mjs"

import {
  validateAddress
} from "./genesis-v4-state.mjs"

import {
  requiresStateRoot
} from "./genesis-v4-state-root.mjs"


const DEFAULT_BASE=
"https://reef-commit-jumping-nowhere.trycloudflare.com"

function usage(){
  console.log(
    "Usage: node genesis-public-miner.mjs ADDRESS [HTTPS_ORIGIN]"
  )
  console.log("Network: GENESIS-V4-TESTNET-1")
  console.log("Default endpoint:",DEFAULT_BASE)
}

const args=process.argv.slice(2)

if(args.length===1 && args[0]==="--help"){
  usage()
  process.exit(0)
}

if(args.length<1 || args.length>2){
  usage()
  process.exit(1)
}

let BASE
const miner=args[0]

try{
  assert.match(miner,/^TGEN4[A-F0-9]{48}$/)

  validateAddress(miner)

  const url=new URL(args[1]??DEFAULT_BASE)

  assert.equal(url.protocol,"https:")
  assert(!url.username)
  assert(!url.password)
  assert.equal(url.pathname,"/")
  assert(!url.search)
  assert(!url.hash)

  BASE=url.origin

}catch{
  console.error("Invalid reward address or HTTPS origin")
  process.exit(1)
}


const CHAIN="GENESIS-V4-TESTNET-1"



async function request(route,body){
  const response=await fetch(BASE+route,{
    method:"POST",
    headers:{
      "Content-Type":"application/json",

    },
    body:JSON.stringify(body),
    redirect:"error",
    signal:AbortSignal.timeout(30000)
  })

  const chunks=[]
  let bytes=0

  for await(const chunk of response.body){
    bytes+=chunk.length

    assert(bytes<=16384,
      "Mining response exceeds size limit")

    chunks.push(Buffer.from(chunk))
  }

  let result

  try{
    result=JSON.parse(
      Buffer.concat(chunks).toString("utf8")
    )
  }catch{
    throw new Error("Unexpected HTTP response: "+
      response.status)
  }

  return {
    code:response.status,
    body:result
  }
}

async function main(){

  console.log("Network:",CHAIN)
  console.log("Miner:",miner)
  console.log("Mode: Permissionless HTTPS mining")
  console.log("===== REQUEST MINING WORK =====")

  const started=performance.now()

  const response=await request(
    "/v1/mining/work",{miner}
  )

  const work=response.body

  assert.equal(response.code,200)
  assert.equal(work.status,"WORK")

  assert.match(work.jobId,/^[a-f0-9]{32}$/)

  const header=work.header

  assert.equal(header.version,4)
  assert.equal(header.chainId,CHAIN)
  assert.equal(header.miner,miner)
  assert.equal(header.nonce,0)

  assert(Number.isSafeInteger(header.index))
  assert(header.index>0)

  assert(Number.isSafeInteger(header.timestamp))

  assert.match(
    header.previousHash,/^[a-f0-9]{64}$/
  )

  assert.match(
    header.transactionRoot,/^[a-f0-9]{64}$/
  )

  if(requiresStateRoot(header.index)){
    assert.match(
      header.stateRoot,/^[a-f0-9]{64}$/
    )
  }

  assert(Number.isInteger(header.difficulty))
  assert(header.difficulty>=4)
  assert(header.difficulty<=20)

  assert(Number.isSafeInteger(work.maxNonce))
  assert(work.maxNonce>=0)
  assert(work.maxNonce<=10000000)

  assert(Number.isSafeInteger(work.expiresInMs))
  assert(work.expiresInMs>5000)
  assert(work.expiresInMs<=120000)

  console.log("PASS: Valid mining work received")
  console.log("Target height:",header.index)
  console.log("Difficulty:",header.difficulty)
  console.log("Parent:",header.previousHash)

  console.log("===== LOCAL PROOF-OF-WORK =====")

  let nonce=0
  let hash
  let found=false

  const miningStarted=performance.now()

  for(;nonce<=work.maxNonce;nonce++){

    if(performance.now()-started>=
       work.expiresInMs-5000){
      throw new Error("Mining work expired locally")
    }

    hash=calculateBlockHash({
      ...header,nonce
    })

    if(hasValidProof(hash,header.difficulty)){
      found=true
      break
    }
  }

  assert(found,"Nonce search exhausted")

  const elapsed=performance.now()-miningStarted

  console.log("PASS: Proof-of-work solved locally")
  console.log("Nonce:",nonce)
  console.log("Hashes tried:",nonce+1)
  console.log("Mining time ms:",elapsed.toFixed(3))
  console.log("Candidate block hash:",hash)

  console.log("===== SUBMIT EXTERNAL PROOF =====")

  let submitted

  try{
    submitted=await request(
      "/v1/mining/submit",{
        jobId:work.jobId,
        nonce
      }
    )
  }catch{
    console.log("RESULT: SUBMISSION_UNKNOWN")
    console.log("Do not retry before checking blockchain")
    process.exitCode=2
    return
  }

  const result=submitted.body

  if(submitted.code!==200 ||
     result.status!=="MINED"){

    console.log("HTTP status:",submitted.code)
    console.log("Mining result:",result.status)
    console.log("Candidate block hash:",hash)
    console.log("No automatic retry performed")

    process.exitCode=2
    return
  }

  assert.equal(result.height,header.index)
  assert.equal(result.blockHash,hash)

  console.log("PASS: VPS accepted external proof")
  console.log("Mined height:",result.height)
  console.log("Block hash:",result.blockHash)
  console.log("Reward address:",miner)

  console.log("RESULT: LIVE EXTERNAL MINING PASSED")
}

main().catch(error=>{
  console.error("MINER ERROR:",error.message)
  process.exitCode=1
})
