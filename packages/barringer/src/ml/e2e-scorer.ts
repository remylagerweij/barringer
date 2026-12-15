import { existsSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import type { E2EFeatureVector, E2EScoreResult } from "../types.js"
import { GbdtClassifier, type GbdtModelJson } from "./gbdt.js"

export const E2E_FEATURE_NAMES: Array<keyof E2EFeatureVector> = [
  "directRouteMatch",
  "apiRouteLiveMatch",
  "apiRouteMockedOnly",
  "minGraphDistance",
  "impactedPublicSymbolCount",
  "impactedStoreCount",
  "impactedSharedLayoutOrMiddleware",
  "impactedComponentCount",
  "styleOnlyChange",
  "tagDomainOverlap",
  "sameApp",
  "historicalCoFailureRate",
]

export function featuresToArray(f: E2EFeatureVector): number[] {
  return E2E_FEATURE_NAMES.map((k) => f[k])
}

export function matchRoutePattern(visited: string, pattern: string): boolean {
  if (visited === pattern) return true
  const vParts = visited.split("/").filter(Boolean)
  const pParts = pattern.split("/").filter(Boolean)
  if (vParts.length !== pParts.length) {
    const last = pParts[pParts.length - 1]
    if (!last?.endsWith("*")) return false
  }
  for (let i = 0; i < pParts.length; i++) {
    const pp = pParts[i]!
    const vp = vParts[i]
    if (!vp) return false
    if (pp.endsWith("*")) return true
    if (pp.startsWith(":")) continue
    if (pp !== vp) return false
  }
  return vParts.length === pParts.length
}

/**
 * Generates a realistic, balanced training dataset covering E2E selection signals:
 * - Direct page route hit & live API hit -> positive (1)
 * - Mocked API route when only backend API changed -> negative (0)
 * - Cross-app mismatch (sameApp = 0) -> negative (0)
 * - Shared layout/middleware or high historical co-failure -> positive (1)
 * - Distant unrelated spec -> negative (0)
 */
export function buildDefaultTrainingData(): { X: number[][]; y: number[] } {
  const X: number[][] = []
  const y: number[] = []

  const push = (f: Partial<E2EFeatureVector>, label: 0 | 1, weight = 1) => {
    const full: E2EFeatureVector = {
      directRouteMatch: f.directRouteMatch ?? 0,
      apiRouteLiveMatch: f.apiRouteLiveMatch ?? 0,
      apiRouteMockedOnly: f.apiRouteMockedOnly ?? 0,
      minGraphDistance: f.minGraphDistance ?? 0,
      impactedPublicSymbolCount: f.impactedPublicSymbolCount ?? 0,
      impactedStoreCount: f.impactedStoreCount ?? 0,
      impactedSharedLayoutOrMiddleware: f.impactedSharedLayoutOrMiddleware ?? 0,
      impactedComponentCount: f.impactedComponentCount ?? 0,
      styleOnlyChange: f.styleOnlyChange ?? 0,
      tagDomainOverlap: f.tagDomainOverlap ?? 0,
      sameApp: f.sameApp ?? 1,
      historicalCoFailureRate: f.historicalCoFailureRate ?? 0,
    }
    for (let i = 0; i < weight; i++) {
      X.push(featuresToArray(full))
      y.push(label)
    }
  }

  // Strong positives: direct page route match in same app (including deep 6-8 hop chains)
  for (const dist of [1.0, 0.5, 0.33, 0.25, 0.2, 0.14, 0.1]) {
    push(
      { directRouteMatch: 1, minGraphDistance: dist, sameApp: 1, impactedComponentCount: 0.2 },
      1,
      4,
    )
    push(
      {
        directRouteMatch: 1,
        minGraphDistance: dist,
        sameApp: 1,
        styleOnlyChange: 1,
        impactedComponentCount: 0.2,
      },
      1,
      3,
    )
    push(
      {
        directRouteMatch: 1,
        minGraphDistance: dist,
        sameApp: 1,
        tagDomainOverlap: 0.5,
        impactedStoreCount: 0.25,
      },
      1,
      3,
    )
  }

  // Strong positives: live API route match
  push(
    {
      apiRouteLiveMatch: 1,
      directRouteMatch: 1,
      minGraphDistance: 0.5,
      sameApp: 1,
      tagDomainOverlap: 0.4,
    },
    1,
    6,
  )
  push(
    {
      apiRouteLiveMatch: 1,
      directRouteMatch: 0,
      minGraphDistance: 0.5,
      sameApp: 1,
      tagDomainOverlap: 0.3,
    },
    1,
    6,
  )
  push(
    { apiRouteLiveMatch: 1, minGraphDistance: 0.33, sameApp: 1, impactedPublicSymbolCount: 0.2 },
    1,
    4,
  )

  // Positives: shared layout/middleware or strong co-failure history in same app
  push({ impactedSharedLayoutOrMiddleware: 1, sameApp: 1, impactedComponentCount: 0.2 }, 1, 5)
  push(
    { historicalCoFailureRate: 0.75, sameApp: 1, minGraphDistance: 0.25, impactedStoreCount: 0.25 },
    1,
    4,
  )
  push({ historicalCoFailureRate: 0.85, sameApp: 1, tagDomainOverlap: 0.4 }, 1, 3)

  // Strong negatives: mocked API only (backend changed, spec stubs it with route.fulfill)
  push(
    {
      apiRouteMockedOnly: 1,
      apiRouteLiveMatch: 0,
      directRouteMatch: 0,
      minGraphDistance: 0,
      sameApp: 1,
      tagDomainOverlap: 0.5,
    },
    0,
    8,
  )
  push(
    {
      apiRouteMockedOnly: 1,
      apiRouteLiveMatch: 0,
      directRouteMatch: 0,
      minGraphDistance: 0.33,
      sameApp: 1,
      tagDomainOverlap: 0.4,
    },
    0,
    8,
  )
  push(
    {
      apiRouteMockedOnly: 1,
      apiRouteLiveMatch: 0,
      directRouteMatch: 0,
      minGraphDistance: 0.5,
      sameApp: 1,
      impactedPublicSymbolCount: 0.1,
    },
    0,
    6,
  )

  // Strong negatives: cross-app isolation (sameApp = 0)
  push(
    {
      sameApp: 0,
      directRouteMatch: 0,
      apiRouteLiveMatch: 0,
      minGraphDistance: 0,
      tagDomainOverlap: 0,
    },
    0,
    8,
  )
  push({ sameApp: 0, directRouteMatch: 1, minGraphDistance: 0.5, tagDomainOverlap: 0.2 }, 0, 6)
  push({ sameApp: 0, impactedPublicSymbolCount: 0.4, impactedComponentCount: 0.3 }, 0, 5)

  // Strong negatives: unrelated route in same app
  push(
    {
      sameApp: 1,
      directRouteMatch: 0,
      apiRouteLiveMatch: 0,
      minGraphDistance: 0,
      tagDomainOverlap: 0,
    },
    0,
    8,
  )
  push(
    {
      sameApp: 1,
      directRouteMatch: 0,
      apiRouteLiveMatch: 0,
      minGraphDistance: 0,
      impactedPublicSymbolCount: 0.3,
      impactedComponentCount: 0.2,
    },
    0,
    6,
  )
  push(
    {
      sameApp: 1,
      directRouteMatch: 0,
      apiRouteLiveMatch: 0,
      minGraphDistance: 0,
      tagDomainOverlap: 0.2,
      styleOnlyChange: 1,
    },
    0,
    4,
  )
  push(
    {
      sameApp: 1,
      directRouteMatch: 0,
      apiRouteLiveMatch: 0,
      minGraphDistance: 0.1,
      historicalCoFailureRate: 0.05,
    },
    0,
    4,
  )

  // Edge case: both direct frontend route change AND mocked API -> still positive because frontend changed
  push({ directRouteMatch: 1, apiRouteMockedOnly: 1, minGraphDistance: 0.5, sameApp: 1 }, 1, 4)

  return { X, y }
}

export class E2eScorer {
  readonly classifier: GbdtClassifier

  constructor(classifier: GbdtClassifier) {
    this.classifier = classifier
  }

  static loadOrCreate(dbDir: string): E2eScorer {
    const modelPath = path.join(dbDir, "model.json")
    if (existsSync(modelPath)) {
      try {
        const parsed = JSON.parse(readFileSync(modelPath, "utf8")) as GbdtModelJson
        if (parsed && parsed.version === 1 && Array.isArray(parsed.trees)) {
          return new E2eScorer(new GbdtClassifier(parsed))
        }
      } catch {
        // fall through and retrain default
      }
    }
    const { X, y } = buildDefaultTrainingData()
    const clf = GbdtClassifier.train(X, y, {
      featureNames: E2E_FEATURE_NAMES,
      nEstimators: 32,
      maxDepth: 3,
      learningRate: 0.15,
      minSamplesLeaf: 2,
      l2Lambda: 1.0,
    })
    try {
      writeFileSync(modelPath, JSON.stringify(clf.toJSON(), null, 2), "utf8")
    } catch {
      // ignore if read-only
    }
    return new E2eScorer(clf)
  }

  static trainAndSave(
    dbDir: string,
    samples: Array<{ features: E2EFeatureVector; label: 0 | 1 }>,
  ): E2eScorer {
    const defaults = buildDefaultTrainingData()
    const X = [...defaults.X, ...samples.map((s) => featuresToArray(s.features))]
    const y = [...defaults.y, ...samples.map((s) => s.label)]
    const clf = GbdtClassifier.train(X, y, {
      featureNames: E2E_FEATURE_NAMES,
      nEstimators: 40,
      maxDepth: 3,
      learningRate: 0.15,
      minSamplesLeaf: 2,
      l2Lambda: 1.0,
    })
    const modelPath = path.join(dbDir, "model.json")
    writeFileSync(modelPath, JSON.stringify(clf.toJSON(), null, 2), "utf8")
    return new E2eScorer(clf)
  }

  scoreSpec(
    specPath: string,
    workspace: string,
    features: E2EFeatureVector,
    matchedRoutes: string[],
    mustRunThreshold: number,
    highThreshold: number,
  ): E2EScoreResult {
    const pred = this.classifier.predict(featuresToArray(features))
    const tier: E2EScoreResult["tier"] =
      pred.probability >= mustRunThreshold
        ? "must-run"
        : pred.probability >= highThreshold
          ? "high-priority"
          : "low-priority"

    return {
      specPath,
      workspace,
      probability: +pred.probability.toFixed(4),
      tier,
      features,
      contributions: pred.contributions as Record<keyof E2EFeatureVector, number>,
      baseScore: +pred.baseScore.toFixed(4),
      matchedRoutes,
    }
  }
}
