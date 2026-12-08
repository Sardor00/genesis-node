import http from "node:http"
import fs from "node:fs/promises"
import path from "node:path"
import os from "node:os"

const ROOT = path.join(
    os.homedir(),
    "genesis-website-public.1fpVKv"
)

const SNAPSHOT = path.join(
    os.homedir(),
    "genesis-website/data/live-blockchain.json"
)

const files = new Map([
    ["/", ["index.html", "text/html"]],
    ["/index.html", ["index.html", "text/html"]],
    ["/style.css", ["style.css", "text/css"]],
    ["/app.js", ["app.js", "text/javascript"]],
    ["/explorer.html", ["explorer.html", "text/html"]],
    ["/explorer.css", ["explorer.css", "text/css"]],
    ["/explorer.js", ["explorer.js", "text/javascript"]],
    ["/assets/logo.svg", ["assets/logo.svg", "image/svg+xml"]]
])

let activeRequests = 0
let requestCount = 0
let windowStarted = Date.now()

const server = http.createServer(async (req, res) => {
    const now = Date.now()

    if (now - windowStarted >= 1000) {
        windowStarted = now
        requestCount = 0
    }

    if (activeRequests >= 16 || requestCount >= 40) {
        res.writeHead(429, {
            "Content-Type": "text/plain",
            "Retry-After": "1",
            "Connection": "close"
        })
        return res.end("Too many requests")
    }

    activeRequests++
    requestCount++

    res.once("close", () => {
        activeRequests--
    })

    res.setHeader("X-Content-Type-Options", "nosniff")
    res.setHeader("X-Frame-Options", "DENY")
    res.setHeader("Referrer-Policy", "no-referrer")
    res.setHeader("Cache-Control", "no-store")

    function send(status, type, body) {
        res.writeHead(status, {
            "Content-Type": type
        })
        res.end(body)
    }

    if (req.method !== "GET") {
        res.setHeader("Allow", "GET")
        return send(405, "text/plain", "Method not allowed")
    }

    const route = req.url.split("?")[0]

    try {
        if (route === "/v1/health") {
            const response = await fetch(
                "http://127.0.0.1:8081/v1/health",
                {
                    signal: AbortSignal.timeout(2000),
                    redirect: "error"
                }
            )

            if (!response.ok) {
                throw new Error("Node unavailable")
            }

            const h = await response.json()

            return send(200, "application/json",
                JSON.stringify({
                    online: h.online === true,
                    chainId: h.chainId,
                    height: h.height,
                    blockCount: h.blockCount,
                    tipHash: h.tipHash,
                    cumulativeWork: h.cumulativeWork,
                    totalSupplyUnits: h.totalSupplyUnits,
                    checkedAt: h.checkedAt
                })
            )
        }

        if (route === "/data/live-blockchain.json") {
            const info = await fs.stat(SNAPSHOT)

            if (info.size > 5 * 1024 * 1024) {
                throw new Error("Snapshot size limit exceeded")
            }

            const data = await fs.readFile(SNAPSHOT)

            if (data.length > 5 * 1024 * 1024) {
                throw new Error("Snapshot size limit exceeded")
            }
            return send(200, "application/json", data)
        }

        const file = files.get(route)

        if (!file) {
            return send(404, "text/plain", "Not found")
        }

        const data = await fs.readFile(
            path.join(ROOT, file[0])
        )

        return send(200, file[1], data)

    } catch {
        return send(503, "application/json",
            JSON.stringify({
                online: false,
                error: "Service unavailable"
            })
        )
    }
})

server.requestTimeout = 5000
server.headersTimeout = 5000
server.keepAliveTimeout = 2000
server.maxConnections = 64

server.listen(8090, "127.0.0.1", () => {
    console.log("===== GENESIS PUBLIC GATEWAY =====")
    console.log("Address: http://127.0.0.1:8090")
    console.log("Mode: READ ONLY")
    console.log("Explicit route allowlist: ENABLED")
    console.log("Live blockchain snapshot: ENABLED")
    console.log("Private file access: NOT ROUTED")
    console.log("Transaction submission: NOT ROUTED")
    console.log("Mining controls: NOT ROUTED")
})
