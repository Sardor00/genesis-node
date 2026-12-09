// V4 transaction construction and local Ed25519 signing.
// The private key is supplied by the caller and is never written or logged here.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import canonicalize from 'canonicalize';
import { verifyTransaction } from './genesis-v4-transaction.mjs';

const CHAIN_ID = 'GENESIS-V4-TESTNET-1';
const SIGN_PREFIX = Buffer.from('GENESIS-V4-TX-SIGN', 'ascii');
const sha256 = data => crypto.createHash('sha256').update(data).digest();

function asPrivateKey(value) {
  const key = value?.type === 'private' ? value : crypto.createPrivateKey(value);
  assert.equal(key.asymmetricKeyType, 'ed25519', 'GENESIS V4 wallets require Ed25519');
  return key;
}

export function deriveV4AddressFromPublicKey(publicKeyHex) {
  assert(/^[A-F0-9]{64}$/.test(publicKeyHex), 'Invalid Ed25519 public key');
  const payload = sha256(Buffer.from(publicKeyHex, 'hex')).subarray(0, 20).toString('hex').toUpperCase();
  const checksum = sha256(Buffer.from(`TGEN4${payload}`, 'ascii')).subarray(0, 4).toString('hex').toUpperCase();
  return `TGEN4${payload}${checksum}`;
}

export function publicKeyHexFromPrivateKey(privateKeyInput) {
  const privateKey = asPrivateKey(privateKeyInput);
  return crypto.createPublicKey(privateKey).export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex').toUpperCase();
}

export function createV4SignedTransaction({ privateKey: privateKeyInput, recipient, amountUnits, feeUnits = '0', nonce, timestamp = Date.now() }) {
  const privateKey = asPrivateKey(privateKeyInput);
  const senderPublicKey = publicKeyHexFromPrivateKey(privateKey);
  const sender = deriveV4AddressFromPublicKey(senderPublicKey);
  assert(/^TGEN4[A-F0-9]{48}$/.test(recipient), 'Invalid recipient address');
  assert(/^[1-9][0-9]*$/.test(amountUnits), 'amountUnits must be a positive canonical integer string');
  assert(/^(0|[1-9][0-9]*)$/.test(feeUnits), 'feeUnits must be a non-negative canonical integer string');
  assert(Number.isSafeInteger(nonce) && nonce > 0, 'Invalid transaction nonce');
  assert(Number.isSafeInteger(timestamp) && timestamp >= 0, 'Invalid transaction timestamp');

  const unsigned = {
    version: 4,
    chainId: CHAIN_ID,
    sender,
    senderPublicKey,
    recipient,
    amountUnits,
    feeUnits,
    nonce,
    timestamp
  };
  const canonical = canonicalize(unsigned);
  assert.equal(typeof canonical, 'string', 'JCS serialization failed');
  const payload = Buffer.concat([SIGN_PREFIX, Buffer.from([0]), Buffer.from(canonical, 'utf8')]);
  const signature = crypto.sign(null, payload, privateKey).toString('hex');
  const transaction = { ...unsigned, signature };
  verifyTransaction(transaction);
  return transaction;
}

export function nextV4Nonce(state, pendingTransactions, senderAddress) {
  assert(state && state.nonces && Array.isArray(pendingTransactions));
  let nonce = state.nonces[senderAddress] ?? 0;
  for (const tx of pendingTransactions) {
    if (tx.sender === senderAddress && tx.nonce > nonce) nonce = tx.nonce;
  }
  assert(nonce < Number.MAX_SAFE_INTEGER, 'Sender nonce exhausted');
  return nonce + 1;
}

export function submitV4Transaction({ node, mempool, privateKey, recipient, amountUnits, feeUnits = '0', timestamp = Date.now() }) {
  assert(node?.state && mempool, 'Initialized node and mempool are required');
  const senderPublicKey = publicKeyHexFromPrivateKey(privateKey);
  const sender = deriveV4AddressFromPublicKey(senderPublicKey);
  const pending = mempool.getPendingTransactions();
  const nonce = nextV4Nonce(node.state, pending, sender);
  const transaction = createV4SignedTransaction({ privateKey, recipient, amountUnits, feeUnits, nonce, timestamp });
  const result = mempool.addPendingTransaction(transaction);
  return { ...result, transaction };
}
