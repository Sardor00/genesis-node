
import {
    preparePayment,
    savePayment,
    loadPayment,
    broadcastPayment
} from "./engine/payment.mjs";

import { transactionId }
    from "./engine/genesis-v4-transaction.mjs";

import { formatGEN }
    from "./engine/network-client.mjs";

import { getAccount } from "./engine/network-client.mjs";
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

import {
  createWallet,
  unlockWallet,
  saveWallet,
  loadWallet
} from "./engine/wallet-vault.mjs";

process.umask(0o077);

const ROOT = path.resolve(
  process.env.GENESIS_WALLET_DATA_DIR ??
  fileURLToPath(new URL("./wallet-data", import.meta.url))
);

const WALLETS = path.join(ROOT, "wallets");
const BACKUPS = path.join(ROOT, "backups");
const OUTBOX = path.join(ROOT, "outbox");

function secureDirectory(directory) {
  fs.mkdirSync(directory, {
    recursive: true,
    mode: 0o700
  });

  const info = fs.lstatSync(directory);

  assert(info.isDirectory(), "Invalid wallet directory");
  assert(!info.isSymbolicLink(), "Symbolic links are forbidden");
  assert.equal(info.mode & 0o077, 0, "Unsafe directory permissions");
}

function walletPath(directory, name) {
  assert(
    typeof name === "string" &&
    /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/.test(name),
    "Invalid wallet name"
  );

  return path.join(directory, `${name}.vault.json`);
}

function readVault(directory, name) {
  const filename = walletPath(directory, name);
  const info = fs.lstatSync(filename);

  assert(info.isFile(), "Invalid wallet file");
  assert(!info.isSymbolicLink(), "Symbolic links are forbidden");
  assert.equal(info.mode & 0o077, 0, "Unsafe wallet permissions");

  return loadWallet(filename);
}

function readPassword() {
  assert(!process.stdin.isTTY, "Use the wallet.sh interface");

  const password = fs.readFileSync(0, "utf8")
    .replace(/\n$/, "");

  assert(password.length > 0, "Password required");
  assert(!password.includes("\n"), "Invalid password");
  assert(Buffer.byteLength(password, "utf8") <= 1024);

  return password;
}

async function run() {
  secureDirectory(ROOT);
  secureDirectory(WALLETS);
  secureDirectory(BACKUPS);
  secureDirectory(OUTBOX);

  const [command, name, target, amount, fee] =
    process.argv.slice(2);

  switch (command) {
    case "create": {
      const filename = walletPath(WALLETS, name);
      const password = readPassword();

      const vault = createWallet(password);

      saveWallet(filename, vault);

      console.log("WALLET CREATED");
      console.log(`Name: ${name}`);
      console.log(`Address: ${vault.address}`);
      console.log("Private key encrypted locally");
      break;
    }

    case "list": {
      const names = fs.readdirSync(WALLETS, {
        withFileTypes: true
      })
        .filter(entry =>
          entry.isFile() &&
          /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}\.vault\.json$/
            .test(entry.name)
        )
        .map(entry =>
          entry.name.replace(/\.vault\.json$/, "")
        )
        .sort();

      console.log("===== GENESIS WALLETS =====");

      if (!names.length) {
        console.log("No wallets found");
      }

      for (const wallet of names) {
        console.log(wallet);
      }

      console.log(`Total: ${names.length}`);
      break;
    }

    case "address": {
      const vault = readVault(WALLETS, name);

      console.log(`Wallet: ${name}`);
      console.log(`Address: ${vault.address}`);
      console.log("Stored address; unlock to verify ownership");
      break;
    }

    case "unlock": {
      const vault = readVault(WALLETS, name);

      unlockWallet(vault, readPassword());

      console.log("WALLET VERIFIED");
      console.log(`Address: ${vault.address}`);
      console.log("Private key successfully authenticated");
      console.log("Wallet locked after verification");
      break;
    }

    case "balance": {
      const vault = readVault(WALLETS, name);

      const account = await getAccount(vault.address);

      console.log("===== GENESIS LIVE BALANCE =====");
      console.log("Wallet:", name);
      console.log("Address:", account.address);
      console.log("Balance:", account.balanceGEN, "GEN");
      console.log("Block height:", account.height);
      console.log("Confirmed nonce:", account.confirmedNonce);
      console.log("Pending outgoing:", account.pendingNonces.length);
      console.log("Next nonce:", account.nextNonce ?? "WAIT");
      console.log("Tip hash:", account.tipHash);
      console.log("Network:", account.chainId);
      break;
    }

    case "prepare": {
      const vault = readVault(WALLETS, name);

      const privateKey = unlockWallet(
        vault,
        readPassword()
      );

      const tx = await preparePayment({
        privateKey,
        recipient: target,
        amount,
        fee
      });

      const saved = savePayment(OUTBOX, tx);

      console.log("===== SIGNED GENESIS PAYMENT =====");
      console.log("Sender:", tx.sender);
      console.log("Recipient:", tx.recipient);
      console.log("Amount:", formatGEN(tx.amountUnits), "GEN");
      console.log("Fee:", formatGEN(tx.feeUnits), "GEN");
      console.log("Nonce:", tx.nonce);
      console.log("Transaction ID:", saved.txId);
      console.log("Status: SIGNED_NOT_BROADCAST");
      console.log("Payment saved locally");
      break;
    }

    case "payment":
    case "broadcast": {
      const vault = readVault(WALLETS, name);

      assert.match(target ?? "", /^[1-9][0-9]*$/);

      const tx = loadPayment(
        OUTBOX,
        vault.address,
        Number(target)
      );

      console.log("===== SAVED GENESIS PAYMENT =====");
      console.log("Sender:", tx.sender);
      console.log("Recipient:", tx.recipient);
      console.log("Amount:", formatGEN(tx.amountUnits), "GEN");
      console.log("Fee:", formatGEN(tx.feeUnits), "GEN");
      console.log("Nonce:", tx.nonce);
      console.log("Transaction ID:", transactionId(tx));

      if (command === "broadcast") {
        const result = await broadcastPayment(tx);

        console.log("Submission status:", result.status);

        if (result.reason) {
          console.log("Reason:", result.reason);
        }

        if (result.status === "PENDING") {
          console.log("Accepted by node; awaiting confirmation");
        } else {
          console.log("Payment retained in local outbox");
          console.log("Check chain status before retrying");
          process.exitCode = 1;
        }
      }

      break;
    }

    case "backup": {
      const destination = walletPath(BACKUPS, target);
      const vault = readVault(WALLETS, name);

      unlockWallet(vault, readPassword());
      saveWallet(destination, vault);

      console.log("ENCRYPTED BACKUP CREATED");
      console.log(`Backup: ${target}`);
      console.log(`Address: ${vault.address}`);
      break;
    }

    case "restore": {
      const destination = walletPath(WALLETS, target);
      const vault = readVault(BACKUPS, name);

      unlockWallet(vault, readPassword());
      saveWallet(destination, vault);

      console.log("WALLET RESTORED");
      console.log(`Name: ${target}`);
      console.log(`Address: ${vault.address}`);
      break;
    }

    default:
      throw new Error("Unknown wallet command");
  }
}

try {
  await run();
} catch (error) {
  console.error(`WALLET ERROR: ${error.message}`);
  process.exitCode = 1;
}
