export interface GbdtTreeNode {
  isLeaf: boolean
  value: number
  featureIndex?: number
  threshold?: number
  left?: GbdtTreeNode
  right?: GbdtTreeNode
}

export interface GbdtModelJson {
  version: 1
  featureNames: string[]
  learningRate: number
  baseScore: number
  trees: GbdtTreeNode[]
}

export interface GbdtTrainOptions {
  featureNames: string[]
  nEstimators?: number
  maxDepth?: number
  learningRate?: number
  minSamplesLeaf?: number
  l2Lambda?: number
}

export interface GbdtPrediction {
  probability: number
  logit: number
  baseScore: number
  contributions: Record<string, number>
}

export function sigmoid(x: number): number {
  if (x >= 0) {
    const z = Math.exp(-x)
    return 1 / (1 + z)
  }
  const z = Math.exp(x)
  return z / (1 + z)
}

export class GbdtClassifier {
  readonly model: GbdtModelJson

  constructor(model: GbdtModelJson) {
    this.model = model
  }

  static train(X: number[][], y: number[], options: GbdtTrainOptions): GbdtClassifier {
    const n = X.length
    if (n === 0 || n !== y.length) {
      throw new Error("Invalid training dataset")
    }
    const numFeatures = options.featureNames.length
    const nEstimators = options.nEstimators ?? 32
    const maxDepth = options.maxDepth ?? 3
    const learningRate = options.learningRate ?? 0.15
    const minSamplesLeaf = options.minSamplesLeaf ?? 2
    const l2Lambda = options.l2Lambda ?? 1.0

    let pos = 0
    for (const label of y) if (label > 0.5) pos++
    const p0 = Math.min(0.99, Math.max(0.01, pos / n))
    const baseScore = Math.log(p0 / (1 - p0))

    const rawPreds = new Float64Array(n)
    rawPreds.fill(baseScore)

    const trees: GbdtTreeNode[] = []

    for (let t = 0; t < nEstimators; t++) {
      const grad = new Float64Array(n)
      const hess = new Float64Array(n)
      for (let i = 0; i < n; i++) {
        const p = sigmoid(rawPreds[i]!)
        grad[i] = y[i]! - p
        hess[i] = Math.max(1e-6, p * (1 - p))
      }

      const indices = Array.from({ length: n }, (_, i) => i)
      const tree = buildTree(
        X,
        grad,
        hess,
        indices,
        0,
        maxDepth,
        minSamplesLeaf,
        l2Lambda,
        numFeatures,
      )
      trees.push(tree)

      for (let i = 0; i < n; i++) {
        rawPreds[i] = rawPreds[i]! + learningRate * evalTreeValue(tree, X[i]!)
      }
    }

    return new GbdtClassifier({
      version: 1,
      featureNames: [...options.featureNames],
      learningRate,
      baseScore,
      trees,
    })
  }

  predict(features: number[]): GbdtPrediction {
    let logit = this.model.baseScore
    const contributions: Record<string, number> = {}
    for (const name of this.model.featureNames) contributions[name] = 0

    let effectiveBase = this.model.baseScore
    for (const tree of this.model.trees) {
      effectiveBase += this.model.learningRate * tree.value
      let node = tree
      while (!node.isLeaf && node.featureIndex !== undefined && node.threshold !== undefined) {
        const next = features[node.featureIndex]! <= node.threshold ? node.left! : node.right!
        const delta = this.model.learningRate * (next.value - node.value)
        const fname = this.model.featureNames[node.featureIndex] ?? `f${node.featureIndex}`
        contributions[fname] = (contributions[fname] ?? 0) + delta
        node = next
      }
      logit += this.model.learningRate * node.value
    }

    return {
      probability: sigmoid(logit),
      logit,
      baseScore: effectiveBase,
      contributions,
    }
  }

  toJSON(): GbdtModelJson {
    return this.model
  }
}

function evalTreeValue(node: GbdtTreeNode, row: number[]): number {
  let curr = node
  while (!curr.isLeaf && curr.featureIndex !== undefined && curr.threshold !== undefined) {
    curr = row[curr.featureIndex]! <= curr.threshold ? curr.left! : curr.right!
  }
  return curr.value
}

function buildTree(
  X: number[][],
  grad: Float64Array,
  hess: Float64Array,
  indices: number[],
  depth: number,
  maxDepth: number,
  minSamplesLeaf: number,
  l2Lambda: number,
  numFeatures: number,
): GbdtTreeNode {
  let sumG = 0
  let sumH = 0
  for (const idx of indices) {
    sumG += grad[idx]!
    sumH += hess[idx]!
  }
  const nodeWeight = sumG / (sumH + l2Lambda)

  if (depth >= maxDepth || indices.length < minSamplesLeaf * 2) {
    return { isLeaf: true, value: nodeWeight }
  }

  const parentScore = (sumG * sumG) / (sumH + l2Lambda)
  let bestGain = 1e-7
  let bestFeature = -1
  let bestThreshold = 0
  let bestLeft: number[] = []
  let bestRight: number[] = []

  for (let f = 0; f < numFeatures; f++) {
    const sorted = [...indices].sort((a, b) => X[a]![f]! - X[b]![f]!)
    let leftG = 0
    let leftH = 0

    for (let i = 0; i < sorted.length - 1; i++) {
      const idx = sorted[i]!
      leftG += grad[idx]!
      leftH += hess[idx]!

      const valCurr = X[idx]![f]!
      const valNext = X[sorted[i + 1]!]![f]!
      if (valCurr === valNext) continue

      const leftCount = i + 1
      const rightCount = sorted.length - leftCount
      if (leftCount < minSamplesLeaf || rightCount < minSamplesLeaf) continue

      const rightG = sumG - leftG
      const rightH = sumH - leftH
      const gain =
        0.5 *
        ((leftG * leftG) / (leftH + l2Lambda) +
          (rightG * rightG) / (rightH + l2Lambda) -
          parentScore)

      if (gain > bestGain) {
        bestGain = gain
        bestFeature = f
        bestThreshold = (valCurr + valNext) / 2
        bestLeft = sorted.slice(0, leftCount)
        bestRight = sorted.slice(leftCount)
      }
    }
  }

  if (bestFeature === -1) {
    return { isLeaf: true, value: nodeWeight }
  }

  const leftNode = buildTree(
    X,
    grad,
    hess,
    bestLeft,
    depth + 1,
    maxDepth,
    minSamplesLeaf,
    l2Lambda,
    numFeatures,
  )
  const rightNode = buildTree(
    X,
    grad,
    hess,
    bestRight,
    depth + 1,
    maxDepth,
    minSamplesLeaf,
    l2Lambda,
    numFeatures,
  )

  // Weighted expected value for exact Saabas attribution
  const expectedVal =
    (bestLeft.length * leftNode.value + bestRight.length * rightNode.value) / indices.length

  return {
    isLeaf: false,
    value: expectedVal,
    featureIndex: bestFeature,
    threshold: bestThreshold,
    left: leftNode,
    right: rightNode,
  }
}
