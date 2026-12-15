import { readFileSync, writeFileSync } from "node:fs"
import { CODE_TO_EDGE_KIND, type EdgeKind } from "../types.js"

const MAGIC = "BRCSR001"
const HEADER_BYTES = 24

export interface CsrEdgeInput {
  srcSymbolId: number
  dstSymbolId: number
  edgeKindCode: number
}

export interface BfsReach {
  visitedSymbols: Map<number, { parentSymbol: number; edgeKindCode: number; distance: number }>
}

export class CsrGraph {
  readonly generation: number
  readonly maxSymbolId: number
  readonly edgeCount: number
  readonly fileCount: number
  readonly revOffsets: Uint32Array
  readonly revTargets: Uint32Array
  readonly revEdgeKinds: Uint8Array
  readonly symbolToFile: Uint32Array

  constructor(
    generation: number,
    maxSymbolId: number,
    edgeCount: number,
    fileCount: number,
    revOffsets: Uint32Array,
    revTargets: Uint32Array,
    revEdgeKinds: Uint8Array,
    symbolToFile: Uint32Array,
  ) {
    this.generation = generation
    this.maxSymbolId = maxSymbolId
    this.edgeCount = edgeCount
    this.fileCount = fileCount
    this.revOffsets = revOffsets
    this.revTargets = revTargets
    this.revEdgeKinds = revEdgeKinds
    this.symbolToFile = symbolToFile
  }

  static buildFromEdges(
    generation: number,
    maxSymbolId: number,
    fileCount: number,
    symbolToFileMap: Map<number, number>,
    edges: CsrEdgeInput[],
  ): CsrGraph {
    const counts = new Uint32Array(maxSymbolId + 1)
    for (const e of edges) {
      if (e.dstSymbolId > 0 && e.dstSymbolId <= maxSymbolId && e.srcSymbolId > 0 && e.srcSymbolId <= maxSymbolId) {
        counts[e.dstSymbolId]++
      }
    }

    const revOffsets = new Uint32Array(maxSymbolId + 2)
    for (let i = 1; i <= maxSymbolId; i++) {
      revOffsets[i + 1] = revOffsets[i] + counts[i]
    }
    // Note: revOffsets[i]..revOffsets[i+1] stores incoming edges for symbol i, so size maxSymbolId+2:
    // Fix indexing: for node i in [0..maxSymbolId], start=revOffsets[i], end=revOffsets[i+1]
    // Wait: revOffsets[0] = 0, revOffsets[1] = 0, revOffsets[2] = counts[1], ...
    revOffsets.fill(0)
    for (let i = 1; i <= maxSymbolId; i++) {
      revOffsets[i + 1] = revOffsets[i] + counts[i]
    }
    // Wait: counts[0] is 0, so revOffsets[0]=0, revOffsets[1]=0, revOffsets[2]=counts[1], ..., revOffsets[maxSymbolId+1]=totalEdges.
    // Then for symbol i (1..maxSymbolId): start = revOffsets[i], end = revOffsets[i+1]! Let's verify:
    // If i=1: revOffsets[1]=0, revOffsets[2]=counts[1]. Correct!

    const totalEdges = revOffsets[maxSymbolId + 1]
    const revTargets = new Uint32Array(totalEdges)
    const revEdgeKinds = new Uint8Array(totalEdges)
    const cursor = new Uint32Array(revOffsets)

    for (const e of edges) {
      if (e.dstSymbolId > 0 && e.dstSymbolId <= maxSymbolId && e.srcSymbolId > 0 && e.srcSymbolId <= maxSymbolId) {
        const pos = cursor[e.dstSymbolId]++
        revTargets[pos] = e.srcSymbolId
        revEdgeKinds[pos] = e.edgeKindCode
      }
    }

    const symbolToFile = new Uint32Array(maxSymbolId + 1)
    for (const [symId, fileId] of symbolToFileMap) {
      if (symId > 0 && symId <= maxSymbolId) symbolToFile[symId] = fileId
    }

    return new CsrGraph(
      generation,
      maxSymbolId,
      totalEdges,
      fileCount,
      revOffsets,
      revTargets,
      revEdgeKinds,
      symbolToFile,
    )
  }

  save(filePath: string): void {
    const header = Buffer.alloc(HEADER_BYTES)
    header.write(MAGIC, 0, 8, "ascii")
    header.writeUInt32LE(this.generation >>> 0, 8)
    header.writeUInt32LE(this.maxSymbolId >>> 0, 12)
    header.writeUInt32LE(this.edgeCount >>> 0, 16)
    header.writeUInt32LE(this.fileCount >>> 0, 20)

    const buf = Buffer.concat([
      header,
      Buffer.from(this.revOffsets.buffer, this.revOffsets.byteOffset, this.revOffsets.byteLength),
      Buffer.from(this.revTargets.buffer, this.revTargets.byteOffset, this.revTargets.byteLength),
      Buffer.from(this.revEdgeKinds.buffer, this.revEdgeKinds.byteOffset, this.revEdgeKinds.byteLength),
      Buffer.from(this.symbolToFile.buffer, this.symbolToFile.byteOffset, this.symbolToFile.byteLength),
    ])
    writeFileSync(filePath, buf)
  }

  static load(filePath: string): CsrGraph | null {
    try {
      const raw = readFileSync(filePath)
      if (raw.byteLength < HEADER_BYTES) return null
      if (raw.toString("ascii", 0, 8) !== MAGIC) return null
      const generation = raw.readUInt32LE(8)
      const maxSymbolId = raw.readUInt32LE(12)
      const edgeCount = raw.readUInt32LE(16)
      const fileCount = raw.readUInt32LE(20)

      const offBytes = (maxSymbolId + 2) * 4
      const tgtBytes = edgeCount * 4
      const kindBytes = edgeCount
      const symFileBytes = (maxSymbolId + 1) * 4
      const expectedTotal = HEADER_BYTES + offBytes + tgtBytes + kindBytes + symFileBytes
      if (raw.byteLength !== expectedTotal) return null

      // Ensure aligned copies if byteOffset is unaligned
      const copyAligned = (offset: number, len: number): ArrayBuffer => {
        const ab = new ArrayBuffer(len)
        raw.copy(Buffer.from(ab), 0, offset, offset + len)
        return ab
      }

      let pos = HEADER_BYTES
      const revOffsets = new Uint32Array(copyAligned(pos, offBytes))
      pos += offBytes
      const revTargets = new Uint32Array(copyAligned(pos, tgtBytes))
      pos += tgtBytes
      const revEdgeKinds = new Uint8Array(copyAligned(pos, kindBytes))
      pos += kindBytes
      const symbolToFile = new Uint32Array(copyAligned(pos, symFileBytes))

      return new CsrGraph(
        generation,
        maxSymbolId,
        edgeCount,
        fileCount,
        revOffsets,
        revTargets,
        revEdgeKinds,
        symbolToFile,
      )
    } catch {
      return null
    }
  }

  /**
   * Reverse BFS from seed symbol IDs, keeping shortest-path parent pointers.
   * Allowed edge codes can vary per traversal channel (value vs type vs style).
   */
  reverseBfs(
    seedSymbolIds: number[],
    allowedEdgeCodes: Uint8Array,
    blockedFileIds?: Set<number>,
    edgeFilter?: (srcSymId: number, dstSymId: number, edgeCode: number) => boolean,
  ): BfsReach {
    const visitedSymbols = new Map<
      number,
      { parentSymbol: number; edgeKindCode: number; distance: number }
    >()
    const queue = new Uint32Array(this.maxSymbolId + 2)
    let head = 0
    let tail = 0

    for (const seed of seedSymbolIds) {
      if (seed <= 0 || seed > this.maxSymbolId) continue
      if (!visitedSymbols.has(seed)) {
        visitedSymbols.set(seed, { parentSymbol: 0, edgeKindCode: 0, distance: 0 })
        queue[tail++] = seed
      }
    }

    while (head < tail) {
      const dst = queue[head++]
      const dist = visitedSymbols.get(dst)!.distance
      const start = this.revOffsets[dst]
      const end = this.revOffsets[dst + 1]
      for (let i = start; i < end; i++) {
        const code = this.revEdgeKinds[i]
        if (!allowedEdgeCodes[code]) continue
        const src = this.revTargets[i]
        if (blockedFileIds && blockedFileIds.has(this.symbolToFile[src])) continue
        if (edgeFilter && !edgeFilter(src, dst, code)) continue
        if (!visitedSymbols.has(src)) {
          visitedSymbols.set(src, {
            parentSymbol: dst,
            edgeKindCode: code,
            distance: dist + 1,
          })
          queue[tail++] = src
        }
      }
    }

    return { visitedSymbols }
  }

  getEdgeKindName(code: number): EdgeKind {
    return CODE_TO_EDGE_KIND[code] ?? "value"
  }
}
