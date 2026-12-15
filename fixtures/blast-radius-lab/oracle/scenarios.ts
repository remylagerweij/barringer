export interface FileMutation {
  path: string
  action: "modify" | "create" | "delete"
  /** For modify: exact substring to replace */
  find?: string
  /** For modify: replacement string; for create: full file content */
  replace?: string
}

export type ScenarioCategory =
  | "tp_direct"
  | "tp_deep_chain"
  | "tp_diamond"
  | "tp_vue_sfc"
  | "tp_nuxt_auto_import"
  | "tp_barrel_and_alias"
  | "tp_private_helper_and_side_effect"
  | "tp_mock_partial_and_spyon"
  | "tp_api_and_backend"
  | "tp_style_only"
  | "tp_file_lifecycle"
  | "tn_unused_sibling_and_barrel"
  | "tn_type_only"
  | "tn_mock_boundary"
  | "tn_comments_and_formatting"
  | "tn_dead_code_and_docs"
  | "tn_cross_app_isolation"
  | "fail_open_global"
  | "fail_open_scoped"

export interface ExpectedOutcome {
  mustTriggerTests: string[]
  mustNotTriggerTests: string[]
  /** If true, unit tests must NOT run, only component tests + E2E */
  expectStyleOnly?: boolean
  /** Workspaces/files expected in typecheck when type-only changes occur */
  mustTriggerTypecheckFiles?: string[]
  /** Expected routes (page or api) in deterministic/route impact */
  mustTriggerRoutes?: string[]
  /** Playwright E2E specs expected to score high / be included */
  expectedE2eMustInclude?: string[]
  /** Playwright E2E specs expected NOT to be triggered or to stay low-scored */
  expectedE2eMustExclude?: string[]
  failOpenScope: "none" | "scoped" | "global"
  failOpenWorkspaces?: string[]
}

export interface OracleScenario {
  id: string
  category: ScenarioCategory
  description: string
  mutations: FileMutation[]
  preCoverage?: Array<{ testFile: string; coveredFiles: string[] }>
  expected: ExpectedOutcome
}

export const ORACLE_SCENARIOS: OracleScenario[] = [
  // =========================================================================
  // TRUE POSITIVES (28 scenarios)
  // =========================================================================
  {
    id: "tp-01-direct-validation-edit",
    category: "tp_direct",
    description:
      "Direct edit to validateEmail triggers domain validation test and user store consumers",
    mutations: [
      {
        path: "packages/domain/src/validation.ts",
        action: "modify",
        find: 'if (!email.includes("@")) return { valid: false, reason: "Missing @" }',
        replace:
          'if (!email.includes("@") || email.length < 5) return { valid: false, reason: "Invalid email" }',
      },
    ],
    expected: {
      mustTriggerTests: [
        "packages/domain/test/validation.test.ts",
        "apps/web-app/test/unit/userStore.test.ts",
        "apps/web-app/test/unit/auth.test.ts",
        "apps/web-app/test/component/AppHeader.spec.ts",
        "apps/web-app/test/component/AccountProfileForm.spec.ts",
      ],
      mustNotTriggerTests: [
        "packages/domain/test/pricing.test.ts",
        "apps/web-app/test/unit/validators.test.ts",
        "apps/admin-portal/test/unit/adminAuth.test.ts",
      ],
      mustTriggerRoutes: ["/account/profile"],
      expectedE2eMustInclude: ["apps/web-app/tests/e2e/profile.spec.ts"],
      failOpenScope: "none",
    },
  },
  {
    id: "tp-02-direct-postal-code",
    category: "tp_direct",
    description:
      "Direct edit to validatePostalCode triggers validators and CheckoutPanel/CheckoutPage",
    mutations: [
      {
        path: "packages/domain/src/validation.ts",
        action: "modify",
        find: "return /^\\d{4}\\s?[A-Z]{2}$/.test(code.trim())",
        replace: "return /^[1-9]\\d{3}\\s?[A-Z]{2}$/.test(code.trim())",
      },
    ],
    expected: {
      mustTriggerTests: [
        "apps/web-app/test/unit/validators.test.ts",
        "apps/web-app/test/component/CheckoutAddressForm.spec.ts",
        "apps/web-app/test/component/CheckoutPanel.spec.ts",
        "apps/web-app/test/component/CheckoutPage.spec.ts",
      ],
      mustNotTriggerTests: [
        "packages/domain/test/validation.test.ts",
        "apps/web-app/test/unit/userStore.test.ts",
        "apps/admin-portal/test/unit/adminAuth.test.ts",
      ],
      mustTriggerRoutes: ["/checkout"],
      expectedE2eMustInclude: ["apps/web-app/tests/e2e/checkout.spec.ts"],
      failOpenScope: "none",
    },
  },
  {
    id: "tp-03-deep-6-layer-pricing-chain",
    category: "tp_deep_chain",
    description:
      "Deep 6+ layer chain from packages/domain/src/pricing.ts calculateQuote to CheckoutPage & api-server",
    mutations: [
      {
        path: "packages/domain/src/pricing.ts",
        action: "modify",
        find: "totalCents: subtotalCents + vatCents,",
        replace: "totalCents: Math.max(0, subtotalCents + vatCents),",
      },
    ],
    expected: {
      mustTriggerTests: [
        "packages/domain/test/pricing.test.ts",
        "apps/web-app/test/unit/usePricing.test.ts",
        "apps/web-app/test/unit/cart.test.ts",
        "apps/web-app/test/unit/checkoutStore.test.ts",
        "apps/web-app/test/unit/serverCheckout.test.ts",
        "apps/web-app/test/component/PriceSummary.spec.ts",
        "apps/web-app/test/component/CheckoutPanel.spec.ts",
        "apps/web-app/test/component/CheckoutPage.spec.ts",
        "apps/web-app/test/component/VehicleFinanceCard.spec.ts",
        "apps/web-app/test/component/VehicleDetailShell.spec.ts",
        "apps/api-server/test/unit/quoteService.test.ts",
        "apps/api-server/test/unit/quotesRoute.test.ts",
      ],
      mustNotTriggerTests: [
        "apps/web-app/test/unit/usePricing-mocked-direct.test.ts",
        "apps/web-app/test/unit/cart-mocked-transitive.test.ts",
        "packages/domain/test/tax.test.ts",
        "apps/admin-portal/test/unit/inventory.test.ts",
      ],
      mustTriggerRoutes: ["/checkout", "/catalog/:slug", "/compare", "/api/checkout"],
      expectedE2eMustInclude: [
        "apps/web-app/tests/e2e/checkout.spec.ts",
        "apps/web-app/tests/e2e/vehicle-detail.spec.ts",
        "apps/web-app/tests/e2e/compare.spec.ts",
      ],
      failOpenScope: "none",
    },
  },
  {
    id: "tp-04-deep-tax-to-all-pricing-and-alias",
    category: "tp_deep_chain",
    description: "Leaf computeVatCents change propagates through pricing.ts and reexport-alias.ts",
    mutations: [
      {
        path: "packages/domain/src/tax.ts",
        action: "modify",
        find: "return Math.round(subtotalCents * rate)",
        replace: "return Math.ceil(subtotalCents * rate)",
      },
    ],
    expected: {
      mustTriggerTests: [
        "packages/domain/test/tax.test.ts",
        "packages/domain/test/aliased.test.ts",
        "packages/domain/test/pricing.test.ts",
        "apps/web-app/test/unit/usePricing.test.ts",
        "apps/web-app/test/unit/cart.test.ts",
        "apps/web-app/test/component/CheckoutPage.spec.ts",
        "apps/api-server/test/unit/quotesRoute.test.ts",
      ],
      mustNotTriggerTests: [
        "apps/web-app/test/unit/usePricing-mocked-direct.test.ts",
        "apps/web-app/test/unit/cart-mocked-transitive.test.ts",
        "packages/domain/test/validation.test.ts",
      ],
      failOpenScope: "none",
    },
  },
  {
    id: "tp-05-diamond-vue-component-chain",
    category: "tp_diamond",
    description:
      "Diamond dependency: VehicleSpecLeaf -> TechCard & FinanceCard -> VehicleDetailShell",
    mutations: [
      {
        path: "packages/domain/src/formatting.ts",
        action: "modify",
        find: 'return "MY" + String(year)',
        replace: 'return "Model " + String(year)',
      },
    ],
    expected: {
      mustTriggerTests: [
        "apps/web-app/test/unit/formatters.test.ts",
        "apps/web-app/test/component/VehicleSpecLeaf.spec.ts",
        "apps/web-app/test/component/VehicleTechCard.spec.ts",
        "apps/web-app/test/component/VehicleFinanceCard.spec.ts",
        "apps/web-app/test/component/VehicleDetailShell.spec.ts",
        "apps/web-app/test/component/VehicleCard.spec.ts",
        "apps/web-app/test/component/CatalogGrid.spec.ts",
        "apps/web-app/test/component/CatalogPage.spec.ts",
      ],
      mustNotTriggerTests: [
        "apps/web-app/test/unit/cart.test.ts",
        "apps/admin-portal/test/component/InventoryTable.spec.ts",
      ],
      mustTriggerRoutes: ["/catalog", "/catalog/:slug"],
      expectedE2eMustInclude: [
        "apps/web-app/tests/e2e/catalog.spec.ts",
        "apps/web-app/tests/e2e/vehicle-detail.spec.ts",
      ],
      failOpenScope: "none",
    },
  },
  {
    id: "tp-06-pinia-store-mutation",
    category: "tp_vue_sfc",
    description:
      "Pinia-style store mutation in cart.ts hits cart, checkoutStore, PriceSummary, CheckoutPanel, CheckoutPage",
    mutations: [
      {
        path: "apps/web-app/app/stores/cart.ts",
        action: "modify",
        find: "items.value.push({ vehicleId, basePriceCents, discountCents })",
        replace:
          "if (basePriceCents > 0) items.value.push({ vehicleId, basePriceCents, discountCents })",
      },
    ],
    expected: {
      mustTriggerTests: [
        "apps/web-app/test/unit/cart.test.ts",
        "apps/web-app/test/unit/checkoutStore.test.ts",
        "apps/web-app/test/component/PriceSummary.spec.ts",
        "apps/web-app/test/component/CheckoutPanel.spec.ts",
        "apps/web-app/test/component/CheckoutPage.spec.ts",
      ],
      mustNotTriggerTests: [
        "apps/web-app/test/unit/checkout-diamond-half-mocked.test.ts",
        "apps/web-app/test/unit/catalogStore.test.ts",
        "apps/admin-portal/test/unit/inventory.test.ts",
      ],
      mustTriggerRoutes: ["/checkout"],
      expectedE2eMustInclude: ["apps/web-app/tests/e2e/checkout.spec.ts"],
      failOpenScope: "none",
    },
  },
  {
    id: "tp-07-vue-script-setup-edit",
    category: "tp_vue_sfc",
    description:
      "Edit inside Vue <script setup> of PriceLineItem.vue propagates to PriceSummary, CheckoutPanel, CheckoutPage",
    mutations: [
      {
        path: "apps/web-app/app/components/PriceLineItem.vue",
        action: "modify",
        find: "const props = defineProps<{ label: string; cents: number }>()",
        replace:
          "const props = defineProps<{ label: string; cents: number }>()\nconst displayCents = Math.max(0, props.cents)",
      },
    ],
    expected: {
      mustTriggerTests: [
        "apps/web-app/test/component/PriceLineItem.spec.ts",
        "apps/web-app/test/component/PriceSummary.spec.ts",
        "apps/web-app/test/component/CheckoutPanel.spec.ts",
        "apps/web-app/test/component/CheckoutPage.spec.ts",
      ],
      mustNotTriggerTests: [
        "apps/web-app/test/unit/cart.test.ts",
        "apps/web-app/test/component/VehicleCard.spec.ts",
      ],
      mustTriggerRoutes: ["/checkout"],
      failOpenScope: "none",
    },
  },
  {
    id: "tp-08-vue-template-binding-change",
    category: "tp_vue_sfc",
    description:
      "Template-only markup/binding edit in VehicleSpecLeaf.vue triggers diamond component consumers",
    mutations: [
      {
        path: "apps/web-app/app/components/VehicleSpecLeaf.vue",
        action: "modify",
        find: '<span class="spec-leaf">{{ formatYearBadge(props.year) }}</span>',
        replace:
          '<span class="spec-leaf" data-testid="spec-year">{{ formatYearBadge(props.year) }}</span>',
      },
    ],
    expected: {
      mustTriggerTests: [
        "apps/web-app/test/component/VehicleSpecLeaf.spec.ts",
        "apps/web-app/test/component/VehicleTechCard.spec.ts",
        "apps/web-app/test/component/VehicleFinanceCard.spec.ts",
        "apps/web-app/test/component/VehicleDetailShell.spec.ts",
      ],
      mustNotTriggerTests: [
        "apps/web-app/test/unit/formatters.test.ts",
        "apps/web-app/test/component/PriceSummary.spec.ts",
      ],
      mustTriggerRoutes: ["/catalog/:slug"],
      failOpenScope: "none",
    },
  },
  {
    id: "tp-09-nuxt-auto-import-ui-layer-component",
    category: "tp_nuxt_auto_import",
    description:
      "Nuxt layer component UiPriceTag.vue edit triggers auto-importing pages/components in BOTH web-app and admin-portal",
    mutations: [
      {
        path: "packages/ui/src/components/UiPriceTag.vue",
        action: "modify",
        find: "const label = computed(() => formatEuro(props.cents))",
        replace: "const label = computed(() => formatEuro(Math.max(0, props.cents)))",
      },
    ],
    expected: {
      mustTriggerTests: [
        "packages/ui/src/components/UiPriceTag.spec.ts",
        "apps/web-app/test/component/PriceLineItem.spec.ts",
        "apps/web-app/test/component/PriceSummary.spec.ts",
        "apps/web-app/test/component/CheckoutPanel.spec.ts",
        "apps/web-app/test/component/CheckoutPage.spec.ts",
        "apps/web-app/test/component/VehicleFinanceCard.spec.ts",
        "apps/web-app/test/component/VehicleCard.spec.ts",
        "apps/web-app/test/component/CatalogPage.spec.ts",
        "apps/admin-portal/test/component/InventoryTable.spec.ts",
      ],
      mustNotTriggerTests: [
        "packages/ui/src/components/UiButton.spec.ts",
        "apps/web-app/test/unit/cart.test.ts",
        "apps/api-server/test/unit/quoteService.test.ts",
      ],
      mustTriggerRoutes: ["/checkout", "/catalog", "/catalog/:slug", "/compare", "/inventory"],
      failOpenScope: "none",
    },
  },
  {
    id: "tp-10-nuxt-auto-import-composable",
    category: "tp_nuxt_auto_import",
    description:
      "Edit to usePricing.ts triggers VehicleFinanceCard.vue which uses usePricing() via Nuxt auto-import without explicit import",
    mutations: [
      {
        path: "apps/web-app/app/composables/usePricing.ts",
        action: "modify",
        find: 'return calculateQuote({ vehicleId, basePriceCents, discountCents, countryCode: "NL" })',
        replace:
          'return calculateQuote({ vehicleId, basePriceCents: Math.max(0, basePriceCents), discountCents, countryCode: "NL" })',
      },
    ],
    expected: {
      mustTriggerTests: [
        "apps/web-app/test/unit/usePricing.test.ts",
        "apps/web-app/test/unit/cart.test.ts",
        "apps/web-app/test/component/VehicleFinanceCard.spec.ts",
        "apps/web-app/test/component/VehicleDetailShell.spec.ts",
        "apps/web-app/test/component/CheckoutPage.spec.ts",
      ],
      mustNotTriggerTests: [
        "apps/web-app/test/unit/cart-mocked-transitive.test.ts",
        "apps/admin-portal/test/unit/metrics.test.ts",
      ],
      mustTriggerRoutes: ["/catalog/:slug", "/checkout", "/compare"],
      failOpenScope: "none",
    },
  },
  {
    id: "tp-11-nuxt-auto-import-ui-filter-bar",
    category: "tp_nuxt_auto_import",
    description:
      "Edit UiFilterBar.vue in packages/ui triggers web-app CatalogPage via Nuxt auto-import",
    mutations: [
      {
        path: "packages/ui/src/components/UiFilterBar.vue",
        action: "modify",
        find: '<input :value="props.query"',
        replace: '<input type="search" :value="props.query"',
      },
    ],
    expected: {
      mustTriggerTests: ["apps/web-app/test/component/CatalogPage.spec.ts"],
      mustNotTriggerTests: [
        "packages/ui/src/components/UiPriceTag.spec.ts",
        "apps/admin-portal/test/component/InventoryTable.spec.ts",
      ],
      mustTriggerRoutes: ["/catalog"],
      expectedE2eMustInclude: ["apps/web-app/tests/e2e/catalog.spec.ts"],
      failOpenScope: "none",
    },
  },
  {
    id: "tp-12-barrel-export-star-alpha",
    category: "tp_barrel_and_alias",
    description: "Edit computeAlphaScore re-exported via barrel export * triggers barrel.test.ts",
    mutations: [
      {
        path: "packages/domain/src/barrel-a.ts",
        action: "modify",
        find: "return n * 10",
        replace: "return n * 11",
      },
    ],
    expected: {
      mustTriggerTests: ["packages/domain/test/barrel.test.ts"],
      mustNotTriggerTests: [
        "packages/domain/test/pricing.test.ts",
        "packages/domain/test/tax.test.ts",
      ],
      failOpenScope: "none",
    },
  },
  {
    id: "tp-13-aliased-reexport",
    category: "tp_barrel_and_alias",
    description:
      "Aliased reexport computeVatCents as computeAliasedVat preserves symbol provenance",
    mutations: [
      {
        path: "packages/domain/src/reexport-alias.ts",
        action: "modify",
        find: 'export { computeVatCents as computeAliasedVat } from "./tax"',
        replace:
          'import { computeVatCents } from "./tax"\nexport function computeAliasedVat(v: number, c: "NL" | "BE" | "DE") { return computeVatCents(v, c) }',
      },
    ],
    expected: {
      mustTriggerTests: ["packages/domain/test/aliased.test.ts"],
      mustNotTriggerTests: [
        "packages/domain/test/tax.test.ts",
        "packages/domain/test/pricing.test.ts",
      ],
      failOpenScope: "none",
    },
  },
  {
    id: "tp-14-private-helper-used-by-export",
    category: "tp_private_helper_and_side_effect",
    description:
      "Modifying private helper formatInternalAuditNote dirties ONLY calculateMonthlyLease, NOT calculateQuote",
    mutations: [
      {
        path: "packages/domain/src/pricing.ts",
        action: "modify",
        find: 'return "AUDIT:" + String(total)',
        replace: 'return "AUDIT_V2:" + String(total)',
      },
    ],
    expected: {
      mustTriggerTests: [
        "packages/domain/test/pricing.test.ts",
        "apps/web-app/test/unit/usePricing.test.ts",
        "apps/web-app/test/component/VehicleFinanceCard.spec.ts",
        "apps/web-app/test/component/VehicleDetailShell.spec.ts",
      ],
      mustNotTriggerTests: [
        "apps/web-app/test/unit/serverCheckout.test.ts",
        "apps/api-server/test/unit/quoteService.test.ts",
        "apps/api-server/test/unit/quotesRoute.test.ts",
        "apps/web-app/test/unit/checkout-diamond-half-mocked.test.ts",
      ],
      failOpenScope: "none",
    },
  },
  {
    id: "tp-15-private-helper-tax-clampRate",
    category: "tp_private_helper_and_side_effect",
    description: "Private helper clampRate dirties computeVatCents but NOT sibling getTaxLabel",
    mutations: [
      {
        path: "packages/domain/src/tax.ts",
        action: "modify",
        find: "return Math.max(0, Math.min(0.5, rate))",
        replace: "return Math.max(0, Math.min(0.45, rate))",
      },
    ],
    expected: {
      mustTriggerTests: [
        "packages/domain/test/tax.test.ts",
        "packages/domain/test/aliased.test.ts",
        "packages/domain/test/pricing.test.ts",
      ],
      mustNotTriggerTests: [
        "packages/domain/test/validation.test.ts",
        "packages/domain/test/barrel.test.ts",
      ],
      failOpenScope: "none",
    },
  },
  {
    id: "tp-16-module-top-level-side-effect",
    category: "tp_private_helper_and_side_effect",
    description: "Top-level side effect edit (__module_init__) triggers side-effect importer test",
    mutations: [
      {
        path: "packages/domain/src/side-effects.ts",
        action: "modify",
        find: 'GLOBAL_BOOT_REGISTRY.push("domain-v1")',
        replace: 'GLOBAL_BOOT_REGISTRY.push("domain-v2")',
      },
    ],
    expected: {
      mustTriggerTests: ["packages/domain/test/side-effects.test.ts"],
      mustNotTriggerTests: [
        "packages/domain/test/pricing.test.ts",
        "packages/domain/test/barrel.test.ts",
      ],
      failOpenScope: "none",
    },
  },
  {
    id: "tp-17-partial-mock-importOriginal",
    category: "tp_mock_partial_and_spyon",
    description: "Partial mock using importOriginal MUST still trigger when @lab/domain changes",
    mutations: [
      {
        path: "packages/domain/src/pricing.ts",
        action: "modify",
        find: "return n < 0 ? 0 : n",
        replace: "return n <= 0 ? 0 : n",
      },
    ],
    expected: {
      mustTriggerTests: [
        "apps/web-app/test/unit/usePricing-partial-mock.test.ts",
        "apps/web-app/test/unit/usePricing-spyon.test.ts",
        "apps/web-app/test/unit/checkout-diamond-half-mocked.test.ts",
      ],
      mustNotTriggerTests: [
        "apps/web-app/test/unit/usePricing-mocked-direct.test.ts",
        "apps/web-app/test/unit/cart-mocked-transitive.test.ts",
      ],
      failOpenScope: "none",
    },
  },
  {
    id: "tp-18-diamond-half-mocked-unmocked-branch",
    category: "tp_mock_partial_and_spyon",
    description:
      "Diamond test mocks cart.ts but imports calculateQuote directly — runtime change MUST still trigger it",
    mutations: [
      {
        path: "packages/domain/src/pricing.ts",
        action: "modify",
        find: "const subtotalCents = clampNonNegative(req.basePriceCents - req.discountCents)",
        replace:
          "const subtotalCents = clampNonNegative(req.basePriceCents - Math.max(0, req.discountCents))",
      },
    ],
    expected: {
      mustTriggerTests: [
        "apps/web-app/test/unit/checkout-diamond-half-mocked.test.ts",
        "apps/web-app/test/unit/usePricing.test.ts",
      ],
      mustNotTriggerTests: [
        "apps/web-app/test/unit/usePricing-mocked-direct.test.ts",
        "apps/web-app/test/unit/cart-mocked-transitive.test.ts",
      ],
      failOpenScope: "none",
    },
  },
  {
    id: "tp-19-nitro-server-api-checkout",
    category: "tp_api_and_backend",
    description:
      "Nitro server/api/checkout.post.ts edit triggers serverCheckout unit test + composable + checkout E2E",
    mutations: [
      {
        path: "apps/web-app/server/api/checkout.post.ts",
        action: "modify",
        find: "return { ok: quote.totalCents >= CHECKOUT_MIN_CENTS, quote }",
        replace: "return { ok: quote.totalCents > CHECKOUT_MIN_CENTS, quote }",
      },
    ],
    expected: {
      mustTriggerTests: ["apps/web-app/test/unit/serverCheckout.test.ts"],
      mustNotTriggerTests: [
        "apps/web-app/test/unit/serverVehicles.test.ts",
        "apps/admin-portal/test/unit/statsApi.test.ts",
      ],
      mustTriggerRoutes: ["/api/checkout", "/checkout"],
      expectedE2eMustInclude: ["apps/web-app/tests/e2e/checkout.spec.ts"],
      failOpenScope: "none",
    },
  },
  {
    id: "tp-20-nitro-server-api-vehicles",
    category: "tp_api_and_backend",
    description:
      "Nitro server/api/vehicles.get.ts edit triggers serverVehicles + CatalogPage + catalog E2E",
    mutations: [
      {
        path: "apps/web-app/server/api/vehicles.get.ts",
        action: "modify",
        find: "return filterVehicles([], {}).slice(0, DEFAULT_VEHICLE_LIMIT)",
        replace: "return filterVehicles([], {}).slice(0, Math.max(1, DEFAULT_VEHICLE_LIMIT))",
      },
    ],
    expected: {
      mustTriggerTests: [
        "apps/web-app/test/unit/serverVehicles.test.ts",
        "apps/web-app/test/component/CatalogPage.spec.ts",
      ],
      mustNotTriggerTests: [
        "apps/web-app/test/unit/serverCheckout.test.ts",
        "apps/web-app/test/unit/serverDealers.test.ts",
      ],
      mustTriggerRoutes: ["/api/vehicles", "/catalog"],
      expectedE2eMustInclude: ["apps/web-app/tests/e2e/catalog.spec.ts"],
      failOpenScope: "none",
    },
  },
  {
    id: "tp-21-nitro-server-dealers-live-vs-mocked-e2e",
    category: "tp_api_and_backend",
    description:
      "server/api/dealers.get.ts edit prioritizes dealers-live.spec.ts over dealers-mocked.spec.ts",
    mutations: [
      {
        path: "apps/web-app/server/api/dealers.get.ts",
        action: "modify",
        find: "return { dealers: [], limit: MAX_DEALERS_PER_PAGE }",
        replace: "return { dealers: [], limit: MAX_DEALERS_PER_PAGE - 1 }",
      },
    ],
    expected: {
      mustTriggerTests: ["apps/web-app/test/unit/serverDealers.test.ts"],
      mustNotTriggerTests: ["apps/web-app/test/unit/serverVehicles.test.ts"],
      mustTriggerRoutes: ["/api/dealers", "/dealers"],
      expectedE2eMustInclude: ["apps/web-app/tests/e2e/dealers-live.spec.ts"],
      expectedE2eMustExclude: [
        "apps/web-app/tests/e2e/dealers-mocked.spec.ts",
        "apps/web-app/tests/e2e/faq.spec.ts",
      ],
      failOpenScope: "none",
    },
  },
  {
    id: "tp-22-backend-contract-runtime-const",
    category: "tp_api_and_backend",
    description:
      "Runtime constant DEFAULT_VEHICLE_LIMIT in @lab/contracts triggers filtersStore, serverVehicles, CatalogPage",
    mutations: [
      {
        path: "packages/contracts/src/vehicle.ts",
        action: "modify",
        find: "export const DEFAULT_VEHICLE_LIMIT = 24",
        replace: "export const DEFAULT_VEHICLE_LIMIT = 36",
      },
    ],
    expected: {
      mustTriggerTests: [
        "apps/web-app/test/unit/serverVehicles.test.ts",
        "apps/web-app/test/component/CatalogPage.spec.ts",
      ],
      mustNotTriggerTests: [
        "apps/web-app/test/unit/typeOnlyConsumer.test.ts",
        "apps/api-server/test/unit/dealerService.test.ts",
      ],
      failOpenScope: "none",
    },
  },
  {
    id: "tp-23-backend-api-server-service",
    category: "tp_api_and_backend",
    description:
      "Backend api-server service edit triggers only api-server consumers, NOT web-app or admin-portal",
    mutations: [
      {
        path: "apps/api-server/src/services/dealerService.ts",
        action: "modify",
        find: "return MAX_DEALERS_PER_PAGE",
        replace: "return MAX_DEALERS_PER_PAGE + 5",
      },
    ],
    expected: {
      mustTriggerTests: [
        "apps/api-server/test/unit/dealerService.test.ts",
        "apps/api-server/test/unit/dealersRoute.test.ts",
      ],
      mustNotTriggerTests: [
        "apps/api-server/test/unit/quoteService.test.ts",
        "apps/web-app/test/unit/serverDealers.test.ts",
        "apps/admin-portal/test/unit/adminAuth.test.ts",
      ],
      failOpenScope: "none",
    },
  },
  {
    id: "tp-24-style-only-vue-scoped",
    category: "tp_style_only",
    description: "Vue <style scoped> edit triggers component tests ONLY, NOT unit tests",
    mutations: [
      {
        path: "apps/web-app/app/components/PriceLineItem.vue",
        action: "modify",
        find: "justify-content: space-between;",
        replace: "justify-content: flex-start;\n  gap: 12px;",
      },
    ],
    expected: {
      expectStyleOnly: true,
      mustTriggerTests: [
        "apps/web-app/test/component/PriceLineItem.spec.ts",
        "apps/web-app/test/component/PriceSummary.spec.ts",
        "apps/web-app/test/component/CheckoutPanel.spec.ts",
        "apps/web-app/test/component/CheckoutPage.spec.ts",
      ],
      mustNotTriggerTests: [
        "apps/web-app/test/unit/cart.test.ts",
        "apps/web-app/test/unit/usePricing.test.ts",
        "packages/domain/test/pricing.test.ts",
      ],
      failOpenScope: "none",
    },
  },
  {
    id: "tp-25-style-only-theme-css",
    category: "tp_style_only",
    description:
      "Theme CSS colour.css edit propagates style edge through theme/index.css to UI & app component tests",
    mutations: [
      {
        path: "packages/theme/src/colour.css",
        action: "modify",
        find: "--brand-primary: #ff5500;",
        replace: "--brand-primary: #e04800;",
      },
    ],
    expected: {
      expectStyleOnly: true,
      mustTriggerTests: [
        "packages/ui/src/components/UiPriceTag.spec.ts",
        "packages/ui/src/components/UiButton.spec.ts",
      ],
      mustNotTriggerTests: [
        "packages/domain/test/pricing.test.ts",
        "apps/api-server/test/unit/quoteService.test.ts",
      ],
      failOpenScope: "none",
    },
  },
  {
    id: "tp-26-admin-portal-isolated-change",
    category: "tp_direct",
    description:
      "Edit inside admin-portal triggers only admin-portal tests, leaving web-app and api-server untouched",
    mutations: [
      {
        path: "apps/admin-portal/app/composables/useAdminMetrics.ts",
        action: "modify",
        find: "const formatRevenue = (cents: number) => formatEuro(cents)",
        replace: "const formatRevenue = (cents: number) => formatEuro(Math.round(cents))",
      },
    ],
    expected: {
      mustTriggerTests: [
        "apps/admin-portal/test/unit/metrics.test.ts",
        "apps/admin-portal/test/component/RevenueWidget.spec.ts",
      ],
      mustNotTriggerTests: [
        "apps/admin-portal/test/unit/inventory.test.ts",
        "apps/web-app/test/unit/cart.test.ts",
        "apps/api-server/test/unit/quoteService.test.ts",
      ],
      mustTriggerRoutes: ["/"],
      expectedE2eMustInclude: ["apps/admin-portal/tests/e2e/admin-dashboard.spec.ts"],
      expectedE2eMustExclude: ["apps/admin-portal/tests/e2e/admin-inventory.spec.ts"],
      failOpenScope: "none",
    },
  },
  {
    id: "tp-27-ui-toast-store-cross-feature",
    category: "tp_deep_chain",
    description:
      "Shared UI toast store edit hits UiToastBanner, useNotifications, useCheckoutFlow, CheckoutPanel, CheckoutPage",
    mutations: [
      {
        path: "packages/ui/src/stores/toast.ts",
        action: "modify",
        find: "messages.value.push(msg)",
        replace: "if (msg.trim()) messages.value.push(msg.trim())",
      },
    ],
    expected: {
      mustTriggerTests: [
        "packages/ui/src/components/UiToastBanner.spec.ts",
        "apps/web-app/test/unit/notifications.test.ts",
        "apps/web-app/test/component/CheckoutPanel.spec.ts",
        "apps/web-app/test/component/CheckoutPage.spec.ts",
      ],
      mustNotTriggerTests: [
        "packages/ui/src/components/UiButton.spec.ts",
        "apps/web-app/test/unit/cart.test.ts",
      ],
      mustTriggerRoutes: ["/checkout", "/saved"],
      failOpenScope: "none",
    },
  },
  {
    id: "tp-28-new-test-file-created",
    category: "tp_file_lifecycle",
    description: "Creating a new unit test file triggers that new test file cleanly",
    mutations: [
      {
        path: "packages/domain/test/new-smoke.test.ts",
        action: "create",
        replace: `import { describe, it, expect } from "vitest"\nimport { slugifyTitle } from "../src/formatting"\ndescribe("new", () => { it("ok", () => expect(slugifyTitle("A B")).toBe("a-b")) })\n`,
      },
    ],
    expected: {
      mustTriggerTests: ["packages/domain/test/new-smoke.test.ts"],
      mustNotTriggerTests: ["packages/domain/test/pricing.test.ts"],
      failOpenScope: "none",
    },
  },
  {
    id: "tp-29-ui-button-used-by-multiple-components",
    category: "tp_nuxt_auto_import",
    description:
      "UiButton.vue edit triggers CheckoutPanel, AccountProfileForm, and UiButton.spec.ts",
    mutations: [
      {
        path: "packages/ui/src/components/UiButton.vue",
        action: "modify",
        find: '<button class="ui-btn"',
        replace: '<button type="button" class="ui-btn"',
      },
    ],
    expected: {
      mustTriggerTests: [
        "packages/ui/src/components/UiButton.spec.ts",
        "apps/web-app/test/component/CheckoutPanel.spec.ts",
        "apps/web-app/test/component/CheckoutPage.spec.ts",
        "apps/web-app/test/component/AccountProfileForm.spec.ts",
      ],
      mustNotTriggerTests: [
        "packages/ui/src/components/UiPriceTag.spec.ts",
        "apps/web-app/test/component/CatalogPage.spec.ts",
      ],
      failOpenScope: "none",
    },
  },

  // =========================================================================
  // TRUE NEGATIVES / FALSE-POSITIVE TRAPS (24 scenarios)
  // =========================================================================
  {
    id: "tn-01-unused-sibling-export-in-pricing",
    category: "tn_unused_sibling_and_barrel",
    description:
      "Editing unused export calculateDiscountRate in pricing.ts triggers ZERO consumers of calculateQuote",
    mutations: [
      {
        path: "packages/domain/src/pricing.ts",
        action: "modify",
        find: "return Math.min(1, clampNonNegative(discountCents) / baseCents)",
        replace: "return Math.min(0.95, clampNonNegative(discountCents) / baseCents)",
      },
    ],
    expected: {
      mustTriggerTests: [],
      mustNotTriggerTests: [
        "packages/domain/test/pricing.test.ts",
        "apps/web-app/test/unit/usePricing.test.ts",
        "apps/web-app/test/unit/cart.test.ts",
        "apps/web-app/test/component/CheckoutPage.spec.ts",
        "apps/api-server/test/unit/quoteService.test.ts",
      ],
      failOpenScope: "none",
    },
  },
  {
    id: "tn-02-unused-sibling-export-getTaxLabel",
    category: "tn_unused_sibling_and_barrel",
    description:
      "Editing getTaxLabel triggers ONLY tax.test.ts, NOT pricing.test.ts or aliased.test.ts",
    mutations: [
      {
        path: "packages/domain/src/tax.ts",
        action: "modify",
        find: 'return country === "DE" ? "MwSt 19%" : "BTW 21%"',
        replace: 'return country === "DE" ? "MwSt. 19%" : "BTW 21%"',
      },
    ],
    expected: {
      mustTriggerTests: ["packages/domain/test/tax.test.ts"],
      mustNotTriggerTests: [
        "packages/domain/test/pricing.test.ts",
        "packages/domain/test/aliased.test.ts",
        "apps/web-app/test/unit/usePricing.test.ts",
        "apps/web-app/test/unit/cart.test.ts",
      ],
      failOpenScope: "none",
    },
  },
  {
    id: "tn-03-barrel-sibling-file-barrel-b",
    category: "tn_unused_sibling_and_barrel",
    description:
      "Editing barrel-b.ts re-exported via index.ts MUST NOT trigger barrel.test.ts (which imports computeAlphaScore)",
    mutations: [
      {
        path: "packages/domain/src/barrel-b.ts",
        action: "modify",
        find: "return n * 20",
        replace: "return n * 25",
      },
    ],
    expected: {
      mustTriggerTests: [],
      mustNotTriggerTests: [
        "packages/domain/test/barrel.test.ts",
        "packages/domain/test/pricing.test.ts",
        "apps/web-app/test/unit/usePricing.test.ts",
      ],
      failOpenScope: "none",
    },
  },
  {
    id: "tn-04-barrel-sibling-symbol-same-file",
    category: "tn_unused_sibling_and_barrel",
    description:
      "Editing computeAlphaLabel in barrel-a.ts MUST NOT trigger barrel.test.ts (imports computeAlphaScore)",
    mutations: [
      {
        path: "packages/domain/src/barrel-a.ts",
        action: "modify",
        find: 'return "alpha-" + String(n)',
        replace: 'return "alpha_v2-" + String(n)',
      },
    ],
    expected: {
      mustTriggerTests: [],
      mustNotTriggerTests: ["packages/domain/test/barrel.test.ts"],
      failOpenScope: "none",
    },
  },
  {
    id: "tn-05-barrel-reexport-formatting-only",
    category: "tn_unused_sibling_and_barrel",
    description: "Adding comment/whitespace in barrel index.ts triggers ZERO tests",
    mutations: [
      {
        path: "packages/domain/src/index.ts",
        action: "modify",
        find: 'export * from "./pricing"',
        replace: '// Domain barrel\nexport * from "./pricing"',
      },
    ],
    expected: {
      mustTriggerTests: [],
      mustNotTriggerTests: [
        "packages/domain/test/pricing.test.ts",
        "packages/domain/test/barrel.test.ts",
        "apps/web-app/test/unit/usePricing.test.ts",
      ],
      failOpenScope: "none",
    },
  },
  {
    id: "tn-06-type-only-interface-edit-contracts",
    category: "tn_type_only",
    description:
      "Adding optional property to VehicleDTO interface triggers typecheck ONLY, zero runtime tests",
    mutations: [
      {
        path: "packages/contracts/src/vehicle.ts",
        action: "modify",
        find: "  year: number\n}",
        replace: "  year: number\n  mileageKm?: number\n}",
      },
    ],
    expected: {
      mustTriggerTests: [],
      mustNotTriggerTests: [
        "apps/web-app/test/unit/typeOnlyConsumer.test.ts",
        "apps/web-app/test/unit/catalogStore.test.ts",
        "apps/web-app/test/component/VehicleCard.spec.ts",
        "apps/api-server/test/unit/vehicleService.test.ts",
        "apps/admin-portal/test/unit/inventory.test.ts",
      ],
      mustTriggerTypecheckFiles: [
        "apps/web-app/test/unit/typeOnlyConsumer.test.ts",
        "apps/web-app/app/stores/catalog.ts",
        "apps/api-server/src/services/vehicleService.ts",
      ],
      failOpenScope: "none",
    },
  },
  {
    id: "tn-07-type-only-quote-breakdown-edit",
    category: "tn_type_only",
    description:
      "Adding optional field to QuoteBreakdown interface triggers typecheck ONLY, zero Vitest/Playwright runs",
    mutations: [
      {
        path: "packages/contracts/src/pricing.ts",
        action: "modify",
        find: '  currency: "EUR"\n}',
        replace: '  currency: "EUR"\n  note?: string\n}',
      },
    ],
    expected: {
      mustTriggerTests: [],
      mustNotTriggerTests: [
        "apps/web-app/test/unit/typeOnlyConsumer.test.ts",
        "apps/web-app/test/unit/usePricing.test.ts",
        "packages/domain/test/pricing.test.ts",
      ],
      mustTriggerTypecheckFiles: [
        "apps/web-app/test/unit/typeOnlyConsumer.test.ts",
        "apps/web-app/app/composables/usePricing.ts",
      ],
      failOpenScope: "none",
    },
  },
  {
    id: "tn-08-type-annotation-refactor-in-runtime-fn",
    category: "tn_type_only",
    description:
      "Changing TS type annotation / `as` cast inside calculateQuote without changing runtime JS triggers typecheck only",
    mutations: [
      {
        path: "packages/domain/src/pricing.ts",
        action: "modify",
        find: "export function calculateQuote(req: QuoteRequest): QuoteBreakdown {",
        replace: "export function calculateQuote(req: Readonly<QuoteRequest>): QuoteBreakdown {",
      },
    ],
    expected: {
      mustTriggerTests: [],
      mustNotTriggerTests: [
        "packages/domain/test/pricing.test.ts",
        "apps/web-app/test/unit/usePricing.test.ts",
        "apps/web-app/test/unit/cart.test.ts",
        "apps/api-server/test/unit/quoteService.test.ts",
      ],
      mustTriggerTypecheckFiles: ["packages/domain/test/pricing.test.ts"],
      failOpenScope: "none",
    },
  },
  {
    id: "tn-09-type-only-importer-ignores-value-change",
    category: "tn_type_only",
    description:
      "Runtime value edit in normalizeCountryCode must NOT trigger typeOnlyConsumer.test.ts",
    mutations: [
      {
        path: "packages/contracts/src/pricing.ts",
        action: "modify",
        find: 'if (upper === "BE" || upper === "DE") return upper',
        replace: 'if (upper === "BE") return "BE"; if (upper === "DE") return "DE"',
      },
    ],
    expected: {
      mustTriggerTests: [
        "apps/api-server/test/unit/quoteService.test.ts",
        "apps/api-server/test/unit/quotesRoute.test.ts",
      ],
      mustNotTriggerTests: [
        "apps/web-app/test/unit/typeOnlyConsumer.test.ts",
        "apps/web-app/test/unit/cart.test.ts",
      ],
      failOpenScope: "none",
    },
  },
  {
    id: "tn-10-direct-vi-mock-boundary",
    category: "tn_mock_boundary",
    description: "Direct full vi.mock('@lab/domain') blocks usePricing-mocked-direct.test.ts",
    mutations: [
      {
        path: "packages/domain/src/pricing.ts",
        action: "modify",
        find: "export function calculateQuote(req: QuoteRequest): QuoteBreakdown {",
        replace:
          "export function calculateQuote(req: QuoteRequest): QuoteBreakdown {\n  const _extra = 1",
      },
    ],
    expected: {
      mustTriggerTests: ["apps/web-app/test/unit/usePricing.test.ts"],
      mustNotTriggerTests: [
        "apps/web-app/test/unit/usePricing-mocked-direct.test.ts",
        "apps/web-app/test/unit/cart-mocked-transitive.test.ts",
      ],
      failOpenScope: "none",
    },
  },
  {
    id: "tn-11-transitive-vi-mock-boundary",
    category: "tn_mock_boundary",
    description:
      "Transitive full vi.mock('usePricing') in cart-mocked-transitive blocks tax.ts leaf edits",
    mutations: [
      {
        path: "packages/domain/src/tax.ts",
        action: "modify",
        find: "const rate = clampRate(VAT_RATES[country])",
        replace: "const rate = clampRate(VAT_RATES[country] ?? 0.21)",
      },
    ],
    expected: {
      mustTriggerTests: ["apps/web-app/test/unit/cart.test.ts"],
      mustNotTriggerTests: [
        "apps/web-app/test/unit/cart-mocked-transitive.test.ts",
        "apps/web-app/test/unit/usePricing-mocked-direct.test.ts",
      ],
      failOpenScope: "none",
    },
  },
  {
    id: "tn-12-comment-only-ts-line",
    category: "tn_comments_and_formatting",
    description: "Single-line & block comment addition in TS triggers ZERO tests",
    mutations: [
      {
        path: "packages/domain/src/pricing.ts",
        action: "modify",
        find: "export function calculateQuote(req: QuoteRequest): QuoteBreakdown {",
        replace:
          "/** Calculates total price with VAT */\nexport function calculateQuote(req: QuoteRequest): QuoteBreakdown {\n  // keep non-negative",
      },
    ],
    expected: {
      mustTriggerTests: [],
      mustNotTriggerTests: [
        "packages/domain/test/pricing.test.ts",
        "apps/web-app/test/unit/usePricing.test.ts",
        "apps/web-app/test/unit/cart.test.ts",
      ],
      failOpenScope: "none",
    },
  },
  {
    id: "tn-13-formatting-only-ts",
    category: "tn_comments_and_formatting",
    description:
      "Whitespace, newlines, quotes, and semicolons reformatting in TS triggers ZERO tests",
    mutations: [
      {
        path: "packages/domain/src/formatting.ts",
        action: "modify",
        find: 'export function formatEuro(cents: number): string {\n  const euros = (cents / 100).toFixed(2)\n  return "EUR " + euros\n}',
        replace:
          "export function formatEuro(\n  cents: number,\n): string {\n  const euros = (cents / 100).toFixed(2);\n  return 'EUR ' + euros;\n}",
      },
    ],
    expected: {
      mustTriggerTests: [],
      mustNotTriggerTests: [
        "apps/web-app/test/unit/formatters.test.ts",
        "apps/web-app/test/component/VehicleCard.spec.ts",
        "apps/admin-portal/test/unit/metrics.test.ts",
      ],
      failOpenScope: "none",
    },
  },
  {
    id: "tn-14-comment-only-vue-template",
    category: "tn_comments_and_formatting",
    description: "HTML comment inside Vue <template> triggers ZERO tests",
    mutations: [
      {
        path: "apps/web-app/app/components/CheckoutPanel.vue",
        action: "modify",
        find: '<section class="checkout-panel">',
        replace: '<!-- main checkout panel -->\n  <section class="checkout-panel">',
      },
    ],
    expected: {
      mustTriggerTests: [],
      mustNotTriggerTests: [
        "apps/web-app/test/component/CheckoutPanel.spec.ts",
        "apps/web-app/test/component/CheckoutPage.spec.ts",
      ],
      failOpenScope: "none",
    },
  },
  {
    id: "tn-15-comment-only-css-style",
    category: "tn_comments_and_formatting",
    description: "CSS comment inside <style scoped> or .css file triggers ZERO tests",
    mutations: [
      {
        path: "packages/theme/src/colour.css",
        action: "modify",
        find: ":root {",
        replace: "/* Brand palette */\n:root {",
      },
    ],
    expected: {
      mustTriggerTests: [],
      mustNotTriggerTests: [
        "packages/ui/src/components/UiPriceTag.spec.ts",
        "packages/ui/src/components/UiButton.spec.ts",
      ],
      failOpenScope: "none",
    },
  },
  {
    id: "tn-16-dead-private-function-edit",
    category: "tn_dead_code_and_docs",
    description: "Editing unexported unused function neverExportedOrCalled triggers ZERO tests",
    mutations: [
      {
        path: "packages/domain/src/dead-code.ts",
        action: "modify",
        find: "return x * 42",
        replace: "return x * 99",
      },
    ],
    expected: {
      mustTriggerTests: [],
      mustNotTriggerTests: [
        "packages/domain/test/pricing.test.ts",
        "packages/domain/test/barrel.test.ts",
      ],
      failOpenScope: "none",
    },
  },
  {
    id: "tn-17-dead-private-helper-in-tax",
    category: "tn_dead_code_and_docs",
    description: "Editing unusedTaxHelper in tax.ts triggers ZERO tests",
    mutations: [
      {
        path: "packages/domain/src/tax.ts",
        action: "modify",
        find: "return input * 2",
        replace: "return input * 3",
      },
    ],
    expected: {
      mustTriggerTests: [],
      mustNotTriggerTests: [
        "packages/domain/test/tax.test.ts",
        "packages/domain/test/pricing.test.ts",
      ],
      failOpenScope: "none",
    },
  },
  {
    id: "tn-18-orphan-export-not-in-barrel",
    category: "tn_dead_code_and_docs",
    description:
      "Editing orphanUtility (exported in dead-code.ts, not imported anywhere) triggers ZERO tests",
    mutations: [
      {
        path: "packages/domain/src/dead-code.ts",
        action: "modify",
        find: "return input.trim()",
        replace: "return input.trim().toLowerCase()",
      },
    ],
    expected: {
      mustTriggerTests: [],
      mustNotTriggerTests: [
        "packages/domain/test/pricing.test.ts",
        "apps/web-app/test/unit/cart.test.ts",
      ],
      failOpenScope: "none",
    },
  },
  {
    id: "tn-19-docs-readme-edit",
    category: "tn_dead_code_and_docs",
    description:
      "Editing README.md or docs/architecture.md triggers ZERO tests and does NOT fail-open",
    mutations: [
      {
        path: "README.md",
        action: "modify",
        find: "# Blast Radius Lab Monorepo",
        replace: "# Blast Radius Lab Monorepo\nUpdated docs.",
      },
      {
        path: "docs/architecture.md",
        action: "modify",
        find: "# Architecture Notes",
        replace: "# Architecture Notes\nMore notes.",
      },
    ],
    expected: {
      mustTriggerTests: [],
      mustNotTriggerTests: [
        "packages/domain/test/pricing.test.ts",
        "apps/web-app/test/unit/cart.test.ts",
      ],
      failOpenScope: "none",
    },
  },
  {
    id: "tn-20-cross-app-isolation-web-to-admin",
    category: "tn_cross_app_isolation",
    description:
      "Changing web-app PromoWidget1.vue leaves admin-portal and api-server completely untouched",
    mutations: [
      {
        path: "apps/web-app/app/components/PromoWidget1.vue",
        action: "modify",
        find: "{{ props.label }}",
        replace: "{{ props.label.toUpperCase() }}",
      },
    ],
    expected: {
      mustTriggerTests: ["apps/web-app/test/component/PromoWidget1.spec.ts"],
      mustNotTriggerTests: [
        "apps/web-app/test/component/PromoWidget2.spec.ts",
        "apps/admin-portal/test/component/AdminHeader.spec.ts",
        "apps/api-server/test/unit/quoteService.test.ts",
      ],
      mustTriggerRoutes: ["/"],
      expectedE2eMustInclude: ["apps/web-app/tests/e2e/home.spec.ts"],
      expectedE2eMustExclude: ["apps/admin-portal/tests/e2e/admin-dashboard.spec.ts"],
      failOpenScope: "none",
    },
  },
  {
    id: "tn-21-unrelated-e2e-page-isolation",
    category: "tn_cross_app_isolation",
    description: "Changing faq.vue triggers only faq.spec.ts in E2E, not checkout or catalog",
    mutations: [
      {
        path: "apps/web-app/app/pages/faq.vue",
        action: "modify",
        find: "FAQ",
        replace: "Frequently Asked Questions",
      },
    ],
    expected: {
      mustTriggerTests: [],
      mustNotTriggerTests: [
        "apps/web-app/test/unit/cart.test.ts",
        "apps/web-app/test/component/CheckoutPage.spec.ts",
      ],
      mustTriggerRoutes: ["/faq"],
      expectedE2eMustInclude: ["apps/web-app/tests/e2e/faq.spec.ts"],
      expectedE2eMustExclude: [
        "apps/web-app/tests/e2e/checkout.spec.ts",
        "apps/web-app/tests/e2e/catalog.spec.ts",
      ],
      failOpenScope: "none",
    },
  },
  {
    id: "tn-22-test-file-self-edit-isolated",
    category: "tn_cross_app_isolation",
    description: "Editing a single unit test triggers ONLY that test file",
    mutations: [
      {
        path: "apps/web-app/test/unit/extra-unit-1.test.ts",
        action: "modify",
        find: 'expect(slugifyTitle("Test 1")).toBe("test-1")',
        replace: 'expect(slugifyTitle("Test 1!")).toBe("test-1")',
      },
    ],
    expected: {
      mustTriggerTests: ["apps/web-app/test/unit/extra-unit-1.test.ts"],
      mustNotTriggerTests: [
        "apps/web-app/test/unit/extra-unit-2.test.ts",
        "apps/web-app/test/unit/cart.test.ts",
      ],
      failOpenScope: "none",
    },
  },
  {
    id: "tn-23-domain-helper-isolated-pair",
    category: "tn_unused_sibling_and_barrel",
    description: "Editing catalog-helper-3.ts triggers ONLY catalog-helper-3.test.ts",
    mutations: [
      {
        path: "packages/domain/src/catalog-helper-3.ts",
        action: "modify",
        find: 'return "3:" + v',
        replace: 'return "v3:" + v',
      },
    ],
    expected: {
      mustTriggerTests: ["packages/domain/test/catalog-helper-3.test.ts"],
      mustNotTriggerTests: [
        "packages/domain/test/catalog-helper-1.test.ts",
        "packages/domain/test/catalog-helper-2.test.ts",
        "packages/domain/test/pricing.test.ts",
      ],
      failOpenScope: "none",
    },
  },
  {
    id: "tn-24-diamond-half-mocked-runtime-vs-mock",
    category: "tp_diamond",
    description:
      "Diamond test mocks cart.ts but directly imports calculateQuote — changing calculateQuote triggers it, changing cart.ts does NOT",
    mutations: [
      {
        path: "apps/web-app/app/stores/cart.ts",
        action: "modify",
        find: "discountCents = 0",
        replace: "discountCents = 1",
      },
    ],
    expected: {
      mustTriggerTests: [
        "apps/web-app/test/unit/cart.test.ts",
        "apps/web-app/test/unit/checkoutStore.test.ts",
      ],
      mustNotTriggerTests: [
        "apps/web-app/test/unit/checkout-diamond-half-mocked.test.ts",
        "apps/web-app/test/unit/usePricing.test.ts",
      ],
      failOpenScope: "none",
    },
  },

  // =========================================================================
  // FAIL-OPEN TRIGGERS (14 scenarios: 8 global + 6 scoped)
  // =========================================================================
  {
    id: "fo-01-global-package-lock",
    category: "fail_open_global",
    description: "Root package-lock.json change triggers global fail-open",
    mutations: [
      {
        path: "package-lock.json",
        action: "modify",
        find: '"lockfileVersion": 3',
        replace: '"lockfileVersion": 3, "updated": true',
      },
    ],
    expected: {
      mustTriggerTests: [
        "packages/domain/test/pricing.test.ts",
        "apps/web-app/test/unit/cart.test.ts",
        "apps/admin-portal/test/unit/adminAuth.test.ts",
        "apps/api-server/test/unit/quoteService.test.ts",
      ],
      mustNotTriggerTests: [],
      failOpenScope: "global",
    },
  },
  {
    id: "fo-02-global-root-package-json",
    category: "fail_open_global",
    description: "Root package.json change triggers global fail-open",
    mutations: [
      {
        path: "package.json",
        action: "modify",
        find: '"test:e2e": "playwright test"',
        replace: '"test:e2e": "playwright test --reporter=list"',
      },
    ],
    expected: {
      mustTriggerTests: [
        "apps/web-app/test/unit/cart.test.ts",
        "apps/admin-portal/test/unit/adminAuth.test.ts",
      ],
      mustNotTriggerTests: [],
      failOpenScope: "global",
    },
  },
  {
    id: "fo-03-global-turbo-json",
    category: "fail_open_global",
    description: "turbo.json change triggers global fail-open",
    mutations: [
      {
        path: "turbo.json",
        action: "modify",
        find: '"build": {\n      "dependsOn": [\n        "^build"\n      ]\n    }',
        replace:
          '"build": {\n      "dependsOn": [\n        "^build"\n      ],\n      "outputs": ["dist/**"]\n    }',
      },
    ],
    expected: {
      mustTriggerTests: [
        "apps/web-app/test/unit/cart.test.ts",
        "apps/api-server/test/unit/quoteService.test.ts",
      ],
      mustNotTriggerTests: [],
      failOpenScope: "global",
    },
  },
  {
    id: "fo-04-global-tsconfig-base",
    category: "fail_open_global",
    description: "packages/tsconfig/tsconfig.base.json change triggers global fail-open",
    mutations: [
      {
        path: "packages/tsconfig/tsconfig.base.json",
        action: "modify",
        find: '"strict": true',
        replace: '"strict": true,\n    "noUncheckedIndexedAccess": true',
      },
    ],
    expected: {
      mustTriggerTests: [
        "packages/domain/test/pricing.test.ts",
        "apps/admin-portal/test/unit/adminAuth.test.ts",
      ],
      mustNotTriggerTests: [],
      failOpenScope: "global",
    },
  },
  {
    id: "fo-05-global-dotenv",
    category: "fail_open_global",
    description: ".env change triggers global fail-open",
    mutations: [
      {
        path: ".env",
        action: "modify",
        find: "API_BASE_URL=http://localhost:3000",
        replace: "API_BASE_URL=http://localhost:3001",
      },
    ],
    expected: {
      mustTriggerTests: [
        "apps/web-app/test/unit/cart.test.ts",
        "apps/api-server/test/unit/quoteService.test.ts",
      ],
      mustNotTriggerTests: [],
      failOpenScope: "global",
    },
  },
  {
    id: "fo-06-global-github-workflow",
    category: "fail_open_global",
    description: ".github/workflows/ci.yml change triggers global fail-open",
    mutations: [
      {
        path: ".github/workflows/ci.yml",
        action: "modify",
        find: "runs-on: ubuntu-latest",
        replace: "runs-on: ubuntu-24.04",
      },
    ],
    expected: {
      mustTriggerTests: [
        "apps/web-app/test/unit/cart.test.ts",
        "apps/admin-portal/test/unit/adminAuth.test.ts",
      ],
      mustNotTriggerTests: [],
      failOpenScope: "global",
    },
  },
  {
    id: "fo-07-global-root-playwright-config",
    category: "fail_open_global",
    description: "Root playwright.config.ts triggers global fail-open",
    mutations: [
      {
        path: "playwright.config.ts",
        action: "modify",
        find: 'testDir: "./apps"',
        replace: 'testDir: "./apps", retries: 1',
      },
    ],
    expected: {
      mustTriggerTests: [
        "apps/web-app/test/unit/cart.test.ts",
        "apps/admin-portal/test/unit/adminAuth.test.ts",
      ],
      mustNotTriggerTests: [],
      failOpenScope: "global",
    },
  },
  {
    id: "fo-08-global-unmapped-root-script",
    category: "fail_open_global",
    description: "New unmapped root script file triggers global fail-open",
    mutations: [
      {
        path: "ci-bootstrap.mjs",
        action: "create",
        replace: "console.log('boot')\n",
      },
    ],
    expected: {
      mustTriggerTests: [
        "apps/web-app/test/unit/cart.test.ts",
        "apps/api-server/test/unit/quoteService.test.ts",
      ],
      mustNotTriggerTests: [],
      failOpenScope: "global",
    },
  },
  {
    id: "fo-09-scoped-web-app-nuxt-config",
    category: "fail_open_scoped",
    description:
      "apps/web-app/nuxt.config.ts escalates web-app ONLY, NOT admin-portal or api-server",
    mutations: [
      {
        path: "apps/web-app/nuxt.config.ts",
        action: "modify",
        find: 'css: ["@lab/theme"],',
        replace: 'css: ["@lab/theme"],\n  ssr: true,',
      },
    ],
    expected: {
      mustTriggerTests: [
        "apps/web-app/test/unit/cart.test.ts",
        "apps/web-app/test/component/CheckoutPage.spec.ts",
      ],
      mustNotTriggerTests: [
        "apps/admin-portal/test/unit/adminAuth.test.ts",
        "apps/api-server/test/unit/quoteService.test.ts",
      ],
      failOpenScope: "scoped",
      failOpenWorkspaces: ["apps/web-app"],
    },
  },
  {
    id: "fo-10-scoped-web-app-vitest-config",
    category: "fail_open_scoped",
    description: "apps/web-app/vitest.config.ts escalates web-app ONLY",
    mutations: [
      {
        path: "apps/web-app/vitest.config.ts",
        action: "modify",
        find: 'environment: "node"',
        replace: 'environment: "happy-dom"',
      },
    ],
    expected: {
      mustTriggerTests: [
        "apps/web-app/test/unit/cart.test.ts",
        "apps/web-app/test/unit/auth.test.ts",
      ],
      mustNotTriggerTests: [
        "apps/admin-portal/test/unit/adminAuth.test.ts",
        "apps/api-server/test/unit/quoteService.test.ts",
      ],
      failOpenScope: "scoped",
      failOpenWorkspaces: ["apps/web-app"],
    },
  },
  {
    id: "fo-11-scoped-global-middleware",
    category: "fail_open_scoped",
    description: "Nuxt global middleware auth.global.ts escalates web-app ONLY",
    mutations: [
      {
        path: "apps/web-app/app/middleware/auth.global.ts",
        action: "modify",
        find: 'return to.startsWith("/account")',
        replace: 'return to.startsWith("/account") || to.startsWith("/checkout")',
      },
    ],
    expected: {
      mustTriggerTests: [
        "apps/web-app/test/component/CheckoutPage.spec.ts",
        "apps/web-app/test/unit/cart.test.ts",
      ],
      mustNotTriggerTests: [
        "apps/admin-portal/test/unit/adminAuth.test.ts",
        "apps/api-server/test/unit/quoteService.test.ts",
      ],
      failOpenScope: "scoped",
      failOpenWorkspaces: ["apps/web-app"],
    },
  },
  {
    id: "fo-12-scoped-layout-default",
    category: "fail_open_scoped",
    description: "Nuxt root layout default.vue escalates web-app ONLY",
    mutations: [
      {
        path: "apps/web-app/app/layouts/default.vue",
        action: "modify",
        find: '<div class="layout-default">',
        replace: '<div class="layout-default" data-shell="v2">',
      },
    ],
    expected: {
      mustTriggerTests: ["apps/web-app/test/component/CheckoutPage.spec.ts"],
      mustNotTriggerTests: [
        "apps/admin-portal/test/component/AdminHeader.spec.ts",
        "apps/api-server/test/unit/quoteService.test.ts",
      ],
      failOpenScope: "scoped",
      failOpenWorkspaces: ["apps/web-app"],
    },
  },
  {
    id: "fo-13-scoped-dynamic-import-expr",
    category: "fail_open_scoped",
    description:
      "Dynamic import(expr) change in apps/web-app/app/utils/loader.ts escalates web-app ONLY",
    mutations: [
      {
        path: "apps/web-app/app/utils/loader.ts",
        action: "modify",
        find: 'return import("./widgets/" + name)',
        replace: 'return import("./widgets/" + name + ".vue")',
      },
    ],
    expected: {
      mustTriggerTests: ["apps/web-app/test/unit/cart.test.ts"],
      mustNotTriggerTests: [
        "apps/admin-portal/test/unit/adminAuth.test.ts",
        "apps/api-server/test/unit/quoteService.test.ts",
      ],
      failOpenScope: "scoped",
      failOpenWorkspaces: ["apps/web-app"],
    },
  },
  {
    id: "fo-14-scoped-syntax-error-parse-fail-in-domain",
    category: "fail_open_scoped",
    description:
      "Unparseable syntax error in packages/domain cascades scoped fail-open to domain AND all dependent apps",
    mutations: [
      {
        path: "packages/domain/src/pricing.ts",
        action: "modify",
        find: "export function calculateQuote(req: QuoteRequest): QuoteBreakdown {",
        replace: "export function calculateQuote(req: QuoteRequest): QuoteBreakdown {{{{",
      },
    ],
    expected: {
      mustTriggerTests: [
        "packages/domain/test/pricing.test.ts",
        "apps/web-app/test/unit/cart.test.ts",
        "apps/admin-portal/test/unit/inventory.test.ts",
        "apps/api-server/test/unit/quoteService.test.ts",
      ],
      mustNotTriggerTests: [],
      failOpenScope: "scoped",
      failOpenWorkspaces: [
        "packages/domain",
        "packages/ui",
        "apps/web-app",
        "apps/admin-portal",
        "apps/api-server",
      ],
    },
  },
  {
    id: "fo-15-scoped-admin-portal-package-json",
    category: "fail_open_scoped",
    description:
      "apps/admin-portal/package.json escalates admin-portal ONLY, leaving web-app & api-server untouched",
    mutations: [
      {
        path: "apps/admin-portal/package.json",
        action: "modify",
        find: '"version": "0.1.0"',
        replace: '"version": "0.1.1"',
      },
    ],
    expected: {
      mustTriggerTests: [
        "apps/admin-portal/test/unit/adminAuth.test.ts",
        "apps/admin-portal/test/component/AdminHeader.spec.ts",
      ],
      mustNotTriggerTests: [
        "apps/web-app/test/unit/cart.test.ts",
        "apps/api-server/test/unit/quoteService.test.ts",
      ],
      failOpenScope: "scoped",
      failOpenWorkspaces: ["apps/admin-portal"],
    },
  },

  // =========================================================================
  // EXTENDED COVERAGE (18 scenarios: Nitro server/utils, Vue provide/inject,
  // defineAsyncComponent, namespace reexport, circular, CJS require, Prisma
  // model-level, Nuxt plugin, dynamic coverage overlay)
  // =========================================================================
  {
    id: "ext-01-nitro-server-utils-auto-import",
    category: "tp_nuxt_auto_import",
    description:
      "Nitro server/utils/pricingGuard.ts auto-imported into server/api/quote-check.post.ts triggers serverQuoteCheck.test.ts",
    mutations: [
      {
        path: "apps/web-app/server/utils/pricingGuard.ts",
        action: "modify",
        find: "return cents >= 100",
        replace: "return cents >= 500",
      },
    ],
    expected: {
      mustTriggerTests: ["apps/web-app/test/unit/serverQuoteCheck.test.ts"],
      mustNotTriggerTests: ["apps/web-app/test/unit/serverCheckout.test.ts"],
      mustTriggerRoutes: ["/api/quote-check"],
      failOpenScope: "none",
    },
  },
  {
    id: "ext-02-vue-provide-inject-tp",
    category: "tp_vue_sfc",
    description:
      "Changing provide('themeMode', ...) in ThemeProvider.vue triggers ThemeBadge.spec.ts via provide_inject edge",
    mutations: [
      {
        path: "apps/web-app/app/components/ThemeProvider.vue",
        action: "modify",
        find: 'provide("themeMode", "dark")',
        replace: 'provide("themeMode", "light")',
      },
    ],
    expected: {
      mustTriggerTests: ["apps/web-app/test/component/ThemeBadge.spec.ts"],
      mustNotTriggerTests: ["apps/web-app/test/component/AsyncModalHost.spec.ts"],
      failOpenScope: "none",
    },
  },
  {
    id: "ext-03-vue-provide-inject-unrelated-key-tn",
    category: "tn_unused_sibling_and_barrel",
    description:
      "Changing unrelated provide('sidebarState', ...) in SidebarProvider.vue MUST NOT trigger ThemeBadge.spec.ts",
    mutations: [
      {
        path: "apps/web-app/app/components/SidebarProvider.vue",
        action: "modify",
        find: 'provide("sidebarState", "expanded")',
        replace: 'provide("sidebarState", "collapsed")',
      },
    ],
    expected: {
      mustTriggerTests: [],
      mustNotTriggerTests: ["apps/web-app/test/component/ThemeBadge.spec.ts"],
      failOpenScope: "none",
    },
  },
  {
    id: "ext-04-define-async-component-tp",
    category: "tp_vue_sfc",
    description:
      "Editing AsyncModalBody.vue loaded via defineAsyncComponent(() => import(...)) triggers AsyncModalHost.spec.ts",
    mutations: [
      {
        path: "apps/web-app/app/components/AsyncModalBody.vue",
        action: "modify",
        find: "<p>{{ props.message }}</p>",
        replace: "<p class='body'>{{ props.message }}</p>",
      },
    ],
    expected: {
      mustTriggerTests: ["apps/web-app/test/component/AsyncModalHost.spec.ts"],
      mustNotTriggerTests: ["apps/web-app/test/component/ThemeBadge.spec.ts"],
      failOpenScope: "none",
    },
  },
  {
    id: "ext-05-namespace-reexport-tp",
    category: "tp_barrel_and_alias",
    description:
      "Editing computeVatCents triggers namespace-reexport.test.ts through export * as taxNs",
    mutations: [
      {
        path: "packages/domain/src/tax.ts",
        action: "modify",
        find: "return Math.round(subtotalCents * rate)",
        replace: "return Math.floor(subtotalCents * rate)",
      },
    ],
    expected: {
      mustTriggerTests: [
        "packages/domain/test/namespace-reexport.test.ts",
        "packages/domain/test/tax.test.ts",
      ],
      mustNotTriggerTests: ["packages/domain/test/cycle.test.ts"],
      failOpenScope: "none",
    },
  },
  {
    id: "ext-06-circular-module-a-tp",
    category: "tp_deep_chain",
    description:
      "Editing cycle-b.ts in a circular A<->B graph triggers cycle.test.ts cleanly without infinite recursion",
    mutations: [
      {
        path: "packages/domain/src/cycle-b.ts",
        action: "modify",
        find: "return n <= 0 ? 1 : cycleEntryA(n - 1) + 2",
        replace: "return n <= 0 ? 1 : cycleEntryA(n - 1) + 3",
      },
    ],
    expected: {
      mustTriggerTests: ["packages/domain/test/cycle.test.ts"],
      mustNotTriggerTests: ["packages/domain/test/pricing.test.ts"],
      failOpenScope: "none",
    },
  },
  {
    id: "ext-07-cjs-require-tp",
    category: "tp_api_and_backend",
    description:
      "Editing CJS helper cjsHelper.cjs loaded via require() triggers cjsAdapter.test.ts",
    mutations: [
      {
        path: "apps/api-server/src/legacy/cjsHelper.cjs",
        action: "modify",
        find: "Math.round(cents * 0.02)",
        replace: "Math.round(cents * 0.03)",
      },
    ],
    expected: {
      mustTriggerTests: ["apps/api-server/test/unit/cjsAdapter.test.ts"],
      mustNotTriggerTests: ["apps/api-server/test/unit/quoteService.test.ts"],
      failOpenScope: "none",
    },
  },
  {
    id: "ext-08-prisma-model-vehicle-tp",
    category: "tp_api_and_backend",
    description:
      "Editing model Vehicle in schema.prisma triggers vehicleRepo.test.ts ONLY, NOT dealerRepo.test.ts",
    mutations: [
      {
        path: "packages/db/prisma/schema.prisma",
        action: "modify",
        find: "  brand  String\n",
        replace: "  brand  String\n  year   Int\n",
      },
    ],
    expected: {
      mustTriggerTests: ["packages/db/test/vehicleRepo.test.ts"],
      mustNotTriggerTests: [
        "packages/db/test/dealerRepo.test.ts",
        "packages/domain/test/pricing.test.ts",
      ],
      failOpenScope: "none",
    },
  },
  {
    id: "ext-09-prisma-model-dealer-isolated-tn",
    category: "tn_unused_sibling_and_barrel",
    description:
      "Editing model Dealer in schema.prisma triggers dealerRepo.test.ts and isolates vehicleRepo.test.ts",
    mutations: [
      {
        path: "packages/db/prisma/schema.prisma",
        action: "modify",
        find: "  verified Boolean\n",
        replace: "  verified Boolean\n  city     String?\n",
      },
    ],
    expected: {
      mustTriggerTests: ["packages/db/test/dealerRepo.test.ts"],
      mustNotTriggerTests: ["packages/db/test/vehicleRepo.test.ts"],
      failOpenScope: "none",
    },
  },
  {
    id: "ext-10-prisma-enum-propagates-to-vehicle-tp",
    category: "tp_deep_chain",
    description:
      "Editing enum VehicleStatus in schema.prisma propagates to model Vehicle -> vehicleRepo.test.ts",
    mutations: [
      {
        path: "packages/db/prisma/schema.prisma",
        action: "modify",
        find: "  SOLD\n",
        replace: "  SOLD\n  RESERVED\n",
      },
    ],
    expected: {
      mustTriggerTests: ["packages/db/test/vehicleRepo.test.ts"],
      mustNotTriggerTests: ["packages/db/test/dealerRepo.test.ts"],
      failOpenScope: "none",
    },
  },
  {
    id: "ext-11-prisma-comment-only-tn",
    category: "tn_comments_and_formatting",
    description: "Adding comments to schema.prisma triggers ZERO tests",
    mutations: [
      {
        path: "packages/db/prisma/schema.prisma",
        action: "modify",
        find: "model Vehicle {",
        replace: "// Vehicle entity\nmodel Vehicle {",
      },
    ],
    expected: {
      mustTriggerTests: [],
      mustNotTriggerTests: [
        "packages/db/test/vehicleRepo.test.ts",
        "packages/db/test/dealerRepo.test.ts",
      ],
      failOpenScope: "none",
    },
  },
  {
    id: "ext-12-prisma-datasource-scoped-fail-open",
    category: "fail_open_scoped",
    description:
      "Changing datasource provider in schema.prisma triggers Tier-2 scoped fail-open on packages/db",
    mutations: [
      {
        path: "packages/db/prisma/schema.prisma",
        action: "modify",
        find: 'provider = "postgresql"',
        replace: 'provider = "mysql"',
      },
    ],
    expected: {
      mustTriggerTests: [
        "packages/db/test/vehicleRepo.test.ts",
        "packages/db/test/dealerRepo.test.ts",
      ],
      mustNotTriggerTests: ["apps/web-app/test/unit/cart.test.ts"],
      failOpenScope: "scoped",
      failOpenWorkspaces: ["packages/db"],
    },
  },
  {
    id: "ext-13-nuxt-plugin-scoped-fail-open",
    category: "fail_open_scoped",
    description:
      "Editing Nuxt plugin apps/web-app/app/plugins/analytics.ts triggers scoped fail-open on web-app ONLY",
    mutations: [
      {
        path: "apps/web-app/app/plugins/analytics.ts",
        action: "modify",
        find: "return { installed: true }",
        replace: "return { installed: false }",
      },
    ],
    expected: {
      mustTriggerTests: [
        "apps/web-app/test/unit/cart.test.ts",
        "apps/web-app/test/component/CheckoutPage.spec.ts",
      ],
      mustNotTriggerTests: [
        "apps/admin-portal/test/unit/adminAuth.test.ts",
        "apps/api-server/test/unit/quoteService.test.ts",
      ],
      failOpenScope: "scoped",
      failOpenWorkspaces: ["apps/web-app"],
    },
  },
  {
    id: "ext-14-dynamic-coverage-overlay-tp",
    category: "tp_direct",
    description:
      "Ingested dynamic coverage overlay triggers dynamic-registry.test.ts when dynamic-registry.ts runtime code changes",
    preCoverage: [
      {
        testFile: "packages/domain/test/dynamic-registry.test.ts",
        coveredFiles: ["packages/domain/src/dynamic-registry.ts"],
      },
    ],
    mutations: [
      {
        path: "packages/domain/src/dynamic-registry.ts",
        action: "modify",
        find: 'return "handled:" + action',
        replace: 'return "v2:" + action',
      },
    ],
    expected: {
      mustTriggerTests: ["packages/domain/test/dynamic-registry.test.ts"],
      mustNotTriggerTests: ["packages/domain/test/pricing.test.ts"],
      failOpenScope: "none",
    },
  },
  {
    id: "ext-15-dynamic-coverage-comment-only-tn",
    category: "tn_comments_and_formatting",
    description:
      "Even WITH dynamic coverage ingested, a comment-only edit in dynamic-registry.ts MUST NOT trigger tests",
    preCoverage: [
      {
        testFile: "packages/domain/test/dynamic-registry.test.ts",
        coveredFiles: ["packages/domain/src/dynamic-registry.ts"],
      },
    ],
    mutations: [
      {
        path: "packages/domain/src/dynamic-registry.ts",
        action: "modify",
        find: 'return "handled:" + action',
        replace: '// comment\n  return "handled:" + action',
      },
    ],
    expected: {
      mustTriggerTests: [],
      mustNotTriggerTests: ["packages/domain/test/dynamic-registry.test.ts"],
      failOpenScope: "none",
    },
  },
  {
    id: "ext-16-unused-export-in-server-utils-tn",
    category: "tn_unused_sibling_and_barrel",
    description: "Editing checkout.post.ts leaves serverQuoteCheck.test.ts untriggered",
    mutations: [
      {
        path: "apps/web-app/server/api/checkout.post.ts",
        action: "modify",
        find: "discountCents: 0",
        replace: "discountCents: 1",
      },
    ],
    expected: {
      mustTriggerTests: ["apps/web-app/test/unit/serverCheckout.test.ts"],
      mustNotTriggerTests: ["apps/web-app/test/unit/serverQuoteCheck.test.ts"],
      failOpenScope: "none",
    },
  },
  {
    id: "ext-17-provide-formatting-only-tn",
    category: "tn_comments_and_formatting",
    description: "Whitespace/comment edit in ThemeProvider.vue does NOT trigger ThemeBadge.spec.ts",
    mutations: [
      {
        path: "apps/web-app/app/components/ThemeProvider.vue",
        action: "modify",
        find: '<div class="theme-provider">',
        replace: '<!-- theme wrapper -->\n  <div class="theme-provider">',
      },
    ],
    expected: {
      mustTriggerTests: [],
      mustNotTriggerTests: ["apps/web-app/test/component/ThemeBadge.spec.ts"],
      failOpenScope: "none",
    },
  },
  {
    id: "ext-18-circular-module-comment-tn",
    category: "tn_comments_and_formatting",
    description: "Comment-only edit in cycle-a.ts does NOT trigger cycle.test.ts",
    mutations: [
      {
        path: "packages/domain/src/cycle-a.ts",
        action: "modify",
        find: "export function cycleEntryA(n: number): number {",
        replace: "// recursive cycle entry\nexport function cycleEntryA(n: number): number {",
      },
    ],
    expected: {
      mustTriggerTests: [],
      mustNotTriggerTests: ["packages/domain/test/cycle.test.ts"],
      failOpenScope: "none",
    },
  },
]
