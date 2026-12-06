import test from 'node:test';
import assert from 'node:assert/strict';
import {runSyncLoop,isRetryableNetworkError} from '../sync-loop.mjs';
const result=(status='SYNCHRONIZED')=>({status,downloaded:status==='PARTIAL'?16:0,height:42});
function fixture(){const c=new AbortController();let closes=0;return {c,get closes(){return closes},connect:async()=>({close(){closes++}})}}
test('one-shot completes after partial batches and closes connection',async()=>{
 const f=fixture();let n=0;
 const r=await runSyncLoop({signal:f.c.signal,connect:f.connect,once:true,syncBatch:async()=>result(++n===1?'PARTIAL':'SYNCHRONIZED')});
 assert.equal(r.status,'SYNCHRONIZED');assert.equal(n,2);assert.equal(f.closes,1);
});
test('continuous mode polls and reconnects after catchup',async()=>{
 const f=fixture();let n=0;const waits=[];
 await runSyncLoop({signal:f.c.signal,connect:f.connect,syncBatch:async()=>result('ALREADY_SYNCHRONIZED'),wait:async(ms)=>{waits.push(ms);if(++n===2)f.c.abort()}});
 assert.deepEqual(waits,[30000,30000]);assert.equal(f.closes,2);
});
test('network errors back off and retry, then reset on success',async()=>{
 const f=fixture();let n=0;const waits=[];
 await runSyncLoop({signal:f.c.signal,connect:async()=>{if(++n<=2)throw new Error('TLS connection timeout');return f.connect()},syncBatch:async()=>result(),wait:async(ms)=>{waits.push(ms);if(waits.length===3)f.c.abort()}});
 assert.deepEqual(waits,[1000,2000,30000]);assert.equal(f.closes,1);
});
test('retries are capped at one minute',async()=>{
 const c=new AbortController();const waits=[];
 await runSyncLoop({signal:c.signal,connect:async()=>{throw Object.assign(new Error('reset'),{code:'ECONNRESET'})},syncBatch:async()=>result(),wait:async(ms)=>{waits.push(ms);if(waits.length===9)c.abort()}});
 assert.deepEqual(waits,[1000,2000,4000,8000,16000,32000,60000,60000,60000]);
});
test('fork and validation errors fail closed, without retry',async()=>{
 const f=fixture();let waited=false;
 await assert.rejects(runSyncLoop({signal:f.c.signal,connect:f.connect,syncBatch:async()=>{throw Object.assign(new Error('fork'),{code:'GENESIS_FORK_CHECK_REQUIRED'})},wait:async()=>{waited=true}}),/fork/);
 assert.equal(waited,false);assert.equal(f.closes,1);assert.equal(isRetryableNetworkError(new Error('TLS certificate pin mismatch')),false);
});
test('one-shot failure returns immediately instead of retrying',async()=>{
 const f=fixture();await assert.rejects(runSyncLoop({signal:f.c.signal,connect:f.connect,once:true,syncBatch:async()=>{throw new Error('Secure RPC request timed out')}}),/timed out/);assert.equal(f.closes,1);
});
test('abort closes session and skips further batches',async()=>{
 const f=fixture();let n=0;
 await runSyncLoop({signal:f.c.signal,connect:f.connect,syncBatch:async()=>{n++;f.c.abort();return result('PARTIAL')}});assert.equal(n,1);assert.equal(f.closes,1);
});
test('partial batch with zero progress is rejected',async()=>{
 const f=fixture();await assert.rejects(runSyncLoop({signal:f.c.signal,connect:f.connect,syncBatch:async()=>({status:'PARTIAL',downloaded:0})}),/no progress/);assert.equal(f.closes,1);
});
