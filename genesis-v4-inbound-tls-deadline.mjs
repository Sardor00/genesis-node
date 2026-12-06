import assert from "node:assert/strict";

function connectionKey(socket){

  return JSON.stringify([
    socket.remoteAddress,
    socket.remotePort,
    socket.localAddress,
    socket.localPort
  ]);
}

export class GenesisInboundTlsDeadline {

  constructor(timeoutMs){

    assert.ok(
      Number.isSafeInteger(timeoutMs) &&
      timeoutMs>=500 &&
      timeoutMs<=3000
    );

    this.timeoutMs=timeoutMs;

    this.pending=new Map();

    this.expired=0;
  }

  begin(socket){

    const key=connectionKey(socket);

    if(this.pending.has(key)){

      socket.destroy();

      return false;
    }

    let timer;

    const cleanup=()=>{

      clearTimeout(timer);

      socket.off("close",cleanup);

      if(
        this.pending.get(key)?.socket===
          socket
      ){

        this.pending.delete(key);
      }
    };

    timer=setTimeout(()=>{

      cleanup();

      this.expired++;

      socket.destroy();

    },this.timeoutMs);

    this.pending.set(key,{
      socket,cleanup
    });

    socket.once("close",cleanup);

    return true;
  }

  complete(socket){

    const entry=this.pending.get(
      connectionKey(socket)
    );

    if(!entry) return false;

    entry.cleanup();

    return true;
  }

  snapshot(){

    return {
      pending:this.pending.size,
      expired:this.expired,
      timeoutMs:this.timeoutMs
    };
  }
}
