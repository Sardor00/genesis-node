import {setTimeout as sleep} from 'node:timers/promises';
import assert from 'node:assert/strict';

const retryCodes = new Set(['ECONNRESET','ECONNREFUSED','ETIMEDOUT','EPIPE','ENETDOWN','ENETUNREACH','EHOSTUNREACH','ECONNABORTED','ERR_STREAM_DESTROYED','ERR_SOCKET_CLOSED']);
const retryMessages = new Set(['TLS connection timeout','TLS connection closed before authentication','GENESIS peer handshake timed out','Peer closed during handshake','Secure RPC request timed out','Secure peer connection closed','Secure peer connection is closed']);
export function isRetryableNetworkError(error) {
  return retryCodes.has(error?.code) || retryMessages.has(error?.message) || error?.code === 'GENESIS_TEMPORARY_RPC';
}

// Each session performs bounded batches; all ledger validation stays in synchronizeBatch.
export async function runSyncLoop({connect, syncBatch, signal, once=false, report=()=>{}, wait=(ms)=>sleep(ms,undefined,{signal}), pollMs=30000}) {
  let delay=1000;
  while(!signal.aborted) {
    let session;
    let nextDelay=pollMs;
    try {
      session=await connect();
      if(signal.aborted) break;
      while(!signal.aborted) {
        const result=await syncBatch(session);
        assert.ok(['PARTIAL','SYNCHRONIZED','ALREADY_SYNCHRONIZED'].includes(result.status),'Unexpected synchronization result');
        report('batch',result);
        delay=1000;
        if(result.status!=='PARTIAL') {
          if(once) return result;
          break;
        }
        assert.ok(result.downloaded>0,'Synchronization made no progress');
      }
    } catch(error) {
      if(signal.aborted) break;
      if(!isRetryableNetworkError(error) || once) throw error;
      nextDelay=delay;
      delay=Math.min(delay*2,60000);
      report('retry',{message:error.message,delayMs:nextDelay});
    } finally {
      await session?.close();
    }
    if(signal.aborted) break;
    try { await wait(nextDelay); }
    catch(error) { if(!signal.aborted) throw error; }
  }
}
