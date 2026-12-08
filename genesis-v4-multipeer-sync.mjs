import assert from "node:assert/strict"

export class GenesisMultiPeerSync {
  constructor({
    peers,
    connect,
    synchronize,
    maxPeersPerRound = 4,
    baseBackoffMs = 2000,
    maxBackoffMs = 60000,
    now = () => performance.now()
  }) {
    assert(Array.isArray(peers))
    assert(peers.length <= 64)
    assert.equal(typeof connect,"function")
    assert.equal(typeof synchronize,"function")

    assert(Number.isSafeInteger(maxPeersPerRound))
    assert(maxPeersPerRound >= 1)
    assert(maxPeersPerRound <= 64)

    assert(Number.isSafeInteger(baseBackoffMs))
    assert(baseBackoffMs >= 1000)

    assert(Number.isSafeInteger(maxBackoffMs))
    assert(maxBackoffMs >= baseBackoffMs)

    const identities = new Set()

    for (const peer of peers) {
      assert.match(peer.publicKeyHex,/^[A-F0-9]{64}$/)
      assert(!identities.has(peer.publicKeyHex))

      identities.add(peer.publicKeyHex)
    }

    this.peers = peers.map(peer=>Object.freeze({...peer}))

    this.connect = connect
    this.synchronize = synchronize
    this.now = now

    this.maxPeersPerRound = maxPeersPerRound
    this.baseBackoffMs = baseBackoffMs
    this.maxBackoffMs = maxBackoffMs

    this.cursor = 0
    this.stopped = false
    this.inFlight = null
    this.current = null
    this.closePromise = null

    this.stats = new Map(
      this.peers.map(peer=>[
        peer.publicKeyHex,
        {
          failures:0,
          successes:0,
          retryAt:0,
          lastError:null
        }
      ])
    )
  }

  runRound() {
    if (this.stopped) {
      return Promise.resolve([])
    }

    if (this.inFlight) {
      return this.inFlight
    }

    this.inFlight = Promise.resolve()
      .then(()=>this.#run())
      .finally(()=>{
        this.inFlight = null
      })

    return this.inFlight
  }

  async #run() {
    const results = []
    const count = this.peers.length

    let inspected = 0
    let attempted = 0

    while (
      !this.stopped &&
      inspected < count &&
      attempted < this.maxPeersPerRound
    ) {
      const peer = this.peers[this.cursor]

      this.cursor = (this.cursor + 1) % count
      inspected++

      const key = peer.publicKeyHex
      const stats = this.stats.get(key)

      if (this.now() < stats.retryAt) {
        continue
      }

      attempted++

      let result

      try {
        const connection = await this.connect(peer)

        let closing

        const current = {
          release:()=>{
            closing ??= Promise.resolve()
              .then(()=>connection.close())

            return closing
          }
        }

        this.current = current

        try {
          if (this.stopped) break

          result = await this.synchronize(
            connection,
            peer,
            {
              maxBlocksPerSync:32,
              maxSyncDurationMs:20000,
              maxRequestTimeoutMs:10000
            }
          )

        } finally {
          try {
            await current.release()
          } finally {
            if (this.current === current) {
              this.current = null
            }
          }
        }

        if (this.stopped) break

        stats.failures = 0
        stats.retryAt = 0
        stats.lastError = null
        stats.successes++

        results.push({
          peerKey:key,
          ok:true,
          result
        })

      } catch (error) {
        if (this.stopped) break

        stats.failures = Math.min(
          stats.failures + 1,
          31
        )

        const delay = Math.min(
          this.maxBackoffMs,
          this.baseBackoffMs *
            2 ** (stats.failures - 1)
        )

        stats.retryAt = this.now() + delay
        stats.lastError = String(
          error?.message ?? error
        )

        results.push({
          peerKey:key,
          ok:false,
          retryDelayMs:delay,
          error:stats.lastError
        })
      }
    }

    return results
  }

  getStatus() {
    return {
      stopped:this.stopped,
      synchronizing:Boolean(this.inFlight),
      peers:this.peers.map(peer=>{
        const stats = this.stats.get(
          peer.publicKeyHex
        )

        return {
          publicKeyHex:peer.publicKeyHex,
          failures:stats.failures,
          successes:stats.successes,
          retryInMs:Math.max(
            0,
            Math.ceil(stats.retryAt-this.now())
          ),
          lastError:stats.lastError
        }
      })
    }
  }

  close() {
    if (this.closePromise) {
      return this.closePromise
    }

    this.stopped = true

    const active = this.inFlight
    const current = this.current

    this.closePromise = Promise.resolve()
      .then(async()=>{
        const results = await Promise.allSettled([
          current?.release(),
          active
        ])

        for (const result of results) {
          if (result.status === "rejected") {
            throw result.reason
          }
        }
      })

    return this.closePromise
  }
}
