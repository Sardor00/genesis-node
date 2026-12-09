import assert from "node:assert/strict"

export function createBlockSyncGuard(){

  let active=false

  return async function run(task){

    assert.equal(typeof task,"function")

    if(active){

      const error=new Error(
        "Blockchain synchronization already active"
      )

      error.code="BLOCK_SYNC_BUSY"

      throw error
    }

    active=true

    try{

      return await task()

    }finally{

      active=false
    }
  }
}
