import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));

const ACTIVE = path.join(
    ROOT,
    "live-explorer-test-data",
    "active-generation.json"
);

const EXPORTER = path.join(
    ROOT,
    "export-live-explorer-data.mjs"
);

const INTERVAL = 5000;

let lastGeneration = null;
let timer = null;
let stopping = false;

function refresh() {
    if (stopping) return;

    try {
        const before = fs.readFileSync(ACTIVE, "utf8");
        const generation = JSON.parse(before).payload.generationId;

        if (before !== lastGeneration) {
            console.log(
                `[${new Date().toISOString()}] Blockchain update detected`
            );

            const result = execFileSync(
                process.execPath,
                [EXPORTER],
                {
                    cwd: ROOT,
                    encoding: "utf8",
                    timeout: 30000,
                    maxBuffer: 1024 * 1024
                }
            );

            const after = fs.readFileSync(ACTIVE, "utf8");

            if (before !== after) {
                throw new Error("Generation changed; retry required");
            }

            lastGeneration = before;

            console.log(result.trim());
            console.log("Generation:", generation);
            console.log("PASS: Explorer data refreshed");
        }
    } catch (error) {
        console.error(
            "REFRESH WARNING:",
            error.message
        );

        console.error("Retrying on next interval");
    } finally {
        if (!stopping) {
            timer = setTimeout(refresh, INTERVAL);
        }
    }
}

function shutdown() {
    stopping = true;
    clearTimeout(timer);
    console.log("Explorer refresh engine stopped");
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);

console.log("===== GENESIS LIVE EXPLORER =====");
console.log("Refresh interval: 5000 ms");
console.log("Source: isolated canonical blockchain");
console.log("Mode: read-only blockchain access");
console.log("Automatic generation detection: ENABLED");

refresh();
