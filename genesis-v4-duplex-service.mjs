import assert from "node:assert/strict"

import {
  createSecurePeerConnection
} from "./genesis-v4-secure-peer-rpc.mjs"

import {
  syncFromSecurePeer
} from "./genesis-v4-secure-peer-service.mjs"

import {
  parseBlockAnnouncement
} from "./genesis-v4-block-announcement.mjs"

import {
  createRequestBudget,
  createByteBudget,
  createPublicSyncGate,
  createDuplexPolicy
} from "./genesis-v4-duplex-policy.mjs"

export function createGenesisDuplexHub({
  node,
  maxSessions=4,
  globalMaxRequests=256,
  peerMaxRequests=128,
  windowMs=10000,
  runSync=task=>task(),
  onCommittedTip=()=>{},
  onError=()=>{}
}){

  assert(node?.initialized)

  assert(Number.isSafeInteger(maxSessions))
  assert(maxSessions>=1 && maxSessions<=8)

  assert.equal(typeof onError,"function")
  assert.equal(typeof runSync,"function")
  assert.equal(typeof onCommittedTip,"function")

  const sessions=new Map()

  const globalBudget=createRequestBudget({
    maxRequests:globalMaxRequests,
    windowMs
  })

  const globalBytes=createByteBudget({
    bytesPerSecond:4*1024*1024,
    burstBytes:32*1024*1024
  })

  const syncGate=createPublicSyncGate()

  let closing=false
  let closePromise=null

  function attach(socket,peer){

    const peerKey=peer?.peerPublicKeyHex

    assert.match(peerKey,/^[A-F0-9]{64}$/)

    if(closing ||
       sessions.size>=maxSessions ||
       sessions.has(peerKey)){

      socket.destroy()

      throw new Error(
        "Duplex session admission rejected"
      )
    }

    const policy=createDuplexPolicy({
      globalBudget,
      syncGate,
      maxRequests:peerMaxRequests,
      windowMs
    })

    const sessionBytes=createByteBudget({
      bytesPerSecond:1024*1024,
      burstBytes:8*1024*1024
    })

    let active=null
    let sessionClosing=false
    let sessionClosePromise=null

    function response(status,body){

      return {status,body}
    }


    function startSync(){

      if(closing || sessionClosing ||
         node.recoveryRequired ||
         !node.initialized){

        return null
      }

      const release=policy.tryStartSync()

      if(!release)return null

      let committedTip=null

      active=Promise.resolve()

        .then(()=>runSync(async()=>{

          if(closing || sessionClosing){

            throw new Error("Session closing")
          }

          const before=node.getStatus().lastBlockHash

          const result=await syncFromSecurePeer(
            node,connection,{
              maxBlocksPerSync:16,
              maxSyncDurationMs:15000,
              maxRequestTimeoutMs:5000
            }
          )

          if(
            !node.recoveryRequired &&
            node.getStatus().lastBlockHash!==before
          ){

            committedTip=node.chainHistory.at(-1)
          }

          return result
        }))

        .finally(()=>{

          active=null
          release()
        })
        .then(result=>{

          if(committedTip && !closing){

            try{

              onCommittedTip(committedTip,peerKey)

            }catch(error){

              try{
                onError(error)
              }catch{}
            }
          }

          return result
        })

      return active
    }

    const rpc=createSecurePeerConnection(socket,{

      peerIdentity:peer,
      maxPending:8,
      maxInbound:4,
      requestTimeoutMs:10000,

      resourceLimits:{
        idleTimeoutMs:120000,
        frameTimeoutMs:10000,
        writeTimeoutMs:10000,
        maxQueuedWriteBytes:8*1024*1024+16,

        allowBytes:bytes=>
          sessionBytes.take(bytes) &&
          globalBytes.take(bytes)
      },

      onRequest:async({method,path,body})=>{

        if(closing ||
           sessionClosing ||
           node.recoveryRequired ||
           !node.initialized){

          return response(503,{
            accepted:false,
            reason:"NODE_UNAVAILABLE"
          })
        }

        if(!policy.allowRequest()){

          return response(429,{
            accepted:false,
            reason:"RATE_LIMIT"
          })
        }

        if(method==="GET" &&
           path==="/v1/status"){

          return response(
            200,node.getStatus()
          )
        }

        if(method==="GET"){

          const match=path.match(
            /^\/v1\/(blocks|block-hash)\/(\d+)$/
          )

          if(match){

            const height=Number(match[2])

            if(!Number.isSafeInteger(height) ||
               height<0 ||
               height>node.getStatus().height){

              return response(404,{
                error:"Block not found"
              })
            }

            const block=node.chainHistory[height]

            return response(
              200,
              match[1]==="blocks"
                ?block
                :{
                    height,
                    blockHash:block.blockHash
                  }
            )
          }
        }

        if(method==="POST" &&
           path==="/v1/messages/BLOCK_ANNOUNCE"){

          let notice

          try{

            notice=parseBlockAnnouncement(body)

          }catch{

            return response(400,{
              accepted:false,
              reason:"INVALID_ANNOUNCEMENT"
            })
          }

          if(
            node.chainHistory[notice.height]
              ?.blockHash===notice.blockHash
          ){

            return response(200,{
              accepted:true,
              ...notice,
              reason:"ALREADY_KNOWN"
            })
          }


          const operation=startSync()

          if(!operation){

            return response(429,{
              accepted:false,
              ...notice,
              reason:"BUSY"
            })
          }

          void operation.catch(error=>{

            if(!closing && !sessionClosing){

              try{
                onError(error)
              }catch{}
            }
          })

          return response(202,{
            accepted:true,
            ...notice,
            reason:"QUEUED"
          })
        }

        return response(405,{
          error:"Unsupported session operation"
        })
      }
    })

    function closeSession(){

      if(sessionClosePromise){
        return sessionClosePromise
      }

      sessionClosing=true

      policy.close()
      rpc.close()

      sessionClosePromise=Promise.allSettled([
        active,
        rpc.drain()
      ]).then(()=>{

        if(sessions.get(peerKey)===connection){

          sessions.delete(peerKey)
        }
      })

      return sessionClosePromise
    }

    const connection=Object.freeze({
      peer,

      closed:()=>sessionClosing || rpc.closed,

      close:closeSession,

      async synchronize(){

        const operation=startSync()

        if(!operation){

          const error=new Error(
            "Synchronization unavailable"
          )

          error.code="BLOCK_SYNC_BUSY"

          throw error
        }

        return operation
      },

      async request(args){

        const result=await rpc.request(args)

        if(result.status<200 ||
           result.status>=300){

          const error=new Error(
            "Peer returned "+result.status
          )

          error.status=result.status
          error.body=result.body

          throw error
        }

        return result.body
      }
    })

    sessions.set(peerKey,connection)

    socket.once("close",()=>{

      void closeSession()
    })

    return connection
  }

  return Object.freeze({

    attach,

    connections:()=>[...sessions.values()]
      .filter(connection=>!connection.closed()),

    getStatus:()=>({
      sessions:sessions.size,
      maxSessions,
      synchronizing:syncGate.isActive(),
      closing
    }),

    close(){

      if(closePromise)return closePromise

      closing=true

      closePromise=Promise.all(
        [...sessions.values()].map(
          connection=>connection.close()
        )
      )

      return closePromise
    }
  })
}
