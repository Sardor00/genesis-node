import assert from "node:assert/strict"

import {
  createSecurePeerServer,
  connectSecurePeer
} from "./genesis-v4-secure-peer-transport.mjs"

import {
  createGenesisDuplexHub
} from "./genesis-v4-duplex-service.mjs"

import {
  createDuplexSupervisor
} from "./genesis-v4-duplex-supervisor.mjs"

import {
  sendBlockAnnouncement
} from "./genesis-v4-block-announcement.mjs"

export async function startGenesisDuplexRuntime({
  node,
  mode,
  host,
  port,
  key,
  cert,
  identity,
  trustedPeers,
  endpoint,
  runSync,
  intervalMs=10000,
  onError=()=>{}
}){

  assert(["listen","connect"].includes(mode))
  assert.equal(typeof runSync,"function")

  if(mode==="listen"){

    assert(Number.isInteger(port))
    assert(port>=1 && port<=65535)

  }else{

    assert(endpoint)
  }

  const hub=createGenesisDuplexHub({
    node,
    maxSessions:4,
    globalMaxRequests:256,
    peerMaxRequests:128,
    windowMs:10000,
    runSync,
    onError
  })

  let server=null
  let supervisor=null
  let closing=false
  let closePromise=null
  let relayPromise=null
  let pendingTip=null

  function report(error){

    if(!closing){

      try{
        onError(error)
      }catch{}
    }
  }

  function announceTip(block){

    if(closing ||
       node.recoveryRequired ||
       !node.initialized){

      return false
    }

    pendingTip=block

    if(relayPromise)return true

    relayPromise=Promise.resolve()

      .then(async()=>{

        while(pendingTip && !closing){

          const tip=pendingTip

          pendingTip=null

          if(node.chainHistory[
            tip.header.index
          ]?.blockHash!==tip.blockHash){

            continue
          }

          const results=await Promise.allSettled(
            hub.connections().map(connection=>
              sendBlockAnnouncement(
                connection,tip
              )
            )
          )

          for(const result of results){

            if(result.status==="rejected"){

              report(result.reason)
            }
          }
        }
      })

      .catch(report)

      .finally(()=>{

        relayPromise=null
      })

    return true
  }

  function close(){

    if(closePromise)return closePromise

    closing=true
    pendingTip=null

    closePromise=Promise.allSettled([
      supervisor?.close(),
      hub.close(),
      server?.close(),
      relayPromise
    ]).then(results=>{

      const errors=results
        .filter(item=>item.status==="rejected")
        .map(item=>item.reason)

      if(errors.length){

        throw new AggregateError(
          errors,"Duplex runtime shutdown failed"
        )
      }
    })

    return closePromise
  }

  try{

    if(mode==="listen"){

      server=createSecurePeerServer({
        host,port,key,cert,identity,
        trustedPeers,
        admissionMode:"trusted",
        maxConnections:4,
        maxConnectionsPerIp:2,

        onSecurePeer(socket,peer){

          try{

            hub.attach(socket,peer)

          }catch(error){

            socket.destroy()
            report(error)
          }
        }
      })

      await server.listen()

    }else{

      supervisor=createDuplexSupervisor({
        node,
        intervalMs:Math.min(intervalMs,60000),
        maxBackoffMs:60000,

        async connect(){

          const connected=await connectSecurePeer({
            host:endpoint.host,
            port:endpoint.port,
            servername:endpoint.servername,
            ca:endpoint.ca,
            identity,
            trustedPeers
          })

          try{

            assert.equal(
              connected.peer.peerPublicKeyHex,
              endpoint.publicKeyHex
            )

            return hub.attach(
              connected.socket,
              connected.peer
            )

          }catch(error){

            connected.socket.destroy()

            throw error
          }
        },

        onError
      })

      supervisor.start()
    }

  }catch(error){

    await close()

    throw error
  }

  return Object.freeze({
    announceTip,
    close,

    getStatus:()=>({
      mode,
      hub:hub.getStatus(),
      supervisor:supervisor?.getStatus()??null
    })
  })
}
