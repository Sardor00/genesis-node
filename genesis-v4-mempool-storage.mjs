import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import assert from "node:assert/strict";
import { GenesisProcessLock } from "./genesis-v4-process-lock.mjs";
import canonicalizeJCS from "canonicalize";

const CHAIN_ID = "GENESIS-V4-TESTNET-1";
const VERSION = 2;

function validateAcknowledgement(value) {
  assert(
    value === null ||
    (
      typeof value === "string" &&
      /^[0-9]+-[0-9]+-[0-9a-f]+$/.test(value)
    ),
    "Invalid recovery acknowledgement"
  );
}

const sha256 = value =>
  crypto.createHash("sha256").update(value).digest("hex");

function canonical(value) {
  const result = canonicalizeJCS(value);
  assert.equal(typeof result, "string", "Canonical JSON failed");
  return result;
}

function fsyncDirectory(directory) {
  const fd = fs.openSync(directory, fs.constants.O_RDONLY);
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function atomicWrite(file, content) {
  const directory = path.dirname(file);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });

  const temporary = path.join(
    directory,
    `.${path.basename(file)}.tmp-${process.pid}-${crypto.randomBytes(12).toString("hex")}`
  );

  let fd;
  let renamed = false;

  try {
    fd = fs.openSync(temporary, "wx", 0o600);
    fs.writeFileSync(fd, content, "utf8");
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;

    fs.renameSync(temporary, file);
    renamed = true;
    fsyncDirectory(directory);
  } catch (error) {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
    if (!renamed) {
      try { fs.unlinkSync(temporary); } catch {}
      throw error;
    }

    const uncertain = new Error(
      "Mempool file replaced but durability is uncertain",
      { cause: error }
    );

    uncertain.code = "GENESIS_MEMPOOL_COMMIT_UNCERTAIN";

    throw uncertain;
  }
}

export class GenesisMempoolStorage {
  constructor(file, { maxBytes = 64 * 1024 * 1024 } = {}) {
    assert.equal(typeof file, "string");
    assert(file.length > 0, "Mempool storage path is required");
    assert(Number.isSafeInteger(maxBytes) && maxBytes > 0);

    this.file = path.resolve(file);
    this.lockFile = `${this.file}.lock`;
    this.maxFileBytes = maxBytes + 1024 * 1024;
    this.processLock = new GenesisProcessLock(
      `${this.file}.kernel.lock`
    );
  }

  acquireLock() {
    this.processLock.acquire();

    try {
      assert(
        !fs.existsSync(this.lockFile),
        "Legacy mempool lock exists; verify old node is stopped before migration"
      );
    } catch (error) {
      this.processLock.release();
      throw error;
    }
  }

  load() {
    return this.loadRecord().entries;
  }

  loadRecord() {
    assert(this.processLock.acquired, "Acquire mempool lock before loading");

    if (!fs.existsSync(this.file)) {
      return {
        entries: [],
        acknowledgedGeneration: null
      };
    }

    let raw;

    try {
      const stat = fs.statSync(this.file);
      assert(stat.isFile(), "Mempool storage path is not a regular file");
      assert(stat.size <= this.maxFileBytes, "Mempool file exceeds size limit");
      raw = fs.readFileSync(this.file, "utf8");
    } catch (error) {
      if (error.code === "ENOENT") {
        return {
          entries: [],
          acknowledgedGeneration: null
        };
      }
      throw error;
    }

    try {
      const record = JSON.parse(raw);
      assert(record && typeof record === "object", "Invalid mempool record");
      assert(
        record.version === 1 ||
        record.version === VERSION,
        "Unsupported mempool version"
      );
      assert.equal(record.chainId, CHAIN_ID, "Mempool chain ID mismatch");
      assert(Array.isArray(record.entries), "Mempool entries missing");
      assert(record.entries.length <= 10_000, "Too many stored mempool entries");
      assert.match(record.checksum ?? "", /^[0-9a-f]{64}$/, "Invalid mempool checksum");

      const payload = {
        version: record.version,
        chainId: record.chainId,
        entries: record.entries,
        ...(record.version === 2
          ? {
              acknowledgedGeneration:
                record.acknowledgedGeneration
            }
          : {})
      };

      const acknowledgedGeneration =
        record.version === 2
          ? record.acknowledgedGeneration
          : null;

      validateAcknowledgement(
        acknowledgedGeneration
      );

      assert.equal(
        record.checksum,
        sha256(canonical(payload)),
        "Mempool checksum mismatch"
      );

      for (const entry of record.entries) {
        assert(entry && typeof entry === "object", "Invalid stored entry");
        assert(entry.tx && typeof entry.tx === "object", "Stored transaction missing");
        assert(
          Number.isSafeInteger(entry.admittedAt) && entry.admittedAt >= 0,
          "Invalid stored admission time"
        );
      }

      return {
        entries: record.entries,
        acknowledgedGeneration
      };
    } catch (error) {
      const quarantine =
        `${this.file}.corrupt-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;

      try {
        fs.renameSync(this.file, quarantine);
        fsyncDirectory(path.dirname(this.file));
      } catch (renameError) {
        throw new Error(
          `Mempool file is corrupt and could not be quarantined: ${renameError.message}`,
          { cause: error }
        );
      }

      return {
        entries: [],
        acknowledgedGeneration: null
      };
    }
  }

  save(entries, acknowledgedGeneration = null) {
    assert(this.processLock.acquired, "Acquire mempool lock before saving");
    assert(Array.isArray(entries), "Mempool entries must be an array");

    const payload = {
      version: VERSION,
      chainId: CHAIN_ID,
      entries,
      acknowledgedGeneration
    };

    validateAcknowledgement(
      acknowledgedGeneration
    );

    assert(
      entries.length <= 10_000,
      "Too many mempool entries"
    );

    const record = {
      ...payload,
      checksum: sha256(canonical(payload))
    };

    const content = canonical(record);

    assert(
      Buffer.byteLength(content, "utf8") <= this.maxFileBytes,
      "Serialized mempool exceeds storage size limit"
    );

    atomicWrite(this.file, content);
  }

  close() {
    this.processLock.release();
  }
}
