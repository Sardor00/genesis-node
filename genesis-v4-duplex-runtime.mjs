
import {
  isIPv4 as duplexIsIPv4
} from "node:net"
import assert from "node:assert/strict"

import {
  createConnectionAttemptBudget
} from "./genesis-v4-duplex-policy.mjs"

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

export function createDuplexSeedDialer({
  endpoints,
  connect
}){

  assert(Array.isArray(endpoints))
  assert(endpoints.length>=1 && endpoints.length<=4)
  assert.equal(typeof connect,"function")

  const seeds=[...endpoints]
  const identities=new Set()

  for(const seed of seeds){

    assert.match(
      seed?.publicKeyHex,
      /^[A-F0-9]{64}$/
    )

    assert(
      !identities.has(seed.publicKeyHex),
      "Duplicate bootstrap identity"
    )

    identities.add(seed.publicKeyHex)
  }

  let next=0

  return async function dial(){

    const start=next
    const errors=[]

    next=(start+1)%seeds.length

    for(let offset=0;offset<seeds.length;offset++){

      const index=(start+offset)%seeds.length

      try{

        const connected=await connect(seeds[index])

        next=(index+1)%seeds.length

        return connected

      }catch(error){

        errors.push(error)
      }
    }

    throw new AggregateError(
      errors,
      "All configured duplex seeds unavailable"
    )
  }
}


export async function startGenesisDuplexRuntime({
  node,
  mode,
  host,
  port,
  key,
  cert,
  identity,
  trustedPeers,
  admissionMode="trusted",
  endpoint,
  endpoints=null,
  runSync,
  intervalMs=10000,
  onError=()=>{}
}){

  const seeds=endpoints??
    (endpoint?[endpoint]:[])

  assert(["listen","connect"].includes(mode))
  assert.equal(typeof runSync,"function")

  assert(
    ["trusted","permissionless"].includes(admissionMode),
    "Invalid duplex admission mode"
  )

  assert(
    mode==="listen" || admissionMode==="trusted",
    "Permissionless admission requires listen mode"
  )

  if(mode==="listen"){

    assert(Number.isInteger(port))
    assert(port>=1 && port<=65535)

  }else{

    assert(
      Array.isArray(seeds) &&
      seeds.length>=1 &&
      seeds.length<=4,
      "One to four duplex endpoints required"
    )
  }

  const hub=createGenesisDuplexHub({
    node,
    maxSessions:4,
    globalMaxRequests:256,
    peerMaxRequests:128,
    windowMs:10000,
    runSync,
    onCommittedTip:(block,sourcePeerKey)=>
      announceTip(block,sourcePeerKey),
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

  function announceTip(block,excludePeerKey=null){

    if(closing ||
       node.recoveryRequired ||
       !node.initialized){

      return false
    }

    pendingTip={block,excludePeerKey}

    if(relayPromise)return true

    relayPromise=Promise.resolve()

      .then(async()=>{

        while(pendingTip && !closing){

          const {
            block:tip,
            excludePeerKey
          }=pendingTip

          pendingTip=null

          if(node.chainHistory[
            tip.header.index
          ]?.blockHash!==tip.blockHash){

            continue
          }

          const results=await Promise.allSettled(
            hub.connections()
              .filter(connection=>
                connection.peer.peerPublicKeyHex
                  !==excludePeerKey
              )
              .map(connection=>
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
        trustedPeers:admissionMode==="permissionless"
          ?new Set()
          :trustedPeers,
        admissionMode,
        maxConnections:4,
        maxConnectionsPerIp:2,

        allowConnection:
          admissionMode==="permissionless"
            ?createConnectionAttemptBudget().take
            :null,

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

        connect:createDuplexSeedDialer({
          endpoints:seeds,

          async connect(endpoint){

          if(closing){

            throw new Error("Duplex runtime closing")
          }

          const connected=await connectSecurePeer({
            host:endpoint.host,
            port:endpoint.port,
            servername:endpoint.servername,
            ca:endpoint.ca,
            identity,
            trustedPeers,

            ...(duplexIsIPv4(endpoint.host) &&
                endpoint.servername===endpoint.host
              ?{
                expectedRemoteAddress:endpoint.host,
                expectedCertificatePem:
                  endpoint.ca.toString(),
                handshakeTimeoutMs:10000
              }
              :{})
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
          }
        }),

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
