import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import assert from "node:assert/strict";

const sha256 = data =>
  crypto.createHash("sha256").update(data).digest("hex");

function canonicalJson(value) {
  return JSON.stringify(value);
}


function atomicWrite(filePath, content, {
  syncParent = false
} = {}) {
  const directory = path.dirname(filePath);
  fs.mkdirSync(directory, { recursive: true });

  const temporary = path.join(
    directory,
    `.${path.basename(filePath)}.tmp-${process.pid}-${crypto.randomBytes(16).toString("hex")}`
  );

  let fd;
  let renamed = false;

  try {
    // Exclusive creation prevents overwriting another temporary file.
    fd = fs.openSync(temporary, "wx", 0o600);

    fs.writeFileSync(fd, content, "utf8");
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;

    // Atomic replacement on the same filesystem.
    fs.renameSync(temporary, filePath);
    renamed = true;

    if (syncParent) {
      const directoryFd = fs.openSync(
        directory,
        fs.constants.O_RDONLY
      );

      try {
        fs.fsyncSync(directoryFd);
      } finally {
        fs.closeSync(directoryFd);
      }
    }
  } catch (error) {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {}
    }

    if (!renamed) {
      try {
        fs.unlinkSync(temporary);
      } catch {}
    }

    throw error;
  }
}


export class GenesisStorage {
  constructor(directory = "./genesis-v4-data") {
    this.directory = path.resolve(directory);
    this.blocksDirectory = path.join(this.directory, "blocks");
    this.stateFile = path.join(this.directory, "state.json");
    this.metadataFile = path.join(this.directory, "metadata.json");
    this.deferredFile = path.join(this.directory, "deferred-blocks.json");

    fs.mkdirSync(this.blocksDirectory, { recursive: true });
  }

  saveBlock(block) {
    assert(block?.header, "Invalid block");
    assert(Number.isSafeInteger(block.header.index), "Invalid block height");

    const height = block.header.index;
    const file = path.join(
      this.blocksDirectory,
      `block-${height}.json`
    );

    assert(!fs.existsSync(file), "Block already exists");

    const serialized = canonicalJson(block);
    const record = {
      block,
      checksum: sha256(serialized)
    };

    atomicWrite(file, JSON.stringify(record, null, 2));

    return {
      height,
      checksum: record.checksum
    };
  }

  loadBlock(height) {
    assert(Number.isSafeInteger(height) && height >= 0);

    const file = path.join(
      this.blocksDirectory,
      `block-${height}.json`
    );

    assert(fs.existsSync(file), `Block ${height} not found`);

    const record = JSON.parse(fs.readFileSync(file, "utf8"));

    assert(record.block, "Stored block missing");
    assert.equal(record.block.header.index, height);

    const actualChecksum = sha256(canonicalJson(record.block));

    assert.equal(
      actualChecksum,
      record.checksum,
      "Stored block checksum mismatch"
    );

    return record.block;
  }

  saveState(state, height, blockHash) {
    assert(Number.isSafeInteger(height) && height >= 0);
    assert(/^[0-9a-f]{64}$/.test(blockHash));

    const payload = {
      height,
      blockHash,
      state
    };

    const record = {
      payload,
      checksum: sha256(canonicalJson(payload))
    };

    atomicWrite(
      this.stateFile,
      JSON.stringify(record, null, 2)
    );

    return record.checksum;
  }

  loadState() {
    assert(fs.existsSync(this.stateFile), "State file not found");

    const record = JSON.parse(
      fs.readFileSync(this.stateFile, "utf8")
    );

    assert(record.payload, "Stored state missing");

    assert.equal(
      sha256(canonicalJson(record.payload)),
      record.checksum,
      "Stored state checksum mismatch"
    );

    return record.payload;
  }

  saveMetadata(metadata) {
    const serialized = canonicalJson(metadata);

    const record = {
      metadata,
      checksum: sha256(serialized)
    };

    atomicWrite(
      this.metadataFile,
      JSON.stringify(record, null, 2)
    );
  }

  loadMetadata() {
    if (!fs.existsSync(this.metadataFile)) return null;

    const record = JSON.parse(
      fs.readFileSync(this.metadataFile, "utf8")
    );

    assert.equal(
      sha256(canonicalJson(record.metadata)),
      record.checksum,
      "Metadata checksum mismatch"
    );

    return record.metadata;
  }

  saveDeferredBlocks(blocks) {
    assert(Array.isArray(blocks), "Deferred blocks must be an array");

    const payload = { blocks };
    const record = {
      payload,
      checksum: sha256(canonicalJson(payload))
    };

    atomicWrite(
      this.deferredFile,
      JSON.stringify(record, null, 2),
      { syncParent: true }
    );

    return record.checksum;
  }

  loadDeferredBlocks() {
    if (!fs.existsSync(this.deferredFile)) return [];

    const record = JSON.parse(
      fs.readFileSync(this.deferredFile, "utf8")
    );

    assert(record.payload, "Stored deferred data missing");
    assert(Array.isArray(record.payload.blocks),
      "Stored deferred blocks must be an array");

    assert.equal(
      sha256(canonicalJson(record.payload)),
      record.checksum,
      "Deferred storage checksum mismatch"
    );

    return record.payload.blocks;
  }
}
