import assert from "node:assert/strict";
import crypto from "node:crypto";
import canonicalize from "canonicalize";

const MAX_FRAME_BYTES = 2 * 1024 * 1024;
const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_PENDING = 128;
const DEFAULT_MAX_INBOUND = 128;
const ID_RE = /^[0-9a-f]{32}$/;

function encodeFrame(value, maxFrameBytes) {
  const body = Buffer.from(canonicalize(value), "utf8");
  assert(body.length > 0 && body.length <= maxFrameBytes, "Secure peer frame exceeds size limit");
  const header = Buffer.allocUnsafe(4);
  header.writeUInt32BE(body.length, 0);
  return Buffer.concat([header, body]);
}

function decodeJson(bytes) {
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
}

/**
 * Multiplexed, length-prefixed JSON RPC over an already TLS-1.3- and
 * GENESIS-identity-authenticated socket. The caller owns TLS and handshake.
 */
export function createSecurePeerConnection(socket, {
  peerIdentity = socket?.peerIdentity ?? null,
  onRequest,
  maxFrameBytes = MAX_FRAME_BYTES,
  requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
  maxPending = DEFAULT_MAX_PENDING,
  maxInbound = DEFAULT_MAX_INBOUND,
  resourceLimits = null
} = {}) {
  assert(socket && typeof socket.write === "function", "TLS socket required");
  assert.equal(socket.getProtocol?.(), "TLSv1.3", "GENESIS secure RPC requires TLS 1.3");
  assert.equal(socket.alpnProtocol, "genesis-v4", "GENESIS ALPN required");
  assert(peerIdentity && /^[A-F0-9]{64}$/.test(peerIdentity.peerPublicKeyHex), "Authenticated peer identity required");
  assert(typeof onRequest === "function", "onRequest handler required");
  for (const [name, value] of Object.entries({ maxFrameBytes, requestTimeoutMs, maxPending, maxInbound })) {
    assert(Number.isSafeInteger(value) && value > 0, `Invalid ${name}`);
  }
  assert(maxFrameBytes <= MAX_FRAME_BYTES, "Configured frame limit exceeds protocol maximum");

  if(resourceLimits!==null){

    assert(
      resourceLimits &&
      typeof resourceLimits==="object"
    )

    for(const name of [
      "idleTimeoutMs",
      "frameTimeoutMs",
      "writeTimeoutMs",
      "maxQueuedWriteBytes"
    ]){

      assert(
        Number.isSafeInteger(resourceLimits[name]) &&
        resourceLimits[name]>0,
        "Invalid resource limit: "+name
      )
    }

    assert(
      resourceLimits.maxQueuedWriteBytes>=maxFrameBytes+4
    )

    assert(
      resourceLimits.allowBytes===undefined ||
      typeof resourceLimits.allowBytes==="function",
      "Invalid RPC byte budget"
    )

    resourceLimits=Object.freeze({...resourceLimits})
  }

  let idleTimer=null
  let frameTimer=null
  let queuedWriteBytes=0

  const outstandingWrites=new Set()

  const pending = new Map();
  let buffer = Buffer.alloc(0);
  let expectedLength = null;
  let closed = false;
  let inboundCount = 0;
  const drainWaiters = new Set();
  let fatalError = null;

  const failAll = error => {
    if (closed) return;
    closed = true;
    fatalError = error instanceof Error ? error : new Error("Secure peer connection closed");
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(fatalError);
    }
    pending.clear();

    clearTimeout(idleTimer)
    clearTimeout(frameTimer)

    idleTimer=null
    frameTimer=null

    for(const finish of [...outstandingWrites]){

      finish(fatalError)
    }
  };

  function terminateResource(message){

    const error=new Error(message)

    failAll(error)

    socket.destroy()

    return error
  }

  function refreshIdle(){

    if(!resourceLimits || closed)return

    clearTimeout(idleTimer)

    idleTimer=setTimeout(()=>{

      terminateResource(
        "Secure RPC idle deadline exceeded"
      )

    },resourceLimits.idleTimeoutMs)

    idleTimer.unref?.()
  }

  function clearFrameDeadline(){

    clearTimeout(frameTimer)

    frameTimer=null
  }

  function updateFrameDeadline(){

    if(!resourceLimits || closed)return

    if(expectedLength===null && buffer.length===0){

      clearFrameDeadline()

      return
    }

    if(frameTimer!==null)return

    frameTimer=setTimeout(()=>{

      terminateResource(
        "Secure RPC incomplete frame deadline exceeded"
      )

    },resourceLimits.frameTimeoutMs)

    frameTimer.unref?.()
  }

  const send = value => {
    if (closed || socket.destroyed) throw fatalError || new Error("Secure peer connection is closed");
    const frame = encodeFrame(value, maxFrameBytes);

    if(resourceLimits){

      if(resourceLimits.allowBytes &&
         !resourceLimits.allowBytes(frame.length)){

        throw terminateResource(
          "Secure RPC traffic budget exceeded"
        )
      }

      const buffered=Math.max(
        queuedWriteBytes,
        socket.writableLength??0
      )

      if(
        buffered+frame.length>
        resourceLimits.maxQueuedWriteBytes
      ){

        throw terminateResource(
          "Secure RPC write buffer limit exceeded"
        )
      }

      return new Promise((resolve,reject)=>{

        let completed=false
        let timer=null

        queuedWriteBytes+=frame.length

        function finish(error){

          if(completed)return

          completed=true

          clearTimeout(timer)

          outstandingWrites.delete(finish)

          queuedWriteBytes-=frame.length

          if(error)reject(error)
          else resolve()
        }

        outstandingWrites.add(finish)

        timer=setTimeout(()=>{

          terminateResource(
            "Secure RPC write deadline exceeded"
          )

        },resourceLimits.writeTimeoutMs)

        timer.unref?.()

        try{

          socket.write(frame,finish)

        }catch(error){

          finish(error)
        }
      })
    }
    return new Promise((resolve, reject) => {
      socket.write(frame, error => error ? reject(error) : resolve());
    });
  };

  const processMessage = async message => {
    if (closed) return;
    assert(message && typeof message === "object" && !Array.isArray(message), "Invalid RPC frame object");
    if (message.type === "RESPONSE") {
      assert.deepEqual(Object.keys(message).sort(), ["body", "id", "status", "type"].sort());
      assert(ID_RE.test(message.id), "Invalid RPC response ID");
      assert(Number.isInteger(message.status) && message.status >= 100 && message.status <= 599, "Invalid RPC response status");
      const entry = pending.get(message.id);
      if (!entry) throw new Error("Unmatched or duplicate secure RPC response");
      pending.delete(message.id);
      clearTimeout(entry.timer);
      entry.resolve({ status: message.status, body: message.body });
      return;
    }
    assert(message.type === "REQUEST", "Unknown secure RPC frame type");
    assert.deepEqual(Object.keys(message).sort(), ["body", "id", "method", "path", "type"].sort());
    assert(ID_RE.test(message.id), "Invalid RPC request ID");
    assert(["GET", "POST"].includes(message.method), "Unsupported RPC method");
    assert(typeof message.path === "string" && message.path.startsWith("/") && message.path.length <= 512, "Invalid RPC path");
    assert(inboundCount < maxInbound, "Secure RPC inbound concurrency limit reached");
    inboundCount++;
    try {
      let result;
      try {
        result = await onRequest({
          method: message.method,
          path: message.path,
          body: message.body,
          peer: peerIdentity
        });
        assert(result && Number.isInteger(result.status) && result.status >= 100 && result.status <= 599,
          "RPC handler must return { status, body }");
      } catch (error) {
        result = { status: 500, body: { error: "Internal secure peer error" } };
      }
      await send({ type: "RESPONSE", id: message.id, status: result.status, body: result.body ?? null });
    } finally {
      inboundCount--;

      if (inboundCount === 0) {
        for (const resolve of drainWaiters) {
          resolve();
        }

        drainWaiters.clear();
      }
    }
  };

  const onData = chunk => {
    if (closed) return;
    try {
      if(resourceLimits?.allowBytes &&
         !resourceLimits.allowBytes(chunk.length)){

        terminateResource(
          "Secure RPC traffic budget exceeded"
        )

        return
      }

      buffer = Buffer.concat([buffer, chunk]);
      while (true) {
        if (expectedLength === null) {
          if (buffer.length < 4) break;
          expectedLength = buffer.readUInt32BE(0);
          buffer = buffer.subarray(4);
          assert(expectedLength >= 2 && expectedLength <= maxFrameBytes, "Invalid secure RPC frame length");
        }
        if (buffer.length < expectedLength) break;
        const frame = buffer.subarray(0, expectedLength);
        buffer = buffer.subarray(expectedLength);
        expectedLength = null;
        clearFrameDeadline()

        const parsed = decodeJson(frame);

        refreshIdle()
        void processMessage(parsed).catch(error => {
          if (!closed && !socket.destroyed) {
            socket.destroy(error);
          }
        });
      }
      assert(buffer.length <= maxFrameBytes + 4, "Secure RPC receive buffer exceeded limit");

      updateFrameDeadline()
    } catch (error) {
      socket.destroy(error);
    }
  };

  const onError = error => failAll(error);
  const onClose = () => failAll(new Error("Secure peer connection closed"));
  socket.on("data", onData);
  socket.once("error", onError);
  socket.once("close", onClose);

  refreshIdle()

  return Object.freeze({
    peer: peerIdentity,
    get closed() { return closed; },
    get pendingCount() { return pending.size; },
    get inboundCount() { return inboundCount; },
    async request({ method, path, body = null, timeoutMs = requestTimeoutMs }) {
      assert(!closed && !socket.destroyed, "Secure peer connection is closed");
      assert(["GET", "POST"].includes(method), "Unsupported RPC method");
      assert(typeof path === "string" && path.startsWith("/") && path.length <= 512, "Invalid RPC path");
      assert(Number.isSafeInteger(timeoutMs) && timeoutMs > 0, "Invalid RPC timeout");
      assert(pending.size < maxPending, "Secure RPC pending request limit reached");
      let id;
      do { id = crypto.randomBytes(16).toString("hex"); } while (pending.has(id));
      const promise = new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          if (!pending.has(id)) return;
          pending.delete(id);
          reject(new Error("Secure RPC request timed out"));
        }, timeoutMs);
        timer.unref?.();
        pending.set(id, { resolve, reject, timer });
      });
      const handleSendFailure = error => {
        const entry = pending.get(id);
        if (entry) {
          pending.delete(id);
          clearTimeout(entry.timer);
          entry.reject(error);
        }
      };

      // Observe transmission failures without delaying
      // adoption of the response promise.
      try {
        void send({
          type: "REQUEST",
          id,
          method,
          path,
          body
        }).catch(handleSendFailure);
      } catch (error) {
        handleSendFailure(error);
      }

      return promise;
    },
    drain() {
      assert(closed, "Close RPC connection before draining");

      if (inboundCount === 0) {
        return Promise.resolve();
      }

      return new Promise(resolve => {
        drainWaiters.add(resolve);
      });
    },
    close() {
      socket.off("data", onData);
      socket.off("error", onError);
      socket.off("close", onClose);
      failAll(new Error("Secure peer connection closed by local caller"));
      socket.destroy();
    }
  });
}
