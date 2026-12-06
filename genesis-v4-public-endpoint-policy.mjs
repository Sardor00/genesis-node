import assert from "node:assert/strict";
import net from "node:net";
import {X509Certificate} from "node:crypto";

export const PUBLIC_PEER_PORT=4002;

const prohibitedRanges=[
  ["0.0.0.0",8],
  ["10.0.0.0",8],
  ["100.64.0.0",10],
  ["127.0.0.0",8],
  ["169.254.0.0",16],
  ["172.16.0.0",12],
  ["192.0.0.0",24],
  ["192.0.2.0",24],
  ["192.88.99.0",24],
  ["192.168.0.0",16],
  ["198.18.0.0",15],
  ["198.51.100.0",24],
  ["203.0.113.0",24],
  ["224.0.0.0",4],
  ["240.0.0.0",4]
];

const blocked=new net.BlockList();

for(const [address,prefix] of prohibitedRanges){

  blocked.addSubnet(
    address,prefix,"ipv4"
  );
}

export function validatePublicIPv4(host){

  assert.equal(
    typeof host,"string",
    "Invalid endpoint host"
  );

  assert.ok(
    net.isIPv4(host),
    "Canonical IPv4 address required"
  );

  assert.equal(
    host.split(".")
      .map(Number).join("."),
    host,
    "Noncanonical IPv4 address"
  );

  assert.ok(
    !blocked.check(host,"ipv4"),
    "Prohibited IPv4 destination"
  );

  return host;
}

export function validatePublicPeerEndpoint(
  endpoint,
  {
    blockedAddresses=[],
    now=Date.now()
  }={}
){

  assert.ok(
    endpoint &&
    typeof endpoint==="object" &&
    !Array.isArray(endpoint)
  );

  const host=validatePublicIPv4(
    endpoint.host
  );

  assert.ok(
    Array.isArray(blockedAddresses) &&
    blockedAddresses.length<=256
  );

  for(const address of blockedAddresses){

    assert.ok(net.isIPv4(address));
  }

  assert.ok(
    !blockedAddresses.includes(host),
    "Locally prohibited destination"
  );

  assert.equal(
    endpoint.port,
    PUBLIC_PEER_PORT,
    "Unauthorized public peer port"
  );

  assert.equal(
    endpoint.servername,
    host,
    "TLS identity must match endpoint IP"
  );

  assert.ok(
    typeof endpoint.certificatePem==="string" &&
    Buffer.byteLength(
      endpoint.certificatePem,"utf8"
    )<=16384,
    "Invalid endpoint certificate"
  );

  const certificate=new X509Certificate(
    endpoint.certificatePem
  );

  assert.equal(
    certificate.toString().trim(),
    endpoint.certificatePem.trim(),
    "Noncanonical or multiple certificates"
  );

  assert.ok(
    Number.isSafeInteger(now) &&
    now>=0
  );

  assert.ok(
    now>=Date.parse(certificate.validFrom) &&
    now<Date.parse(certificate.validTo),
    "Endpoint certificate expired or not yet valid"
  );

  assert.equal(
    certificate.checkIP(host),
    host,
    "Certificate IP address mismatch"
  );

  return Object.freeze({
    host,
    port:PUBLIC_PEER_PORT,
    servername:host,
    certificateFingerprint:
      certificate.fingerprint256
  });
}
