import assert from "node:assert/strict";
import {X509Certificate} from "node:crypto";

import {
  connectSecurePeer,
  genesisPeerId,
  MONETARY_FINGERPRINT,
  CONSENSUS_FINGERPRINT
} from "./genesis-v4-secure-peer-transport.mjs";

import {
  validatePublicPeerEndpoint
} from "./genesis-v4-public-endpoint-policy.mjs";

export function validatePeerDescriptor(
  descriptor,
  {
    now=Date.now(),
    networkMode="lab",
    blockedAddresses=[]
  }={}
) {

  assert.ok(Number.isSafeInteger(now));

  assert.ok(
    descriptor &&
    typeof descriptor==="object" &&
    !Array.isArray(descriptor)
  );

  assert.deepEqual(
    Object.keys(descriptor).sort(),
    [
      "version",
      "chainId",
      "monetaryFingerprint",
      "consensusFingerprint",
      "host",
      "port",
      "servername",
      "publicKeyHex",
      "peerId",
      "certificatePem"
    ].sort()
  );

  assert.equal(descriptor.version,4);

  assert.equal(
    descriptor.chainId,
    "GENESIS-V4-TESTNET-1"
  );

  assert.equal(
    descriptor.monetaryFingerprint,
    MONETARY_FINGERPRINT
  );

  assert.equal(
    descriptor.consensusFingerprint,
    CONSENSUS_FINGERPRINT
  );

  assert.ok(
    networkMode==="lab" ||
    networkMode==="public",
    "Invalid network mode"
  );

  if(networkMode==="lab"){

    assert.equal(
      descriptor.host,"127.0.0.1",
      "Only laboratory connections permitted"
    );

    assert.equal(
      descriptor.servername,"localhost"
    );

  }else{

    validatePublicPeerEndpoint(
      descriptor,
      {now,blockedAddresses}
    );
  }

  assert.ok(
    Number.isInteger(descriptor.port) &&
    descriptor.port>=1 &&
    descriptor.port<=65535
  );

  assert.match(
    descriptor.publicKeyHex,
    /^[A-F0-9]{64}$/
  );

  assert.equal(
    descriptor.peerId,
    genesisPeerId(descriptor.publicKeyHex)
  );

  assert.equal(
    typeof descriptor.certificatePem,
    "string"
  );

  assert.ok(
    Buffer.byteLength(
      descriptor.certificatePem,"utf8"
    )<=16384
  );

  const certificate=new X509Certificate(
    descriptor.certificatePem
  );

  assert.equal(
    certificate.toString().trim(),
    descriptor.certificatePem.trim(),
    "Expected one canonical PEM certificate"
  );



  assert.ok(
    Date.parse(certificate.validFrom)<=now,
    "Certificate is not yet valid"
  );

  assert.ok(
    Date.parse(certificate.validTo)>now,
    "Certificate expired"
  );

  return Object.freeze({
    ...descriptor,
    certificateFingerprint:
      certificate.fingerprint256
  });
}

export async function connectDiscoveredPeer(
  descriptor,
  {
    identity,
    handshakeTimeoutMs=3000,
    networkMode="lab",
    blockedAddresses=[]
  }={}
) {

  const endpoint=validatePeerDescriptor(
    descriptor,
    {networkMode,blockedAddresses}
  );

  assert.notEqual(
    endpoint.publicKeyHex,
    identity.publicKeyHex,
    "Self-connection forbidden"
  );

  // Temporary identity pin.
  // Does not modify any persistent registry.

  const sessionIdentityPin=new Set([
    endpoint.publicKeyHex
  ]);

  const session=await connectSecurePeer({
    host:endpoint.host,
    port:endpoint.port,
    servername:endpoint.servername,
    ca:endpoint.certificatePem,
    identity,
    trustedPeers:sessionIdentityPin,
    handshakeTimeoutMs,

    ...(networkMode==="public"?{
      expectedRemoteAddress:endpoint.host,
      expectedCertificatePem:
        endpoint.certificatePem
    }:{})
  });

  try {

    assert.equal(
      session.socket.authorized,true
    );

    assert.equal(
      session.socket.getProtocol(),
      "TLSv1.3"
    );

    assert.equal(
      session.peer.peerPublicKeyHex,
      endpoint.publicKeyHex
    );

    assert.equal(
      session.peer.peerId,
      endpoint.peerId
    );

    const advertised=new X509Certificate(
      endpoint.certificatePem
    );

    const actual=new X509Certificate(
      session.socket.getPeerCertificate().raw
    );

    assert.ok(
      actual.raw.equals(advertised.raw),
      "TLS certificate pin mismatch"
    );

    return session;

  } catch(error) {

    session.socket.destroy();

    throw error;
  }
}
