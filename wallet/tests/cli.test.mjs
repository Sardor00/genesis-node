import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(
  new URL("../cli.mjs", import.meta.url)
);

test("Complete encrypted wallet CLI lifecycle", () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "genesis-cli-test-")
  );

  const password = crypto.randomBytes(24).toString("hex");

  function run(args, secret = "") {
    return spawnSync(
      process.execPath,
      [cli, ...args],
      {
        input: secret + "\n",
        encoding: "utf8",
        timeout: 15000,
        env: {
          ...process.env,
          GENESIS_WALLET_DATA_DIR: root
        }
      }
    );
  }

  function success(result) {
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  }

  try {
    const created = success(
      run(["create", "alice"], password)
    );

    const address = created.match(
      /TGEN4[A-F0-9]{48}/
    )[0];

    console.log("PASS: CLI wallet creation");

    assert.match(
      success(run(["list"])),
      /alice/
    );

    console.log("PASS: Wallet listing");

    assert.ok(
      success(run(["address", "alice"]))
        .includes(address)
    );

    console.log("PASS: Address retrieval");

    assert.match(
      success(run(["unlock", "alice"], password)),
      /WALLET VERIFIED/
    );

    console.log("PASS: Correct password authentication");

    assert.equal(
      run(["unlock", "alice"], "wrong-password").status,
      1
    );

    console.log("PASS: Incorrect password rejection");

    assert.equal(
      run(["create", "alice"], password).status,
      1
    );

    console.log("PASS: Duplicate wallet rejection");

    assert.match(
      success(run(
        ["backup", "alice", "alice-backup"],
        password
      )),
      /ENCRYPTED BACKUP CREATED/
    );

    console.log("PASS: Encrypted backup creation");

    assert.match(
      success(run(
        ["restore", "alice-backup", "alice-restored"],
        password
      )),
      /WALLET RESTORED/
    );

    console.log("PASS: Encrypted wallet restoration");

    assert.ok(
      success(run(["unlock", "alice-restored"], password))
        .includes(address)
    );

    console.log("PASS: Restored wallet identity matches");

    assert.equal(
      run(
        ["restore", "alice-backup", "alice"],
        password
      ).status,
      1
    );

    console.log("PASS: Restore overwrite protection");

    assert.equal(
      run(["create", "../escape"], password).status,
      1
    );

    console.log("PASS: Path traversal rejection");

    for (const directory of ["wallets", "backups"]) {
      const folder = path.join(root, directory);

      assert.equal(
        fs.statSync(folder).mode & 0o777,
        0o700
      );

      for (const file of fs.readdirSync(folder)) {
        const filename = path.join(folder, file);

        assert.equal(
          fs.statSync(filename).mode & 0o777,
          0o600
        );

        const data = fs.readFileSync(filename, "utf8");

        assert(!data.includes(password));
        assert(!data.includes("PRIVATE KEY"));
      }
    }

    console.log("PASS: Restricted filesystem permissions");
    console.log("PASS: No plaintext password or PEM key in vault");
    console.log("RESULT: WALLET CLI LIFECYCLE VERIFIED");

  } finally {
    fs.rmSync(root, {
      recursive: true,
      force: true
    });
  }
});
