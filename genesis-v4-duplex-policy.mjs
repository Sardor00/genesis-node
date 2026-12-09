import assert from "node:assert/strict"

export function createRequestBudget({
  maxRequests=192,
  windowMs=10000,
  now=()=>performance.now()
}={}){

  assert(Number.isSafeInteger(maxRequests))
  assert(maxRequests>=1 && maxRequests<=10000)

  assert(Number.isSafeInteger(windowMs))
  assert(windowMs>=100 && windowMs<=60000)

  let started=now()
  let used=0

  return {
    take(){

      const current=now()

      if(current-started>=windowMs){

        started=current
        used=0
      }

      if(used>=maxRequests)return false

      used++

      return true
    }
  }
}

export function createPublicSyncGate(){

  let active=false

  return {
    tryAcquire(){

      if(active)return null

      active=true

      let released=false

      return ()=>{

        if(released)return

        released=true
        active=false
      }
    },

    isActive:()=>active
  }
}

export function createDuplexPolicy({
  globalBudget,
  syncGate,
  maxRequests=192,
  windowMs=10000,
  now=()=>performance.now()
}){

  assert.equal(typeof globalBudget?.take,"function")
  assert.equal(typeof syncGate?.tryAcquire,"function")

  const localBudget=createRequestBudget({
    maxRequests,windowMs,now
  })

  let closed=false

  return {
    allowRequest(){

      if(closed)return false

      return localBudget.take() &&
        globalBudget.take()
    },

    tryStartSync(){

      if(closed)return null

      return syncGate.tryAcquire()
    },

    close(){

      closed=true
    }
  }
}
