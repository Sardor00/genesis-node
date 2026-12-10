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


export function createByteBudget({
  bytesPerSecond,
  burstBytes,
  now=()=>performance.now()
}){

  assert(Number.isSafeInteger(bytesPerSecond))
  assert(bytesPerSecond>0)

  assert(Number.isSafeInteger(burstBytes))
  assert(burstBytes>0)

  let available=burstBytes
  let previous=now()

  return Object.freeze({

    take(bytes){

      assert(Number.isSafeInteger(bytes))
      assert(bytes>0)

      const current=now()

      const elapsed=Math.max(
        0,current-previous
      )

      previous=Math.max(previous,current)

      available=Math.min(
        burstBytes,
        available+elapsed*bytesPerSecond/1000
      )

      if(bytes>available)return false

      available-=bytes

      return true
    }
  })
}


export function createConnectionAttemptBudget({
  globalMax=24,
  perIpMax=6,
  windowMs=10000,
  now=()=>performance.now()
}={}){

  assert(Number.isSafeInteger(globalMax))
  assert(globalMax>=1 && globalMax<=10000)

  assert(Number.isSafeInteger(perIpMax))
  assert(perIpMax>=1 && perIpMax<=globalMax)

  assert(Number.isSafeInteger(windowMs))
  assert(windowMs>=100 && windowMs<=60000)

  let started=now()
  let used=0

  const addresses=new Map()

  return Object.freeze({

    take(address){

      if(typeof address!=="string" ||
         address.length<1 ||
         address.length>128){

        return false
      }

      const current=now()

      if(current-started>=windowMs){

        started=current
        used=0

        addresses.clear()
      }

      const count=addresses.get(address)??0

      if(count>=perIpMax)return false
      if(used>=globalMax)return false

      addresses.set(address,count+1)

      used++

      return true
    }
  })
}
