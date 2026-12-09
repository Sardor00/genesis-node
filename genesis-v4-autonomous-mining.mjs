import assert from "node:assert/strict"

import {
  sendBlockAnnouncement
} from "./genesis-v4-block-announcement.mjs"

export async function mineAndAnnounce({
  miner,
  options,
  connections=[]
}){

  assert.equal(typeof miner?.mine,"function")
  assert(Array.isArray(connections))
  assert(connections.length<=8)

  const peers=[...new Set(connections)]

  for(const peer of peers){

    assert.equal(typeof peer?.request,"function")
  }

  const result=await miner.mine(options)

  if(result.status!=="MINED"){

    return {
      ...result,
      announcements:[]
    }
  }

  assert.equal(result.commit?.committed,true)

  const announcements=await Promise.all(
    peers.map(async connection=>{

      try{

        const response=await sendBlockAnnouncement(
          connection,result.block
        )

        return {
          status:"ACKNOWLEDGED",
          reason:response.reason
        }

      }catch{

        return {
          status:"NOT_ACKNOWLEDGED"
        }
      }
    })
  )

  return {
    ...result,
    announcements
  }
}
