import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import assert from "node:assert/strict";
import { buildIndex, appendIndex, openIndex } from "./manifest-index.mjs";

const sha256 = value => crypto.createHash("sha256").update(value).digest("hex");
const json = value => JSON.stringify(value);

function fsyncDirectory(directory) {
  const fd = fs.openSync(directory, fs.constants.O_RDONLY);
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

function writeDurable(file, content, {
  onRenamed = () => {},
  syncParent = true
} = {}) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const temp = `${file}.tmp-${process.pid}-${crypto.randomBytes(6).toString("hex")}`;
  const fd = fs.openSync(temp, "wx", 0o600);
  try {
    fs.writeFileSync(fd, content);
    fs.fsyncSync(fd);
  } finally { fs.closeSync(fd); }
  fs.renameSync(temp, file);
  onRenamed();
  if (syncParent) fsyncDirectory(dir);
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function verifyRecord(record, label) {
  assert(record && typeof record === "object", `${label} record missing`);
  assert(Object.prototype.hasOwnProperty.call(record, "payload"), `${label} payload missing`);
  assert.match(record.checksum ?? "", /^[0-9a-f]{64}$/, `${label} checksum missing or malformed`);
  assert.equal(record.checksum, sha256(json(record.payload)), `${label} checksum mismatch`);
  return record.payload;
}

/**
 * Generation-based active-chain storage. A fully synced immutable generation
 * is prepared first; one checksummed active-pointer rename is the commit point.
 * Old generations are retained until an explicit later pruning policy exists.
 */
export class GenesisGenerationStorage {
  constructor(directory, { fault = () => {}, chunkedIndex = false, readOnly = false } = {}) {
    assert(typeof directory === "string" && directory.length > 0);
    assert.equal(typeof fault, "function");
    this.directory = path.resolve(directory);
    this.generationsDirectory = path.join(this.directory, "generations");
    this.objectsDirectory = path.join(this.directory, "objects");
    this.activePointerFile = path.join(this.directory, "active-generation.json");
    this.fault = fault;
    assert.equal(typeof chunkedIndex, "boolean");
    this.chunkedIndex = chunkedIndex;
    this.indexDirectory = path.join(this.directory, "index-chunks");
    assert.equal(typeof readOnly, "boolean");
    Object.defineProperty(this, "readOnly", { value: readOnly });
    assert(!readOnly || !chunkedIndex, "Read-only storage cannot enable writing");
    if (readOnly) return;
    if (chunkedIndex) fs.mkdirSync(this.indexDirectory, { recursive: true });
    fs.mkdirSync(this.generationsDirectory, { recursive: true });
    fs.mkdirSync(this.objectsDirectory, { recursive: true });
    fsyncDirectory(this.directory);
  }

  commitGeneration({ blocks, state, metadata, cumulativeWork, expectedActive = null }) {
    assert(!this.readOnly, "Read-only storage");
    assert(Array.isArray(blocks) && blocks.length >= 1, "Complete chain including genesis required");
    assert(state && typeof state === "object", "State is required");
    assert(metadata && typeof metadata === "object", "Metadata is required");
    assert(typeof cumulativeWork === "bigint" && cumulativeWork >= 0n, "Cumulative work must be non-negative BigInt");

    const height = blocks.length - 1;
    const tip = blocks[height];
    assert.equal(tip?.header?.index, height, "Tip height mismatch");
    assert.match(tip?.blockHash ?? "", /^[0-9a-f]{64}$/);

    // The append path validates the current pointer and metadata before
    // consensus execution, then checks historical objects exactly once here.
    // Generic commits (including reorganizations) keep their existing path.
    let previous = null;
    let priorIndex = null;
    if (fs.existsSync(this.activePointerFile)) {
      const pointer = verifyRecord(readJson(this.activePointerFile), "Active pointer");
      assert(pointer.format === 1 || pointer.format === 2, "Unknown pointer format");
      assert(this.chunkedIndex || pointer.format === 1,
        "Chunked ledger requires explicit chunkedIndex writer mode");
      if (pointer.format === 2) {
        const active = this.#readActiveManifest();
        if (expectedActive !== null) {
          priorIndex = active.index;
          assert.equal(active.pointer.generationId, expectedActive.generationId,
            "Stale active generation before append");
        }
      }
    }
    if (expectedActive !== null) {
      previous = this.loadActiveGenerationSummary();
      assert.deepEqual(previous, expectedActive, "Stale active generation before append");
      assert.equal(height, previous.height + 1, "Append must extend exactly one block");
      assert.equal(tip.header.previousHash, previous.tipHash, "Append parent mismatch");
    }

    const generationId = `${Date.now()}-${process.pid}-${crypto.randomBytes(8).toString("hex")}`;
    const staging = path.join(this.generationsDirectory, `.staging-${generationId}`);
    const finalDirectory = path.join(this.generationsDirectory, generationId);
    fs.mkdirSync(staging, { recursive: true, mode: 0o700 });
    let pointerRenamed = false;
    let pointerSynced = false;

    try {
      this.fault("staging-created");
      const blockEntries = [];
      for (let i = 0; i < blocks.length; i++) {
        assert.equal(blocks[i]?.header?.index, i, `Non-contiguous block at ${i}`);
        const payload = blocks[i];
        const blockHash = payload?.blockHash;
        assert.match(blockHash ?? "", /^[0-9a-f]{64}$/, `Invalid block hash at ${i}`);
        const checksum = sha256(json(payload));
        const objectFile = path.join(this.objectsDirectory, `${blockHash}.json`);
        const historical = previous !== null && i < previous.blockEntries.length;
        if (historical) {
          const entry = previous.blockEntries[i];
          assert.equal(blockHash, entry.blockHash, `Historical block hash mismatch at ${i}`);
          assert.equal(checksum, entry.checksum, `Historical block checksum mismatch at ${i}`);
          assert(fs.existsSync(objectFile), `Missing historical block object at ${i}`);
        }
        if (fs.existsSync(objectFile)) {
          const record = readJson(objectFile);
          const existing = verifyRecord(record, `Block object ${i}`);
          if (historical) assert.equal(record.checksum, previous.blockEntries[i].checksum,
            `Historical object checksum mismatch at ${i}`);
          assert.deepEqual(existing, payload, `Conflicting block object at height ${i}`);
        } else {
          writeDurable(objectFile, json({ payload, checksum }));
        }
        blockEntries.push({ height: i, blockHash, checksum });
      }
      this.fault("blocks-written");

      // All three unpublished files are individually fsynced. Their rename
      // entries become durable together at the staging directory barrier below.
      const statePayload = { height, blockHash: tip.blockHash, state };
      writeDurable(path.join(staging, "state.json"), json({ payload: statePayload, checksum: sha256(json(statePayload)) }), { syncParent: false });
      this.fault("state-written");

      const metadataPayload = {
        ...metadata,
        height,
        blockHash: tip.blockHash,
        cumulativeWork: cumulativeWork.toString()
      };
      writeDurable(path.join(staging, "metadata.json"), json({ payload: metadataPayload, checksum: sha256(json(metadataPayload)) }), { syncParent: false });
      this.fault("metadata-written");

      let indexFields = { blockEntries };
      if (this.chunkedIndex) {
        const next = priorIndex
          ? appendIndex(priorIndex, blockEntries.at(-1))
          : buildIndex(blockEntries);
        const chunks = priorIndex ? [next.chunk] : next.chunks;
        for (const chunk of chunks) {
          const file = path.join(this.indexDirectory, `${chunk.checksum}.json`);
          if (fs.existsSync(file)) {
            assert.deepEqual(readJson(file), chunk, "Conflicting index chunk");
          } else {
            writeDurable(file, json(chunk));
          }
        }
        // Even reused objects must have a durable directory entry before publication.
        fsyncDirectory(this.indexDirectory);
        this.fault("index-chunks-synced");
        indexFields = { indexRoot: next.index.root };
      }
      const manifest = {
        format: this.chunkedIndex ? 2 : 1,
        generationId,
        blockCount: blocks.length,
        height,
        tipHash: tip.blockHash,
        cumulativeWork: cumulativeWork.toString(),
        ...indexFields,
        stateChecksum: sha256(json(statePayload)),
        metadataChecksum: sha256(json(metadataPayload))
      };
      writeDurable(path.join(staging, "manifest.json"), json({ payload: manifest, checksum: sha256(json(manifest)) }), { syncParent: false });
      fsyncDirectory(staging);
      this.fault("generation-synced");

      fs.renameSync(staging, finalDirectory);
      fsyncDirectory(this.generationsDirectory);
      this.fault("generation-published");

      let previousGenerationId = null;
      if (fs.existsSync(this.activePointerFile)) {
        try {
          previousGenerationId = verifyRecord(readJson(this.activePointerFile), "Previous active pointer").generationId;
        } catch {
          // The new pointer below remains the only commit authority.
        }
      }
      const pointerPayload = {
        format: manifest.format,
        generationId,
        manifestChecksum: sha256(json(manifest))
      };
      writeDurable(
        this.activePointerFile,
        json({
          payload: pointerPayload,
          checksum: sha256(json(pointerPayload))
        }),
        {
          onRenamed: () => {
            pointerRenamed = true;
          }
        }
      );

      pointerSynced = true;

      this.fault("active-pointer-committed");
      // The active pointer is already committed.
      // Optional cleanup must not turn a successful
      // durable commit into a reported failure.
      try {
        this.pruneGenerations(
          new Set(
            [generationId, previousGenerationId]
              .filter(Boolean)
          )
        );

        this.pruneBlockObjects();

      } catch (error) {
        process.emitWarning(
          "GENESIS post-commit cleanup failed: " +
          error.message,
          { code: "GENESIS_PRUNING_FAILED" }
        );
      }

      return { generationId, height, tipHash: tip.blockHash, cumulativeWork };
    } catch (error) {
      // Never remove a generation after the active pointer may have committed.
      // Before publication, only the private staging directory is disposable.
      if (pointerRenamed) {
        const uncertain = new Error(
          pointerSynced
            ? "Failure after durable pointer commitment"
            : "Active pointer replaced but durability is uncertain",
          { cause: error }
        );

        uncertain.code = "GENESIS_COMMIT_UNCERTAIN";
        uncertain.generationId = generationId;
        uncertain.pointerSynced = pointerSynced;

        throw uncertain;
      }

      if (fs.existsSync(staging)) {
        try {
          fs.rmSync(staging, {
            recursive: true,
            force: true
          });
        } catch (cleanupError) {
          process.emitWarning(
            "Failed staging cleanup: " +
            cleanupError.message,
            { code: "GENESIS_STAGING_CLEANUP_FAILED" }
          );
        }
      }

      throw error;
    }
  }

  synchronizeActivePointer() {
    assert(!this.readOnly, "Read-only storage");
    const fd = fs.openSync(
      this.activePointerFile,
      fs.constants.O_RDONLY
    );

    try {
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }

    fsyncDirectory(this.directory);
  }

  loadActiveGeneration() {
    return this.#loadActiveGeneration(true);
  }

  // This method does NOT verify block object files. It is a preflight only.
  // commitGeneration(expectedActive) checks every historical object before publishing.
  loadActiveGenerationSummary() {
    return this.#loadActiveGeneration(false);
  }

  #manifestEntries(manifest) {
    assert(manifest.format === 1 || manifest.format === 2, "Unknown manifest format");
    assert(Number.isSafeInteger(manifest.height) && manifest.height >= 0);
    assert.equal(manifest.blockCount, manifest.height + 1);
    assert.match(manifest.tipHash, /^[0-9a-f]{64}$/);
    assert.match(manifest.cumulativeWork, /^(0|[1-9][0-9]*)$/);
    let entries, index = null;
    if (manifest.format === 1) {
      assert(!Object.hasOwn(manifest, "indexRoot"));
      entries = manifest.blockEntries;
      assert(Array.isArray(entries));
    } else {
      assert(!Object.hasOwn(manifest, "blockEntries"));
      const opened = openIndex(manifest.indexRoot, ref =>
        readJson(path.join(this.indexDirectory, `${ref}.json`)));
      entries = opened.entries;
      index = opened.index;
    }
    assert.equal(entries.length, manifest.blockCount);
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      assert.equal(entry?.height, i, `Manifest height mismatch at ${i}`);
      assert.match(entry?.blockHash ?? "", /^[0-9a-f]{64}$/);
      assert.match(entry?.checksum ?? "", /^[0-9a-f]{64}$/);
    }
    assert.equal(entries.at(-1).blockHash, manifest.tipHash, "Generation tip mismatch");
    return { entries, index };
  }

  #readActiveManifest() {
    assert(fs.existsSync(this.activePointerFile), "No generation has been committed");
    const pointer = verifyRecord(readJson(this.activePointerFile), "Active pointer");
    assert(pointer.format === 1 || pointer.format === 2, "Unknown pointer format");
    assert.match(pointer.generationId, /^[0-9]+-[0-9]+-[0-9a-f]+$/);
    const generationDirectory = path.join(this.generationsDirectory, pointer.generationId);
    const record = readJson(path.join(generationDirectory, "manifest.json"));
    const manifest = verifyRecord(record, "Generation manifest");
    assert.equal(record.checksum, pointer.manifestChecksum, "Active pointer does not match manifest");
    assert.equal(manifest.generationId, pointer.generationId);
    assert.equal(manifest.format, pointer.format);
    return { pointer, generationDirectory, manifest, ...this.#manifestEntries(manifest) };
  }

  #loadActiveGeneration(readBlocks) {
    const {pointer, generationDirectory, manifest, entries} = this.#readActiveManifest();
    const blocks = [];
    for (let i = 0; i < manifest.blockCount; i++) {
      const entry = entries[i];
      assert.equal(entry?.height, i, `Manifest height mismatch at ${i}`);
      assert.match(entry?.blockHash ?? "", /^[0-9a-f]{64}$/, `Manifest hash invalid at ${i}`);
      assert.match(entry?.checksum ?? "", /^[0-9a-f]{64}$/, `Manifest checksum invalid at ${i}`);
      if (!readBlocks) continue;
      const record = readJson(path.join(this.objectsDirectory, `${entry.blockHash}.json`));
      const block = verifyRecord(record, `Block ${i}`);
      assert.equal(record.checksum, entry.checksum, `Manifest block checksum mismatch at ${i}`);
      assert.equal(block?.header?.index, i);
      assert.equal(block?.blockHash, entry.blockHash);
      blocks.push(block);
    }
    assert.equal(entries.at(-1).blockHash, manifest.tipHash, "Generation tip mismatch");
    if (readBlocks) assert.equal(blocks.at(-1).blockHash, manifest.tipHash, "Generation tip mismatch");

    const stateRecord = readJson(path.join(generationDirectory, "state.json"));
    const statePayload = verifyRecord(stateRecord, "State");
    assert.equal(stateRecord.checksum, manifest.stateChecksum);
    assert.equal(statePayload.height, manifest.height);
    assert.equal(statePayload.blockHash, manifest.tipHash);

    const metadataRecord = readJson(path.join(generationDirectory, "metadata.json"));
    const metadata = verifyRecord(metadataRecord, "Metadata");
    assert.equal(metadataRecord.checksum, manifest.metadataChecksum);
    assert.equal(metadata.height, manifest.height);
    assert.equal(metadata.blockHash, manifest.tipHash);
    assert.equal(metadata.cumulativeWork, manifest.cumulativeWork);

    return {
      generationId: pointer.generationId,
      ...(readBlocks ? { blocks } : { blockEntries: entries }),
      state: statePayload.state,
      metadata,
      height: manifest.height,
      tipHash: manifest.tipHash,
      cumulativeWork: BigInt(manifest.cumulativeWork)
    };
  }

  pruneGenerations(retain = new Set()) {
    assert(!this.readOnly, "Read-only storage");
    assert(retain instanceof Set, "Retained generations must be a Set");
    const removed = [];
    for (const name of fs.readdirSync(this.generationsDirectory)) {
      if (name.startsWith(".staging-") || retain.has(name)) continue;
      if (!/^[0-9]+-[0-9]+-[0-9a-f]+$/.test(name)) continue;
      fs.rmSync(path.join(this.generationsDirectory, name), { recursive: true, force: true });
      removed.push(name);
    }
    if (removed.length) fsyncDirectory(this.generationsDirectory);
    return removed;
  }

  pruneBlockObjects() {
    assert(!this.readOnly, "Read-only storage");
    const referenced = new Set();
    try {
      for (const name of fs.readdirSync(this.generationsDirectory)) {
        if (!/^[0-9]+-[0-9]+-[0-9a-f]+$/.test(name)) continue;
        const manifestRecord = readJson(path.join(this.generationsDirectory, name, "manifest.json"));
        const manifest = verifyRecord(manifestRecord, `Manifest ${name}`);
        assert.equal(manifest.generationId, name);
        for (const entry of this.#manifestEntries(manifest).entries) referenced.add(entry.blockHash);
      }
    } catch {
      // A failed optional garbage collection must never invalidate a committed chain.
      return [];
    }
    const removed = [];
    for (const name of fs.readdirSync(this.objectsDirectory)) {
      const match = name.match(/^([0-9a-f]{64})\.json$/);
      if (!match || referenced.has(match[1])) continue;
      fs.rmSync(path.join(this.objectsDirectory, name), { force: true });
      removed.push(name);
    }
    if (removed.length) fsyncDirectory(this.objectsDirectory);
    return removed;
  }

  // Requires exclusive ledger ownership, no concurrent writers or readers
  // holding obsolete generations. Never call against an uncoordinated live node.
  // A complete mark phase must succeed before any deletion begins.
  pruneIndexChunks() {
    assert(!this.readOnly, "Read-only storage");
    const referenced = new Set();
    let pointerBefore;
    let names;
    try {
      pointerBefore = fs.readFileSync(this.activePointerFile, "utf8");
      const active = this.#readActiveManifest();
      names = fs.readdirSync(this.generationsDirectory).sort();
      assert(names.includes(active.pointer.generationId), "Active generation missing");
      assert(!names.some(name => name.startsWith(".staging-")),
        "Incomplete staging present; recover before pruning");
      for (const name of names) {
        if (!/^[0-9]+-[0-9]+-[0-9a-f]+$/.test(name)) continue;
        const record = readJson(path.join(this.generationsDirectory, name, "manifest.json"));
        const manifest = verifyRecord(record, `Manifest ${name}`);
        assert.equal(manifest.generationId, name);
        this.#manifestEntries(manifest);
        if (manifest.format === 2) {
          for (const ref of manifest.indexRoot.payload.chunks) referenced.add(ref);
        }
      }
      assert.equal(fs.readFileSync(this.activePointerFile, "utf8"), pointerBefore);
      assert.deepEqual(fs.readdirSync(this.generationsDirectory).sort(), names);
      // Make the current authority and generation directory durable before sweep.
      this.synchronizeActivePointer();
      fsyncDirectory(this.generationsDirectory);
      assert.equal(fs.readFileSync(this.activePointerFile, "utf8"), pointerBefore);
      assert.deepEqual(fs.readdirSync(this.generationsDirectory).sort(), names);
    } catch (error) {
      return { status: "DEFERRED", removed: [], reason: error.message };
    }
    if (!fs.existsSync(this.indexDirectory)) return { status: "COMPLETE", removed: [], referenced: referenced.size };
    const removed = [];
    try {
      for (const name of fs.readdirSync(this.indexDirectory).sort()) {
        const match = name.match(/^([0-9a-f]{64})\.json$/);
        if (!match || referenced.has(match[1])) continue;
        fs.unlinkSync(path.join(this.indexDirectory, name));
        removed.push(name);
      }
      if (removed.length) fsyncDirectory(this.indexDirectory);
      return { status: "COMPLETE", removed, referenced: referenced.size };
    } catch (error) {
      // A partially completed sweep only removes unreferenced files. Retry under ownership.
      return { status: "DEFERRED", removed, reason: error.message };
    }
  }

  discardIncompleteStaging() {
    assert(!this.readOnly, "Read-only storage");
    const removed = [];
    for (const name of fs.readdirSync(this.generationsDirectory)) {
      if (!name.startsWith(".staging-")) continue;
      fs.rmSync(path.join(this.generationsDirectory, name), { recursive: true, force: true });
      removed.push(name);
    }
    if (removed.length) fsyncDirectory(this.generationsDirectory);
    return removed;
  }
}
