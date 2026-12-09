import assert from "node:assert/strict"

const CHAIN_ID="GENESIS-V4-TESTNET-1"

export function parseBlockAnnouncement(body){

  assert(body && typeof body==="object")
  assert(!Array.isArray(body))

  assert.equal(
    Object.keys(body).sort().join(","),
    "chainId,messageType,payload,requestId,version"
  )

  assert.equal(body.version,4)
  assert.equal(body.chainId,CHAIN_ID)
  assert.equal(body.messageType,"BLOCK_ANNOUNCE")
  assert.equal(body.requestId,null)

  const payload=body.payload

  assert(payload && typeof payload==="object")
  assert(!Array.isArray(payload))

  assert.equal(
    Object.keys(payload).sort().join(","),
    "blockHash,height"
  )

  assert(Number.isSafeInteger(payload.height))
  assert(payload.height>0)
  assert(payload.height<=100000)

  assert.match(
    payload.blockHash,/^[0-9a-f]{64}$/
  )

  return {
    height:payload.height,
    blockHash:payload.blockHash
  }
}

export async function sendBlockAnnouncement(
  connection,block
){

  const message={
    version:4,
    chainId:CHAIN_ID,
    messageType:"BLOCK_ANNOUNCE",
    requestId:null,
    payload:{
      height:block.header.index,
      blockHash:block.blockHash
    }
  }

  parseBlockAnnouncement(message)

  const result=await connection.request({
    method:"POST",
    path:"/v1/messages/BLOCK_ANNOUNCE",
    body:message,
    timeoutMs:5000
  })

  assert.equal(result.accepted,true)

  assert.equal(
    result.blockHash,block.blockHash
  )

  assert.equal(
    result.height,block.header.index
  )

  assert(
    ["QUEUED","ALREADY_KNOWN","DUPLICATE"]
      .includes(result.reason)
  )

  return result
}

export function createBlockAnnouncementReceiver({
  node,
  resolveConnection,
  synchronize,
  onError
}){

  assert.equal(typeof resolveConnection,"function")
  assert.equal(typeof synchronize,"function")
  assert.equal(typeof onError,"function")

  let active=null
  let activeHash=null
  let closed=false

  function notify(notice){

    if(closed)return {reason:"CLOSED"}

    const connection=resolveConnection(
      notice.fromPeerKey
    )

    if(!connection){
      return {reason:"UNKNOWN_PEER_ENDPOINT"}
    }

    if(node.chainHistory[notice.height]?.blockHash
       ===notice.blockHash){

      return {reason:"ALREADY_KNOWN"}
    }

    if(active){

      return {
        reason:activeHash===notice.blockHash
          ?"DUPLICATE"
          :"BUSY"
      }
    }

    activeHash=notice.blockHash

    active=Promise.resolve()
      .then(()=>synchronize(connection))
      .catch(error=>onError(error))
      .finally(()=>{
        active=null
        activeHash=null
      })

    return {reason:"QUEUED"}
  }

  return {
    notify,

    async close(){

      closed=true

      await active
    }
  }
}
