#!/usr/bin/env bash

set -euo pipefail
umask 077

ROOT=$(cd "$(dirname "$0")/.." && pwd)

cd "$ROOT"

DATA="${GENESIS_TESTNET_HOME:-$HOME/.genesis-testnet-v4}"

case "$DATA" in
  /*) ;;
  *)
    echo "Data directory must be absolute"
    exit 1
    ;;
esac

export DATA

MODE="${1:-help}"

for NAME in $(compgen -e)
do
  case "$NAME" in
    GENESIS_*) unset "$NAME" ;;
  esac
done

export GENESIS_PEER_DATA_DIR="$DATA/ledger"
export GENESIS_PEER_HOST="127.0.0.1"
export GENESIS_PEER_PORT="44005"

export GENESIS_TLS_KEY_FILE="$DATA/tls/local.key"
export GENESIS_TLS_CERT_FILE="$DATA/tls/local.crt"

export GENESIS_DUPLEX_MODE="connect"
export GENESIS_SYNC_INTERVAL_MS="5000"
export GENESIS_SECURE_PEER_ENDPOINTS='[]'

export GENESIS_SECURE_SYNC_PEERS=$(
node --input-type=module <<'JS'
import fs from "node:fs"
import path from "node:path"
import assert from "node:assert/strict"
import {X509Certificate} from "node:crypto"

const bootstrap=JSON.parse(
  fs.readFileSync("bootstrap/testnet.json","utf8")
)

assert.equal(bootstrap.version,1)
assert.equal(
  bootstrap.chainId,
  "GENESIS-V4-TESTNET-1"
)

assert.equal(bootstrap.endpoints.length,1)

const endpoint=bootstrap.endpoints[0]

assert.equal(endpoint.host,"45.135.180.159")
assert.equal(endpoint.port,44003)
assert.equal(endpoint.servername,endpoint.host)

assert.equal(
  endpoint.publicKeyHex,
  "9A6E659EBB7585AEB56BE4957B21A55A7E388C3D8641900DF0A94431F9664B49"
)

assert.equal(
  endpoint.caFile,"bootstrap/genesis-vps.crt"
)

endpoint.caFile=path.resolve(endpoint.caFile)

const certificate=new X509Certificate(
  fs.readFileSync(endpoint.caFile)
)

assert.equal(
  certificate.fingerprint256.replaceAll(":",""),
  "6DF68AA058CF74223F737887498A8D5167D75B9C9D4B530ED92A06FC9CDF5F80"
)

assert.equal(
  certificate.checkIP(endpoint.host),
  endpoint.host
)

assert(Date.now()>=Date.parse(certificate.validFrom))
assert(Date.now()<Date.parse(certificate.validTo))

console.log(JSON.stringify([endpoint]))
JS
)

verify(){

  node genesis-v4-validate.mjs

  node --input-type=module <<'JS'
import fs from "node:fs"
import assert from "node:assert/strict"

import {
  loadSecureConfig,
  validateConfiguredPeerTrust
} from "./genesis-v4-secure-config.mjs"

import {
  loadOrCreatePeerIdentity
} from "./genesis-v4-peer-identity.mjs"

import {
  readTrustedPeers
} from "./genesis-v4-peer-registry.mjs"

const config=loadSecureConfig({
  root:process.cwd()
})

const filename=config.dataDir+"/peer-identity.json"

assert(fs.existsSync(filename))

const identity=loadOrCreatePeerIdentity(filename)

const trusted=readTrustedPeers(
  config.dataDir+"/trusted-peers.json"
)

validateConfiguredPeerTrust(
  config,trusted,identity.publicKeyHex
)

console.log("PASS: Local peer identity")
console.log("PASS: Bootstrap configuration")
console.log("PASS: TLS configuration")
console.log("PASS: Node trust configuration")
JS
}

case "$MODE" in

  init)

    echo "===== INITIALIZE GENESIS TESTNET NODE ====="

    if [ -e "$DATA" ] || [ -L "$DATA" ]; then

      echo "Data directory already exists: $DATA"
      echo "Use start or check instead"
      exit 1

    fi

    mkdir -m 700 "$DATA"

    mkdir -m 700 "$DATA/ledger" "$DATA/tls"

    openssl req -x509 \
    -newkey ec \
    -pkeyopt ec_paramgen_curve:prime256v1 \
    -nodes -days 365 \
    -subj "/CN=GENESIS-LOCAL-NODE" \
    -addext "subjectAltName=DNS:localhost,IP:127.0.0.1" \
    -keyout "$DATA/tls/local.key" \
    -out "$DATA/tls/local.crt" \
    > "$DATA/openssl.log" 2>&1

    node --input-type=module <<'JS'
import {
  loadOrCreatePeerIdentity
} from "./genesis-v4-peer-identity.mjs"

import {
  saveTrustedPeers
} from "./genesis-v4-peer-registry.mjs"

const directory=process.env.DATA

const local=loadOrCreatePeerIdentity(
  directory+"/ledger/peer-identity.json"
)

const observer=loadOrCreatePeerIdentity(
  directory+"/observer-identity.json"
)

const endpoints=JSON.parse(
  process.env.GENESIS_SECURE_SYNC_PEERS
)

saveTrustedPeers(
  directory+"/ledger/trusted-peers.json",
  new Set([
    observer.publicKeyHex,
    ...endpoints.map(peer=>peer.publicKeyHex)
  ])
)

console.log("Peer identity:",local.publicKeyHex)
console.log("PASS: Independent credentials generated")
JS

    verify

    echo "Data directory: $DATA"
    echo "RESULT: GENESIS NODE INITIALIZED"

    ;;

  check)

    verify

    echo "RESULT: GENESIS CONFIGURATION VERIFIED"

    ;;

  start)

    verify

    if [ -n "${2:-}" ]; then

      export GENESIS_MINING_ADDRESS="$2"

      echo "Signal-triggered mining enabled"

    else

      echo "Mining disabled"

    fi

    echo "Node PID: $$"
    echo "Data directory: $DATA"

    exec node genesis-v4-secure-peer-node.mjs

    ;;

  status)

    node --input-type=module <<'JS'
import fs from "node:fs"

import {
  loadOrCreatePeerIdentity
} from "./genesis-v4-peer-identity.mjs"

import {
  connectGenesisSecurePeer
} from "./genesis-v4-secure-peer-service.mjs"

const directory=process.env.DATA

for(const filename of [
  "/ledger/peer-identity.json",
  "/observer-identity.json"
]){

  if(!fs.existsSync(directory+filename)){

    throw new Error("Initialize node first")
  }
}

const local=loadOrCreatePeerIdentity(
  directory+"/ledger/peer-identity.json"
)

const observer=loadOrCreatePeerIdentity(
  directory+"/observer-identity.json"
)

const connection=await connectGenesisSecurePeer({
  host:"127.0.0.1",
  port:44005,
  servername:"localhost",

  ca:fs.readFileSync(
    directory+"/tls/local.crt"
  ),

  publicKeyHex:local.publicKeyHex

},{
  identity:observer,

  trustedPeers:new Set([
    local.publicKeyHex
  ])
})

try{

  const status=await connection.request({
    method:"GET",
    path:"/v1/status"
  })

  console.log(JSON.stringify(status,null,2))

}finally{

  await connection.close()

}
JS

    ;;

  *)

    echo "GENESIS v0.1.5-alpha"
    echo "Usage: genesis-testnet.sh init"
    echo "       genesis-testnet.sh check"
    echo "       genesis-testnet.sh start [reward-address]"
    echo "       genesis-testnet.sh status"

    ;;

esac
