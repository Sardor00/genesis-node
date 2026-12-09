import assert from "node:assert/strict"

export const PUBLIC_ORIGIN =
  "https://reef-commit-jumping-nowhere.trycloudflare.com"

export function walletBase(value){

  const base=new URL(value)

  assert.equal(base.username,"")
  assert.equal(base.password,"")
  assert.equal(base.pathname,"/")
  assert.equal(base.search,"")
  assert.equal(base.hash,"")

  const local=
    base.protocol==="http:" &&
    base.hostname==="127.0.0.1"

  const remote=
    base.protocol==="https:"

  assert(local || remote,
    "Untrusted GENESIS endpoint")

  return base
}

export function pilotAuthorization(base){

  walletBase(base)

  return {}
}
