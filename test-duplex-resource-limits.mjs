import assert from "node:assert/strict"
import { EventEmitter } from "node:events"
import { setTimeout as sleep } from "node:timers/promises"
import { test } from "node:test"

import {
  createSecurePeerConnection
} from "./genesis-v4-secure-peer-rpc.mjs"

const peer={
  peerPublicKeyHex:"A".repeat(64)
}

class TestSocket extends EventEmitter{

  destroyed=false
  writableLength=0
  alpnProtocol="genesis-v4"

  constructor({stall=false}={}){

    super()

    this.stall=stall
  }

  getProtocol(){

    return "TLSv1.3"
  }

  write(frame,callback){

    if(this.stall){

      this.writableLength+=frame.length

      return false
    }

    queueMicrotask(()=>callback())

    return true
  }

  destroy(){

    if(this.destroyed)return

    this.destroyed=true

    queueMicrotask(()=>this.emit("close"))
  }
}

function connection(socket,overrides={}){

  return createSecurePeerConnection(socket,{
    peerIdentity:peer,
    maxFrameBytes:1024,
    requestTimeoutMs:1000,
    maxPending:8,
    maxInbound:4,

    resourceLimits:{
      idleTimeoutMs:500,
      frameTimeoutMs:50,
      writeTimeoutMs:50,
      maxQueuedWriteBytes:4096,
      ...overrides
    },

    onRequest:()=>({
      status:200,
      body:{ok:true}
    })
  })
}

function frame(value){

  const body=Buffer.from(JSON.stringify(value))

  const header=Buffer.alloc(4)

  header.writeUInt32BE(body.length)

  return Buffer.concat([header,body])
}

test("Idle peer disconnected",async()=>{

  const socket=new TestSocket()

  const rpc=connection(socket,{
    idleTimeoutMs:40
  })

  try{

    await sleep(90)

    assert.equal(socket.destroyed,true)
    assert.equal(rpc.closed,true)

  }finally{

    rpc.close()
  }
})

test("Incomplete frame deadline enforced",async()=>{

  const socket=new TestSocket()

  const rpc=connection(socket)

  try{

    const header=Buffer.alloc(4)

    header.writeUInt32BE(100)

    socket.emit("data",header)

    await sleep(90)

    assert.equal(socket.destroyed,true)
    assert.equal(rpc.closed,true)

  }finally{

    rpc.close()
  }
})

test("Stalled outbound write disconnected",async()=>{

  const socket=new TestSocket({
    stall:true
  })

  const rpc=connection(socket)

  try{

    const rejected=assert.rejects(
      rpc.request({
        method:"GET",
        path:"/v1/status"
      }),
      /write deadline exceeded/
    )

    await sleep(90)

    await rejected

    assert.equal(socket.destroyed,true)
    assert.equal(rpc.pendingCount,0)

  }finally{

    rpc.close()
  }
})

test("Outbound buffer exhaustion prevented",async()=>{

  const socket=new TestSocket({
    stall:true
  })

  const rpc=connection(socket,{
    maxQueuedWriteBytes:1028
  })

  try{

    const request={
      method:"POST",
      path:"/test",
      body:"X".repeat(650)
    }

    const first=assert.rejects(
      rpc.request(request),
      /write buffer limit exceeded/
    )

    const second=assert.rejects(
      rpc.request(request),
      /write buffer limit exceeded/
    )

    await Promise.all([first,second])

    assert.equal(socket.destroyed,true)
    assert.equal(rpc.pendingCount,0)

  }finally{

    rpc.close()
  }
})

test("Valid fragmented frames remain supported",async()=>{

  const socket=new TestSocket()

  const rpc=connection(socket)

  try{

    const bytes=frame({
      type:"REQUEST",
      id:"a".repeat(32),
      method:"GET",
      path:"/v1/status",
      body:null
    })

    socket.emit("data",bytes.subarray(0,2))

    await sleep(5)

    socket.emit("data",bytes.subarray(2))

    await sleep(90)

    assert.equal(socket.destroyed,false)
    assert.equal(rpc.closed,false)
    assert.equal(rpc.inboundCount,0)

  }finally{

    rpc.close()

    await rpc.drain()
  }
})

test("Closing cancels stalled writes",async()=>{

  const socket=new TestSocket({
    stall:true
  })

  const rpc=connection(socket)

  const rejected=assert.rejects(
    rpc.request({
      method:"GET",
      path:"/v1/status"
    }),
    /closed/
  )

  rpc.close()

  await rejected
  await rpc.drain()

  assert.equal(rpc.pendingCount,0)
  assert.equal(socket.destroyed,true)
})

test("Invalid resource configuration rejected",()=>{

  const socket=new TestSocket()

  assert.throws(()=>connection(socket,{
    frameTimeoutMs:0
  }))

  assert.throws(()=>connection(socket,{
    maxQueuedWriteBytes:100
  }))

  assert.equal(socket.destroyed,false)
})


test("Inbound traffic limit closes RPC",async()=>{

  const socket=new TestSocket()

  const rpc=connection(socket,{
    allowBytes:()=>false
  })

  try{

    socket.emit("data",frame({
      type:"REQUEST",
      id:"a".repeat(32),
      method:"GET",
      path:"/v1/status",
      body:null
    }))

    await sleep(10)

    assert.equal(socket.destroyed,true)
    assert.equal(rpc.closed,true)
    assert.equal(rpc.inboundCount,0)

  }finally{

    rpc.close()
  }
})

test("Outbound traffic limit closes RPC",async()=>{

  const socket=new TestSocket()

  const rpc=connection(socket,{
    allowBytes:()=>false
  })

  try{

    await assert.rejects(
      rpc.request({
        method:"GET",
        path:"/v1/status"
      }),
      /traffic budget exceeded/
    )

    assert.equal(socket.destroyed,true)
    assert.equal(rpc.pendingCount,0)

  }finally{

    rpc.close()
  }
})
