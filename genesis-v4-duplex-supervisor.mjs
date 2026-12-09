import assert from "node:assert/strict"

import {
  sendBlockAnnouncement
} from "./genesis-v4-block-announcement.mjs"

export function createDuplexSupervisor({
  node,
  connect,
  intervalMs=10000,
  maxBackoffMs=60000,
  onError=()=>{}
}){

  assert.equal(typeof connect,"function")
  assert.equal(typeof onError,"function")

  assert(Number.isSafeInteger(intervalMs))
  assert(intervalMs>=100 && intervalMs<=60000)

  assert(Number.isSafeInteger(maxBackoffMs))
  assert(maxBackoffMs>=intervalMs)
  assert(maxBackoffMs<=300000)

  let session=null
  let active=null
  let timer=null

  let closed=false
  let started=false
  let failures=0
  let connections=0
  let successfulRounds=0
  let closePromise=null

  function runRound(){

    if(closed){

      return Promise.resolve({
        ok:false,reason:"CLOSED"
      })
    }

    if(active)return active

    active=Promise.resolve()

      .then(async()=>{

        if(closed || node.recoveryRequired){

          throw new Error("Node unavailable")
        }

        if(!session || session.closed()){

          await session?.close()

          const connected=await connect()

          if(closed){

            await connected.close()

            throw new Error("Supervisor closed")
          }

          session=connected
          connections++
        }

        const result=await session.synchronize()

        if(!closed &&
           !result.partial &&
           !result.deferred &&
           !node.recoveryRequired){

          const tip=node.chainHistory.at(-1)

          if(tip.header.index>0){

            await sendBlockAnnouncement(
              session,tip
            )
          }
        }

        failures=0
        successfulRounds++

        return {ok:true,result}
      })

      .catch(async error=>{

        failures=Math.min(failures+1,16)

        if(error.status!==429 &&
           error.code!=="BLOCK_SYNC_BUSY"){

          await session?.close()
          session=null
        }

        if(!closed){

          try{
            onError(error)
          }catch{}
        }

        return {
          ok:false,
          reason:String(error.message)
        }
      })

      .finally(()=>{

        active=null
      })

    return active
  }

  async function tick(){

    if(closed)return

    try{

      await runRound()

    }finally{

      if(!closed){

        const delay=Math.min(
          maxBackoffMs,
          intervalMs*2**Math.min(failures,10)
        )

        timer=setTimeout(()=>{

          void tick().catch(error=>{

            try{
              onError(error)
            }catch{}
          })

        },delay)
      }
    }
  }

  return Object.freeze({

    runRound,

    start(){

      if(closed || started)return false

      started=true

      timer=setTimeout(()=>{

        void tick().catch(error=>{

          try{
            onError(error)
          }catch{}
        })

      },0)

      return true
    },

    getStatus:()=>({
      connected:Boolean(
        session && !session.closed()
      ),
      synchronizing:Boolean(active),
      connections,
      successfulRounds,
      failures,
      closed
    }),

    close(){

      if(closePromise)return closePromise

      closed=true

      clearTimeout(timer)

      closePromise=Promise.allSettled([
        session?.close(),
        active
      ]).then(async()=>{

        await session?.close()
        session=null
      })

      return closePromise
    }
  })
}
