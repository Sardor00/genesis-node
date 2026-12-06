import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

export class GenesisProcessLock {
  #fd = null;

  constructor(file) {
    assert.equal(typeof file, "string");
    assert(file.length > 0);

    this.file = path.resolve(file);
  }

  get acquired() {
    return this.#fd !== null;
  }

  acquire() {
    assert(!this.acquired, "Lock already acquired");

    fs.mkdirSync(path.dirname(this.file), {
      recursive: true,
      mode: 0o700
    });

    const fd = fs.openSync(
      this.file,
      fs.constants.O_CREAT |
      fs.constants.O_RDWR |
      fs.constants.O_NOFOLLOW,
      0o600
    );

    try {
      assert(
        fs.fstatSync(fd).isFile(),
        "Lock path must be a regular file"
      );

      const result = spawnSync(
        "flock",
        ["-n", "-x", "-E", "75", "3"],
        {
          stdio: ["ignore", "pipe", "pipe", fd],
          encoding: "utf8",
          timeout: 5000
        }
      );

      if (result.error) {
        throw result.error;
      }

      if (result.status === 75) {
        const error = new Error(
          "Another process owns the lock: " +
          this.file
        );

        error.code = "GENESIS_LOCK_BUSY";

        throw error;
      }

      if (result.status !== 0) {
        throw new Error(
          "Kernel lock acquisition failed: " +
          (result.stderr || result.signal ||
           result.status)
        );
      }

      this.#fd = fd;

      return true;

    } catch (error) {
      fs.closeSync(fd);
      throw error;
    }
  }

  release() {
    if (!this.acquired) return false;

    const fd = this.#fd;

    this.#fd = null;

    fs.closeSync(fd);

    return true;
  }

  close() {
    return this.release();
  }
}
