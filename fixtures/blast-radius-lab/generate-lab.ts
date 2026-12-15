import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const HERE = path.dirname(fileURLToPath(import.meta.url))
export const LAB_REPO_DIR = path.join(HERE, "repo")

function write(relPath: string, content: string) {
  const full = path.join(LAB_REPO_DIR, relPath)
  mkdirSync(path.dirname(full), { recursive: true })
  writeFileSync(full, content.trimStart(), "utf8")
}

export function generateLabRepo(): number {
  rmSync(LAB_REPO_DIR, { recursive: true, force: true })
  mkdirSync(LAB_REPO_DIR, { recursive: true })

  let count = 0
  const emit = (rel: string, content: string) => {
    write(rel, content)
    count++
  }

  // --- Root workspace files ---
  emit(
    "package.json",
    JSON.stringify(
      {
        name: "lab-monorepo",
        private: true,
        type: "module",
        workspaces: ["apps/*", "packages/*"],
        scripts: {
          build: "turbo run build",
          typecheck: "turbo run typecheck",
          "test:unit": "turbo run test:unit",
          "test:component": "turbo run test:component",
          "test:e2e": "playwright test",
        },
      },
      null,
      2,
    ) + "\n",
  )
  emit(
    "package-lock.json",
    JSON.stringify(
      { name: "lab-monorepo", lockfileVersion: 3, requires: true, packages: {} },
      null,
      2,
    ) + "\n",
  )
  emit(
    "turbo.json",
    JSON.stringify(
      {
        $schema: "https://turbo.build/schema.json",
        tasks: {
          build: { dependsOn: ["^build"] },
          typecheck: { dependsOn: ["^build"] },
          "test:unit": { dependsOn: ["^build"] },
          "test:component": { dependsOn: ["^build"] },
        },
      },
      null,
      2,
    ) + "\n",
  )
  emit(
    "tsconfig.json",
    JSON.stringify({ extends: "./packages/tsconfig/tsconfig.base.json" }, null, 2) + "\n",
  )
  emit(
    "playwright.config.ts",
    `import { defineConfig } from "@playwright/test"\nexport default defineConfig({ testDir: "./apps" })\n`,
  )
  emit(".env", "NODE_ENV=test\nAPI_BASE_URL=http://localhost:3000\n")
  emit(
    ".github/workflows/ci.yml",
    "name: CI\non: [pull_request]\njobs:\n  test:\n    runs-on: ubuntu-latest\n",
  )
  emit("README.md", "# Blast Radius Lab Monorepo\n")
  emit("docs/architecture.md", "# Architecture Notes\n")

  // --- packages/tsconfig ---
  emit(
    "packages/tsconfig/package.json",
    JSON.stringify({ name: "@lab/tsconfig", version: "0.1.0", private: true }, null, 2) + "\n",
  )
  emit(
    "packages/tsconfig/tsconfig.base.json",
    JSON.stringify(
      {
        compilerOptions: {
          target: "ES2023",
          module: "ESNext",
          moduleResolution: "Bundler",
          strict: true,
        },
      },
      null,
      2,
    ) + "\n",
  )

  // --- packages/contracts ---
  emit(
    "packages/contracts/package.json",
    JSON.stringify(
      {
        name: "@lab/contracts",
        version: "0.1.0",
        private: true,
        type: "module",
        exports: { ".": "./src/index.ts" },
      },
      null,
      2,
    ) + "\n",
  )
  emit(
    "packages/contracts/src/vehicle.ts",
    `
export interface VehicleDTO {
  id: string
  slug: string
  brand: string
  model: string
  basePriceCents: number
  year: number
}

export interface VehicleFilter {
  brand?: string
  maxPriceCents?: number
  minYear?: number
}

export const DEFAULT_VEHICLE_LIMIT = 24
`,
  )
  emit(
    "packages/contracts/src/pricing.ts",
    `
export interface QuoteRequest {
  vehicleId: string
  basePriceCents: number
  discountCents: number
  countryCode: "NL" | "BE" | "DE"
}

export interface QuoteBreakdown {
  subtotalCents: number
  vatCents: number
  totalCents: number
  currency: "EUR"
}

export const VAT_RATES: Record<QuoteRequest["countryCode"], number> = {
  NL: 0.21,
  BE: 0.21,
  DE: 0.19,
}

export function normalizeCountryCode(raw: string): QuoteRequest["countryCode"] {
  const upper = raw.toUpperCase()
  if (upper === "BE" || upper === "DE") return upper
  return "NL"
}
`,
  )
  emit(
    "packages/contracts/src/dealer.ts",
    `
export interface DealerSummary {
  id: string
  name: string
  city: string
  verified: boolean
}

export const MAX_DEALERS_PER_PAGE = 20
`,
  )
  emit(
    "packages/contracts/src/auth.ts",
    `
export interface UserSession {
  userId: string
  email: string
  role: "consumer" | "dealer" | "admin"
}

export interface AuthTokenPayload {
  sub: string
  exp: number
}
`,
  )
  emit(
    "packages/contracts/src/checkout.ts",
    `
export interface CheckoutOrder {
  orderId: string
  vehicleId: string
  totalCents: number
  status: "pending" | "confirmed"
}

export const CHECKOUT_MIN_CENTS = 100
`,
  )
  emit(
    "packages/contracts/src/index.ts",
    `
export * from "./vehicle"
export * from "./pricing"
export * from "./dealer"
export * from "./auth"
export * from "./checkout"
`,
  )

  // --- packages/domain ---
  emit(
    "packages/domain/package.json",
    JSON.stringify(
      {
        name: "@lab/domain",
        version: "0.1.0",
        private: true,
        type: "module",
        exports: {
          ".": "./src/index.ts",
          "./pricing": "./src/pricing.ts",
          "./formatting": "./src/formatting.ts",
        },
        dependencies: {
          "@lab/contracts": "*",
        },
      },
      null,
      2,
    ) + "\n",
  )
  emit(
    "packages/domain/src/tax.ts",
    `
import { VAT_RATES, type QuoteRequest } from "@lab/contracts"

function clampRate(rate: number): number {
  return Math.max(0, Math.min(0.5, rate))
}

function unusedTaxHelper(input: number): number {
  return input * 2
}

export function computeVatCents(subtotalCents: number, country: QuoteRequest["countryCode"]): number {
  const rate = clampRate(VAT_RATES[country])
  return Math.round(subtotalCents * rate)
}

export function getTaxLabel(country: QuoteRequest["countryCode"]): string {
  return country === "DE" ? "MwSt 19%" : "BTW 21%"
}
`,
  )
  emit(
    "packages/domain/src/pricing.ts",
    `
import type { QuoteBreakdown, QuoteRequest } from "@lab/contracts"
import { computeVatCents } from "./tax"

function clampNonNegative(n: number): number {
  return n < 0 ? 0 : n
}

function formatInternalAuditNote(total: number): string {
  return "AUDIT:" + String(total)
}

export function calculateQuote(req: QuoteRequest): QuoteBreakdown {
  const subtotalCents = clampNonNegative(req.basePriceCents - req.discountCents)
  const vatCents = computeVatCents(subtotalCents, req.countryCode)
  return {
    subtotalCents,
    vatCents,
    totalCents: subtotalCents + vatCents,
    currency: "EUR",
  }
}

export function calculateMonthlyLease(totalCents: number, months: number): number {
  if (months <= 0) return totalCents
  const note = formatInternalAuditNote(totalCents)
  return note.length > 0 ? Math.round(totalCents / months) : 0
}

export function calculateDiscountRate(baseCents: number, discountCents: number): number {
  if (baseCents <= 0) return 0
  return Math.min(1, clampNonNegative(discountCents) / baseCents)
}
`,
  )
  emit(
    "packages/domain/src/formatting.ts",
    `
export function formatEuro(cents: number): string {
  const euros = (cents / 100).toFixed(2)
  return "EUR " + euros
}

export function formatYearBadge(year: number): string {
  return "MY" + String(year)
}

export function slugifyTitle(title: string): string {
  return title.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-")
}
`,
  )
  emit(
    "packages/domain/src/vehicle.ts",
    `
import type { VehicleDTO, VehicleFilter } from "@lab/contracts"
import { formatEuro } from "./formatting"

export function filterVehicles(items: VehicleDTO[], filter: VehicleFilter): VehicleDTO[] {
  return items.filter((v) => {
    if (filter.brand && v.brand !== filter.brand) return false
    if (filter.maxPriceCents !== undefined && v.basePriceCents > filter.maxPriceCents) return false
    if (filter.minYear !== undefined && v.year < filter.minYear) return false
    return true
  })
}

export function describeVehiclePrice(vehicle: VehicleDTO): string {
  return vehicle.brand + " " + vehicle.model + " - " + formatEuro(vehicle.basePriceCents)
}
`,
  )
  emit(
    "packages/domain/src/validation.ts",
    `
export interface ValidationResult {
  valid: boolean
  reason?: string
}

export function validateEmail(email: string): ValidationResult {
  if (!email.includes("@")) return { valid: false, reason: "Missing @" }
  return { valid: true }
}

export function validatePostalCode(code: string): boolean {
  return /^\\d{4}\\s?[A-Z]{2}$/.test(code.trim())
}
`,
  )
  emit(
    "packages/domain/src/side-effects.ts",
    `
const GLOBAL_BOOT_REGISTRY: string[] = []

GLOBAL_BOOT_REGISTRY.push("domain-v1")

export function getBootRegistry(): string[] {
  return [...GLOBAL_BOOT_REGISTRY]
}
`,
  )
  emit(
    "packages/domain/src/dead-code.ts",
    `
function neverExportedOrCalled(x: number): number {
  return x * 42
}

export function orphanUtility(input: string): string {
  return input.trim()
}
`,
  )
  emit(
    "packages/domain/src/barrel-a.ts",
    `
export function computeAlphaScore(n: number): number {
  return n * 10
}

export function computeAlphaLabel(n: number): string {
  return "alpha-" + String(n)
}
`,
  )
  emit(
    "packages/domain/src/barrel-b.ts",
    `
export function computeBetaScore(n: number): number {
  return n * 20
}

export function computeBetaLabel(n: number): string {
  return "beta-" + String(n)
}
`,
  )
  emit(
    "packages/domain/src/reexport-alias.ts",
    `
export { computeVatCents as computeAliasedVat } from "./tax"
`,
  )
  emit(
    "packages/domain/src/index.ts",
    `
export * from "./pricing"
export * from "./tax"
export * from "./formatting"
export * from "./vehicle"
export * from "./validation"
export * from "./barrel-a"
export * from "./barrel-b"
export * from "./reexport-alias"
`,
  )
  emit(
    "packages/domain/test/pricing.test.ts",
    `
import { describe, it, expect } from "vitest"
import { calculateQuote, calculateMonthlyLease } from "../src/pricing"

describe("domain pricing", () => {
  it("calculates quote", () => {
    expect(calculateQuote({ vehicleId: "1", basePriceCents: 10000, discountCents: 0, countryCode: "NL" }).totalCents).toBe(12100)
  })
  it("calculates monthly lease", () => {
    expect(calculateMonthlyLease(12000, 12)).toBe(1000)
  })
})
`,
  )
  emit(
    "packages/domain/test/tax.test.ts",
    `
import { describe, it, expect } from "vitest"
import { computeVatCents, getTaxLabel } from "../src/tax"

describe("domain tax", () => {
  it("computes NL vat", () => {
    expect(computeVatCents(10000, "NL")).toBe(2100)
  })
  it("returns tax label", () => {
    expect(getTaxLabel("DE")).toBe("MwSt 19%")
  })
})
`,
  )
  emit(
    "packages/domain/test/barrel.test.ts",
    `
import { describe, it, expect } from "vitest"
import { computeAlphaScore } from "../src/index"

describe("barrel isolation", () => {
  it("uses only computeAlphaScore", () => {
    expect(computeAlphaScore(3)).toBe(30)
  })
})
`,
  )
  emit(
    "packages/domain/test/validation.test.ts",
    `
import { describe, it, expect } from "vitest"
import { validateEmail } from "../src/validation"

describe("validation", () => {
  it("checks email", () => {
    expect(validateEmail("a@b.nl").valid).toBe(true)
  })
})
`,
  )
  emit(
    "packages/domain/test/aliased.test.ts",
    `
import { describe, it, expect } from "vitest"
import { computeAliasedVat } from "../src/index"

describe("aliased reexport", () => {
  it("computes aliased vat", () => {
    expect(computeAliasedVat(1000, "NL")).toBe(210)
  })
})
`,
  )
  emit(
    "packages/domain/test/side-effects.test.ts",
    `
import { describe, it, expect } from "vitest"
import "../src/side-effects"

describe("side effects", () => {
  it("boots registry", () => {
    expect(true).toBe(true)
  })
})
`,
  )

  // --- packages/theme ---
  emit(
    "packages/theme/package.json",
    JSON.stringify(
      {
        name: "@lab/theme",
        version: "0.1.0",
        private: true,
        type: "module",
        exports: {
          ".": "./src/index.css",
          "./colour.css": "./src/colour.css",
          "./tokens.css": "./src/tokens.css",
        },
      },
      null,
      2,
    ) + "\n",
  )
  emit("packages/theme/src/tokens.css", ":root {\n  --space-1: 4px;\n  --space-2: 8px;\n}\n")
  emit(
    "packages/theme/src/colour.css",
    ":root {\n  --brand-primary: #ff5500;\n  --brand-ink: #111111;\n}\n",
  )
  emit("packages/theme/src/index.css", `@import "./tokens.css";\n@import "./colour.css";\n`)

  // --- packages/ui (Nuxt layer + shared Vue components) ---
  emit(
    "packages/ui/package.json",
    JSON.stringify(
      {
        name: "@lab/ui",
        version: "0.1.0",
        private: true,
        type: "module",
        exports: {
          ".": "./src/index.ts",
          "./stores/toast": "./src/stores/toast.ts",
          "./nuxt": "./nuxt.config.ts",
        },
        dependencies: {
          "@lab/domain": "*",
          "@lab/theme": "*",
        },
      },
      null,
      2,
    ) + "\n",
  )
  emit(
    "packages/ui/nuxt.config.ts",
    `export default { components: [{ path: "./src/components", pathPrefix: false }] }\n`,
  )
  emit(
    "packages/ui/src/stores/toast.ts",
    `
import { ref } from "vue"

export function useToastStore() {
  const messages = ref<string[]>([])
  function push(msg: string) {
    messages.value.push(msg)
  }
  return { messages, push }
}
`,
  )
  emit(
    "packages/ui/src/components/UiPriceTag.vue",
    `<script setup lang="ts">
import { computed } from "vue"
import { formatEuro } from "@lab/domain"

const props = defineProps<{ cents: number; highlight?: boolean }>()
const label = computed(() => formatEuro(props.cents))
</script>

<template>
  <span class="ui-price-tag" :class="{ highlight: props.highlight }">{{ label }}</span>
</template>

<style scoped>
.ui-price-tag {
  font-weight: 700;
  color: var(--brand-ink);
}
</style>
`,
  )
  emit(
    "packages/ui/src/components/UiButton.vue",
    `<script setup lang="ts">
const props = defineProps<{ label: string; disabled?: boolean }>()
const emit = defineEmits<{ click: [] }>()
</script>

<template>
  <button class="ui-btn" :disabled="props.disabled" @click="emit('click')">
    {{ props.label }}
  </button>
</template>

<style scoped>
.ui-btn {
  padding: 8px 16px;
  background: var(--brand-primary);
}
</style>
`,
  )
  emit(
    "packages/ui/src/components/UiBadge.vue",
    `<script setup lang="ts">
const props = defineProps<{ text: string }>()
</script>
<template>
  <span class="ui-badge">{{ props.text }}</span>
</template>
<style scoped>
.ui-badge { border-radius: 4px; }
</style>
`,
  )
  emit(
    "packages/ui/src/components/UiCard.vue",
    `<script setup lang="ts">
const props = defineProps<{ title: string }>()
</script>
<template>
  <section class="ui-card">
    <h3>{{ props.title }}</h3>
    <slot />
  </section>
</template>
<style scoped>
.ui-card { border: 1px solid #ddd; }
</style>
`,
  )
  emit(
    "packages/ui/src/components/UiModal.vue",
    `<script setup lang="ts">
const props = defineProps<{ open: boolean; title: string }>()
const emit = defineEmits<{ close: [] }>()
</script>
<template>
  <div v-if="props.open" class="ui-modal">
    <header>{{ props.title }}</header>
    <slot />
    <button @click="emit('close')">Close</button>
  </div>
</template>
`,
  )
  emit(
    "packages/ui/src/components/UiTable.vue",
    `<script setup lang="ts">
const props = defineProps<{ rows: Array<Record<string, unknown>> }>()
</script>
<template>
  <table class="ui-table">
    <tbody>
      <tr v-for="(row, i) in props.rows" :key="i">
        <td>{{ row }}</td>
      </tr>
    </tbody>
  </table>
</template>
`,
  )
  emit(
    "packages/ui/src/components/UiFilterBar.vue",
    `<script setup lang="ts">
const props = defineProps<{ query: string }>()
const emit = defineEmits<{ update: [value: string] }>()
</script>
<template>
  <div class="ui-filter-bar">
    <input :value="props.query" @input="emit('update', ($event.target as HTMLInputElement).value)" />
  </div>
</template>
`,
  )
  emit(
    "packages/ui/src/components/UiToastBanner.vue",
    `<script setup lang="ts">
import { useToastStore } from "../stores/toast"
const toast = useToastStore()
</script>
<template>
  <aside class="ui-toast">{{ toast.messages.value.join(", ") }}</aside>
</template>
`,
  )
  emit(
    "packages/ui/src/index.ts",
    `
export { default as UiPriceTag } from "./components/UiPriceTag.vue"
export { default as UiButton } from "./components/UiButton.vue"
export { default as UiBadge } from "./components/UiBadge.vue"
export { default as UiCard } from "./components/UiCard.vue"
export { default as UiModal } from "./components/UiModal.vue"
export { default as UiTable } from "./components/UiTable.vue"
export { default as UiFilterBar } from "./components/UiFilterBar.vue"
export { default as UiToastBanner } from "./components/UiToastBanner.vue"
export { useToastStore } from "./stores/toast"
`,
  )
  for (const comp of ["UiPriceTag", "UiButton", "UiBadge", "UiCard", "UiModal", "UiToastBanner"]) {
    emit(
      `packages/ui/src/components/${comp}.spec.ts`,
      `
import { describe, it, expect } from "vitest"
import ${comp} from "./${comp}.vue"

describe("${comp}", () => {
  it("mounts", () => {
    expect(${comp}).toBeDefined()
  })
})
`,
    )
  }

  // --- apps/web-app (Primary Nuxt 4 App) ---
  emit(
    "apps/web-app/package.json",
    JSON.stringify(
      {
        name: "@lab/web-app",
        version: "0.1.0",
        private: true,
        type: "module",
        dependencies: {
          "@lab/contracts": "*",
          "@lab/domain": "*",
          "@lab/theme": "*",
          "@lab/ui": "*",
        },
      },
      null,
      2,
    ) + "\n",
  )
  emit(
    "apps/web-app/tsconfig.json",
    JSON.stringify(
      {
        extends: "../../packages/tsconfig/tsconfig.base.json",
        compilerOptions: {
          baseUrl: ".",
          paths: {
            "~/*": ["./app/*"],
            "@/*": ["./app/*"],
          },
        },
      },
      null,
      2,
    ) + "\n",
  )
  emit(
    "apps/web-app/nuxt.config.ts",
    `export default defineNuxtConfig({
  extends: ["../../packages/ui"],
  css: ["@lab/theme"],
})
`,
  )
  emit("apps/web-app/vitest.config.ts", `export default { test: { environment: "node" } }\n`)
  emit("apps/web-app/playwright.config.ts", `export default { testDir: "./tests/e2e" }\n`)
  emit("apps/web-app/app/app.vue", `<template><NuxtLayout><NuxtPage /></NuxtLayout></template>\n`)
  emit(
    "apps/web-app/app/layouts/default.vue",
    `<script setup lang="ts">
import AppHeader from "~/components/AppHeader.vue"
import AppFooter from "~/components/AppFooter.vue"
</script>
<template>
  <div class="layout-default">
    <AppHeader />
    <main><slot /></main>
    <AppFooter />
  </div>
</template>
`,
  )
  emit(
    "apps/web-app/app/middleware/auth.global.ts",
    `export default function authMiddleware(to: string) {
  return to.startsWith("/account")
}
`,
  )

  // Stores
  emit(
    "apps/web-app/app/stores/cart.ts",
    `
import { ref, computed } from "vue"
import { usePricing } from "../composables/usePricing"

export function useCartStore() {
  const items = ref<Array<{ vehicleId: string; basePriceCents: number; discountCents: number }>>([])
  const { quoteFor } = usePricing()
  const totalCents = computed(() =>
    items.value.reduce((acc, item) => acc + quoteFor(item.vehicleId, item.basePriceCents, item.discountCents).totalCents, 0),
  )
  function addItem(vehicleId: string, basePriceCents: number, discountCents = 0) {
    items.value.push({ vehicleId, basePriceCents, discountCents })
  }
  return { items, totalCents, addItem }
}
`,
  )
  emit(
    "apps/web-app/app/stores/catalog.ts",
    `
import { ref } from "vue"
import type { VehicleDTO, VehicleFilter } from "@lab/contracts"
import { filterVehicles } from "@lab/domain"

export function useCatalogStore() {
  const vehicles = ref<VehicleDTO[]>([])
  function applyFilter(filter: VehicleFilter) {
    return filterVehicles(vehicles.value, filter)
  }
  return { vehicles, applyFilter }
}
`,
  )
  emit(
    "apps/web-app/app/stores/user.ts",
    `
import { ref } from "vue"
import type { UserSession } from "@lab/contracts"
import { validateEmail } from "@lab/domain"

export function useUserStore() {
  const session = ref<UserSession | null>(null)
  function canUpdateEmail(email: string): boolean {
    return validateEmail(email).valid
  }
  return { session, canUpdateEmail }
}
`,
  )
  emit(
    "apps/web-app/app/stores/filters.ts",
    `
import { ref } from "vue"
import { DEFAULT_VEHICLE_LIMIT } from "@lab/contracts"

export function useFiltersStore() {
  const brand = ref<string | undefined>(undefined)
  const limit = ref(DEFAULT_VEHICLE_LIMIT)
  return { brand, limit }
}
`,
  )
  emit(
    "apps/web-app/app/stores/checkout.ts",
    `
import { ref } from "vue"
import { CHECKOUT_MIN_CENTS } from "@lab/contracts"
import { useCartStore } from "./cart"

export function useCheckoutStore() {
  const cart = useCartStore()
  const submitting = ref(false)
  function isCheckoutReady(): boolean {
    return cart.totalCents.value >= CHECKOUT_MIN_CENTS
  }
  return { cart, submitting, isCheckoutReady }
}
`,
  )

  // Composables
  emit(
    "apps/web-app/app/composables/usePricing.ts",
    `
import { calculateQuote, calculateMonthlyLease } from "@lab/domain"
import type { QuoteBreakdown } from "@lab/contracts"

export function usePricing() {
  function quoteFor(vehicleId: string, basePriceCents: number, discountCents = 0): QuoteBreakdown {
    return calculateQuote({ vehicleId, basePriceCents, discountCents, countryCode: "NL" })
  }
  function leaseFor(totalCents: number, months = 48): number {
    return calculateMonthlyLease(totalCents, months)
  }
  return { quoteFor, leaseFor }
}
`,
  )
  emit(
    "apps/web-app/app/composables/useVehicleSearch.ts",
    `
import { useCatalogStore } from "../stores/catalog"
import { useFiltersStore } from "../stores/filters"

export function useVehicleSearch() {
  const catalog = useCatalogStore()
  const filters = useFiltersStore()
  async function fetchVehicles() {
    const data = await $fetch("/api/vehicles")
    return catalog.applyFilter({ brand: filters.brand.value }) ?? data
  }
  return { fetchVehicles }
}
`,
  )
  emit(
    "apps/web-app/app/composables/useCheckoutFlow.ts",
    `
import { useCheckoutStore } from "../stores/checkout"
import { useToastStore } from "@lab/ui/stores/toast"

export function useCheckoutFlow() {
  const store = useCheckoutStore()
  const toast = useToastStore()
  async function submitOrder(vehicleId: string) {
    if (!store.isCheckoutReady()) return null
    const res = await $fetch("/api/checkout", { method: "POST", body: { vehicleId } })
    toast.push("Order confirmed")
    return res
  }
  return { submitOrder }
}
`,
  )
  emit(
    "apps/web-app/app/composables/useAuth.ts",
    `
import { useUserStore } from "../stores/user"

export function useAuth() {
  const user = useUserStore()
  function isAuthenticated(): boolean {
    return user.session.value !== null
  }
  return { isAuthenticated, user }
}
`,
  )
  emit(
    "apps/web-app/app/composables/useNotifications.ts",
    `
import { useToastStore } from "@lab/ui/stores/toast"

export function useNotifications() {
  const toast = useToastStore()
  function notifySaved() {
    toast.push("Saved")
  }
  return { notifySaved }
}
`,
  )

  // Utils
  emit(
    "apps/web-app/app/utils/formatters.ts",
    `
import { formatEuro, formatYearBadge } from "@lab/domain"

export function formatListingMeta(cents: number, year: number): string {
  return formatYearBadge(year) + " | " + formatEuro(cents)
}
`,
  )
  emit(
    "apps/web-app/app/utils/validators.ts",
    `
import { validatePostalCode } from "@lab/domain"

export function isValidDutchAddress(zip: string): boolean {
  return validatePostalCode(zip)
}
`,
  )
  emit(
    "apps/web-app/app/utils/loader.ts",
    `
export async function loadDynamicWidget(name: string) {
  return import("./widgets/" + name)
}
`,
  )

  // Components (including deep 6-layer chains, diamonds, Nuxt auto-imports, scoped CSS)
  emit(
    "apps/web-app/app/components/AppHeader.vue",
    `<script setup lang="ts">
import { useAuth } from "~/composables/useAuth"
const auth = useAuth()
</script>
<template>
  <header class="app-header">
    <span>Motolab</span>
    <UiBadge v-if="auth.isAuthenticated()" text="Member" />
  </header>
</template>
`,
  )
  emit(
    "apps/web-app/app/components/AppFooter.vue",
    `<script setup lang="ts">
const year = 2026
</script>
<template>
  <footer class="app-footer">© {{ year }}</footer>
</template>
`,
  )
  // Deep chain: domain/pricing.ts -> usePricing -> cart store -> PriceLineItem -> PriceSummary -> CheckoutPanel -> checkout.vue
  emit(
    "apps/web-app/app/components/PriceLineItem.vue",
    `<script setup lang="ts">
import { formatEuro } from "@lab/domain"
const props = defineProps<{ label: string; cents: number }>()
</script>
<template>
  <div class="price-line">
    <span>{{ props.label }}</span>
    <UiPriceTag :cents="props.cents" />
    <small>{{ formatEuro(props.cents) }}</small>
  </div>
</template>
<style scoped>
.price-line {
  display: flex;
  justify-content: space-between;
}
</style>
`,
  )
  emit(
    "apps/web-app/app/components/PriceSummary.vue",
    `<script setup lang="ts">
import PriceLineItem from "./PriceLineItem.vue"
import { useCartStore } from "~/stores/cart"

const cart = useCartStore()
</script>
<template>
  <UiCard title="Summary">
    <PriceLineItem label="Total" :cents="cart.totalCents.value" />
  </UiCard>
</template>
<style scoped>
.summary-box { padding: 12px; }
</style>
`,
  )
  emit(
    "apps/web-app/app/components/CheckoutAddressForm.vue",
    `<script setup lang="ts">
import { ref } from "vue"
import { isValidDutchAddress } from "~/utils/validators"
const zip = ref("")
const valid = () => isValidDutchAddress(zip.value)
</script>
<template>
  <form class="address-form">
    <input v-model="zip" />
    <UiBadge v-if="valid()" text="OK" />
  </form>
</template>
`,
  )
  emit(
    "apps/web-app/app/components/CheckoutPanel.vue",
    `<script setup lang="ts">
import PriceSummary from "./PriceSummary.vue"
import CheckoutAddressForm from "./CheckoutAddressForm.vue"
import { useCheckoutFlow } from "~/composables/useCheckoutFlow"

const { submitOrder } = useCheckoutFlow()
</script>
<template>
  <section class="checkout-panel">
    <PriceSummary />
    <CheckoutAddressForm />
    <UiButton label="Confirm" @click="submitOrder('v-1')" />
  </section>
</template>
`,
  )

  // Diamond component structure:
  // VehicleSpecLeaf.vue -> VehicleTechCard.vue & VehicleFinanceCard.vue -> VehicleDetailShell.vue
  emit(
    "apps/web-app/app/components/VehicleSpecLeaf.vue",
    `<script setup lang="ts">
import { formatYearBadge } from "@lab/domain"
const props = defineProps<{ year: number }>()
</script>
<template>
  <span class="spec-leaf">{{ formatYearBadge(props.year) }}</span>
</template>
`,
  )
  emit(
    "apps/web-app/app/components/VehicleTechCard.vue",
    `<script setup lang="ts">
import VehicleSpecLeaf from "./VehicleSpecLeaf.vue"
const props = defineProps<{ year: number; cc: number }>()
</script>
<template>
  <div class="tech-card">
    <VehicleSpecLeaf :year="props.year" />
    <span>{{ props.cc }}cc</span>
  </div>
</template>
`,
  )
  emit(
    "apps/web-app/app/components/VehicleFinanceCard.vue",
    `<script setup lang="ts">
import VehicleSpecLeaf from "./VehicleSpecLeaf.vue"
const props = defineProps<{ year: number; baseCents: number }>()
// Uses Nuxt auto-imported composable usePricing() without explicit import!
const { quoteFor, leaseFor } = usePricing()
const quote = quoteFor("v-1", props.baseCents, 0)
const monthly = leaseFor(quote.totalCents, 48)
</script>
<template>
  <div class="finance-card">
    <VehicleSpecLeaf :year="props.year" />
    <UiPriceTag :cents="monthly" />
  </div>
</template>
`,
  )
  emit(
    "apps/web-app/app/components/VehicleDetailShell.vue",
    `<script setup lang="ts">
import VehicleTechCard from "./VehicleTechCard.vue"
import VehicleFinanceCard from "./VehicleFinanceCard.vue"
const props = defineProps<{ year: number; cc: number; baseCents: number }>()
</script>
<template>
  <div class="detail-shell">
    <VehicleTechCard :year="props.year" :cc="props.cc" />
    <VehicleFinanceCard :year="props.year" :base-cents="props.baseCents" />
  </div>
</template>
`,
  )

  emit(
    "apps/web-app/app/components/VehicleCard.vue",
    `<script setup lang="ts">
import type { VehicleDTO } from "@lab/contracts"
import { formatListingMeta } from "~/utils/formatters"
const props = defineProps<{ vehicle: VehicleDTO }>()
</script>
<template>
  <article class="vehicle-card">
    <h4>{{ props.vehicle.brand }} {{ props.vehicle.model }}</h4>
    <p>{{ formatListingMeta(props.vehicle.basePriceCents, props.vehicle.year) }}</p>
    <UiPriceTag :cents="props.vehicle.basePriceCents" />
  </article>
</template>
<style scoped>
.vehicle-card { padding: 16px; border-radius: 8px; }
</style>
`,
  )
  emit(
    "apps/web-app/app/components/CatalogGrid.vue",
    `<script setup lang="ts">
import VehicleCard from "./VehicleCard.vue"
import type { VehicleDTO } from "@lab/contracts"
const props = defineProps<{ items: VehicleDTO[] }>()
</script>
<template>
  <div class="catalog-grid">
    <VehicleCard v-for="v in props.items" :key="v.id" :vehicle="v" />
  </div>
</template>
`,
  )
  emit(
    "apps/web-app/app/components/DealerCard.vue",
    `<script setup lang="ts">
import type { DealerSummary } from "@lab/contracts"
const props = defineProps<{ dealer: DealerSummary }>()
</script>
<template>
  <div class="dealer-card">
    <span>{{ props.dealer.name }}</span>
    <UiBadge v-if="props.dealer.verified" text="Verified" />
  </div>
</template>
`,
  )
  emit(
    "apps/web-app/app/components/AccountProfileForm.vue",
    `<script setup lang="ts">
import { ref } from "vue"
import { useUserStore } from "~/stores/user"
const user = useUserStore()
const email = ref("")
async function save() {
  if (!user.canUpdateEmail(email.value)) return
  await $fetch("/api/user/avatar", { method: "POST" })
}
</script>
<template>
  <form class="profile-form" @submit.prevent="save">
    <input v-model="email" />
    <UiButton label="Save" />
  </form>
</template>
`,
  )

  // Additional realistic leaf/UI components to reach scale
  for (let i = 1; i <= 14; i++) {
    emit(
      `apps/web-app/app/components/PromoWidget${i}.vue`,
      `<script setup lang="ts">
const props = defineProps<{ label: string }>()
</script>
<template>
  <div class="promo-widget-${i}">{{ props.label }}</div>
</template>
`,
    )
  }

  // Pages
  emit(
    "apps/web-app/app/pages/index.vue",
    `<script setup lang="ts">
import PromoWidget1 from "~/components/PromoWidget1.vue"
</script>
<template>
  <div class="home-page">
    <h1>Home</h1>
    <PromoWidget1 label="Featured" />
  </div>
</template>
`,
  )
  emit(
    "apps/web-app/app/pages/catalog/index.vue",
    `<script setup lang="ts">
import CatalogGrid from "~/components/CatalogGrid.vue"
import { useVehicleSearch } from "~/composables/useVehicleSearch"
const { fetchVehicles } = useVehicleSearch()
const items = await fetchVehicles()
</script>
<template>
  <div class="catalog-page">
    <UiFilterBar query="" />
    <CatalogGrid :items="items" />
  </div>
</template>
`,
  )
  emit(
    "apps/web-app/app/pages/catalog/[slug].vue",
    `<script setup lang="ts">
import VehicleDetailShell from "~/components/VehicleDetailShell.vue"
const data = await $fetch("/api/vehicles/yamaha-mt07")
</script>
<template>
  <div class="detail-page">
    <VehicleDetailShell :year="2025" :cc="689" :base-cents="data ? 899900 : 0" />
  </div>
</template>
`,
  )
  emit(
    "apps/web-app/app/pages/checkout.vue",
    `<script setup lang="ts">
import CheckoutPanel from "~/components/CheckoutPanel.vue"
</script>
<template>
  <div class="checkout-page"><CheckoutPanel /></div>
</template>
`,
  )
  emit(
    "apps/web-app/app/pages/account/index.vue",
    `<script setup lang="ts">
const prefs = await $fetch("/api/user/preferences")
</script>
<template>
  <div class="account-page">{{ prefs }}</div>
</template>
`,
  )
  emit(
    "apps/web-app/app/pages/account/profile.vue",
    `<script setup lang="ts">
import AccountProfileForm from "~/components/AccountProfileForm.vue"
</script>
<template>
  <div class="profile-page"><AccountProfileForm /></div>
</template>
`,
  )
  emit(
    "apps/web-app/app/pages/compare.vue",
    `<script setup lang="ts">
import { usePricing } from "~/composables/usePricing"
const { quoteFor } = usePricing()
const q = quoteFor("cmp", 100000, 5000)
</script>
<template>
  <div class="compare-page"><UiPriceTag :cents="q.totalCents" /></div>
</template>
`,
  )
  emit(
    "apps/web-app/app/pages/dealers/index.vue",
    `<script setup lang="ts">
import DealerCard from "~/components/DealerCard.vue"
const dealers = await $fetch("/api/dealers")
</script>
<template>
  <div class="dealers-page">
    <DealerCard v-for="d in dealers" :key="d.id" :dealer="d" />
  </div>
</template>
`,
  )
  emit(
    "apps/web-app/app/pages/dealers/[id].vue",
    `<script setup lang="ts">
import DealerCard from "~/components/DealerCard.vue"
</script>
<template>
  <div class="dealer-detail"><DealerCard :dealer="{ id: '1', name: 'Moto', city: 'Utrecht', verified: true }" /></div>
</template>
`,
  )
  emit(
    "apps/web-app/app/pages/saved.vue",
    `<script setup lang="ts">
import { useNotifications } from "~/composables/useNotifications"
const { notifySaved } = useNotifications()
</script>
<template><button @click="notifySaved">Save</button></template>
`,
  )
  emit(
    "apps/web-app/app/pages/about.vue",
    `<template><div class="about-page">About Motolab</div></template>\n`,
  )
  emit("apps/web-app/app/pages/faq.vue", `<template><div class="faq-page">FAQ</div></template>\n`)

  // Server API routes (Nitro)
  emit(
    "apps/web-app/server/api/vehicles.get.ts",
    `
import { DEFAULT_VEHICLE_LIMIT } from "@lab/contracts"
import { filterVehicles } from "@lab/domain"

export default function handleGetVehicles() {
  return filterVehicles([], {}).slice(0, DEFAULT_VEHICLE_LIMIT)
}
`,
  )
  emit(
    "apps/web-app/server/api/vehicles/[slug].get.ts",
    `
import { slugifyTitle } from "@lab/domain"

export default function handleGetVehicleBySlug(slug: string) {
  return { slug: slugifyTitle(slug), basePriceCents: 899900 }
}
`,
  )
  emit(
    "apps/web-app/server/api/checkout.post.ts",
    `
import { calculateQuote } from "@lab/domain"
import { CHECKOUT_MIN_CENTS } from "@lab/contracts"

export default function handleCheckout(vehicleId: string, basePriceCents: number) {
  const quote = calculateQuote({ vehicleId, basePriceCents, discountCents: 0, countryCode: "NL" })
  return { ok: quote.totalCents >= CHECKOUT_MIN_CENTS, quote }
}
`,
  )
  emit(
    "apps/web-app/server/api/user/avatar.post.ts",
    `
export default function handleAvatarUpload() {
  return { uploaded: true }
}
`,
  )
  emit(
    "apps/web-app/server/api/user/preferences.get.ts",
    `
export default function handlePreferences() {
  return { newsletter: false }
}
`,
  )
  emit(
    "apps/web-app/server/api/dealers.get.ts",
    `
import { MAX_DEALERS_PER_PAGE } from "@lab/contracts"

export default function handleGetDealers() {
  return { dealers: [], limit: MAX_DEALERS_PER_PAGE }
}
`,
  )

  // Unit tests in apps/web-app/test/unit/
  emit(
    "apps/web-app/test/unit/usePricing.test.ts",
    `
import { describe, it, expect } from "vitest"
import { usePricing } from "../../app/composables/usePricing"

describe("usePricing", () => {
  it("quotes NL price", () => {
    const { quoteFor } = usePricing()
    expect(quoteFor("v1", 10000, 0).totalCents).toBe(12100)
  })
})
`,
  )
  emit(
    "apps/web-app/test/unit/usePricing-mocked-direct.test.ts",
    `
import { describe, it, expect, vi } from "vitest"
import { usePricing } from "../../app/composables/usePricing"

vi.mock("@lab/domain", () => ({
  calculateQuote: () => ({ subtotalCents: 1, vatCents: 0, totalCents: 1, currency: "EUR" }),
  calculateMonthlyLease: () => 1,
}))

describe("usePricing full mock", () => {
  it("uses mocked domain", () => {
    expect(usePricing().quoteFor("v1", 100, 0).totalCents).toBe(1)
  })
})
`,
  )
  emit(
    "apps/web-app/test/unit/cart-mocked-transitive.test.ts",
    `
import { describe, it, expect, vi } from "vitest"
import { useCartStore } from "../../app/stores/cart"

vi.mock("../../app/composables/usePricing", () => ({
  usePricing: () => ({ quoteFor: () => ({ subtotalCents: 10, vatCents: 2, totalCents: 12, currency: "EUR" }) }),
}))

describe("cart with transitive mock on usePricing", () => {
  it("mocks usePricing so domain/pricing & tax changes do not affect it", () => {
    const cart = useCartStore()
    cart.addItem("v1", 10)
    expect(cart.totalCents.value).toBe(12)
  })
})
`,
  )
  emit(
    "apps/web-app/test/unit/usePricing-partial-mock.test.ts",
    `
import { describe, it, expect, vi } from "vitest"
import { usePricing } from "../../app/composables/usePricing"

vi.mock("@lab/domain", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@lab/domain")>()
  return { ...mod }
})

describe("usePricing partial mock", () => {
  it("still executes real domain pricing", () => {
    expect(usePricing().quoteFor("v1", 10000, 0).totalCents).toBe(12100)
  })
})
`,
  )
  emit(
    "apps/web-app/test/unit/usePricing-spyon.test.ts",
    `
import { describe, it, expect, vi } from "vitest"
import * as domain from "@lab/domain"
import { usePricing } from "../../app/composables/usePricing"

describe("usePricing spyOn", () => {
  it("spies on calculateQuote without replacing implementation", () => {
    const spy = vi.spyOn(domain, "calculateQuote")
    expect(usePricing().quoteFor("v1", 10000, 0).totalCents).toBe(12100)
    expect(spy).toHaveBeenCalled()
  })
})
`,
  )
  emit(
    "apps/web-app/test/unit/checkout-diamond-half-mocked.test.ts",
    `
import { describe, it, expect, vi } from "vitest"
import { useCheckoutStore } from "../../app/stores/checkout"
import { calculateQuote } from "@lab/domain"

vi.mock("../../app/stores/cart", () => ({
  useCartStore: () => ({ totalCents: { value: 500 }, addItem: () => {} }),
}))

describe("checkout diamond half mocked", () => {
  it("mocks cart but still imports calculateQuote directly", () => {
    const store = useCheckoutStore()
    expect(store.isCheckoutReady()).toBe(true)
    expect(calculateQuote({ vehicleId: "1", basePriceCents: 1000, discountCents: 0, countryCode: "NL" }).totalCents).toBe(1210)
  })
})
`,
  )
  emit(
    "apps/web-app/test/unit/cart.test.ts",
    `
import { describe, it, expect } from "vitest"
import { useCartStore } from "../../app/stores/cart"

describe("cart store", () => {
  it("adds items", () => {
    const cart = useCartStore()
    cart.addItem("v1", 10000)
    expect(cart.totalCents.value).toBe(12100)
  })
})
`,
  )
  emit(
    "apps/web-app/test/unit/checkoutStore.test.ts",
    `
import { describe, it, expect } from "vitest"
import { useCheckoutStore } from "../../app/stores/checkout"

describe("checkout store", () => {
  it("checks readiness", () => {
    const store = useCheckoutStore()
    expect(store.isCheckoutReady()).toBe(false)
  })
})
`,
  )
  emit(
    "apps/web-app/test/unit/catalogStore.test.ts",
    `
import { describe, it, expect } from "vitest"
import { useCatalogStore } from "../../app/stores/catalog"

describe("catalog store", () => {
  it("filters", () => {
    expect(useCatalogStore().applyFilter({})).toEqual([])
  })
})
`,
  )
  emit(
    "apps/web-app/test/unit/userStore.test.ts",
    `
import { describe, it, expect } from "vitest"
import { useUserStore } from "../../app/stores/user"

describe("user store", () => {
  it("validates email", () => {
    expect(useUserStore().canUpdateEmail("a@b.nl")).toBe(true)
  })
})
`,
  )
  emit(
    "apps/web-app/test/unit/typeOnlyConsumer.test.ts",
    `
import { describe, it, expect } from "vitest"
import type { QuoteBreakdown, VehicleDTO } from "@lab/contracts"

describe("type-only consumer", () => {
  it("holds static object matching contract shape", () => {
    const q: QuoteBreakdown = { subtotalCents: 1, vatCents: 0, totalCents: 1, currency: "EUR" }
    const v: VehicleDTO = { id: "1", slug: "s", brand: "Yamaha", model: "MT-07", basePriceCents: 100, year: 2025 }
    expect(q.totalCents + v.basePriceCents).toBe(101)
  })
})
`,
  )
  emit(
    "apps/web-app/test/unit/formatters.test.ts",
    `
import { describe, it, expect } from "vitest"
import { formatListingMeta } from "../../app/utils/formatters"

describe("formatters", () => {
  it("formats meta", () => {
    expect(formatListingMeta(1000, 2025)).toContain("MY2025")
  })
})
`,
  )
  emit(
    "apps/web-app/test/unit/validators.test.ts",
    `
import { describe, it, expect } from "vitest"
import { isValidDutchAddress } from "../../app/utils/validators"

describe("validators", () => {
  it("checks zip", () => {
    expect(isValidDutchAddress("1234 AB")).toBe(true)
  })
})
`,
  )
  emit(
    "apps/web-app/test/unit/serverVehicles.test.ts",
    `
import { describe, it, expect } from "vitest"
import handleGetVehicles from "../../server/api/vehicles.get"

describe("server vehicles", () => {
  it("returns list", () => {
    expect(handleGetVehicles()).toEqual([])
  })
})
`,
  )
  emit(
    "apps/web-app/test/unit/serverCheckout.test.ts",
    `
import { describe, it, expect } from "vitest"
import handleCheckout from "../../server/api/checkout.post"

describe("server checkout", () => {
  it("computes quote", () => {
    expect(handleCheckout("v1", 10000).ok).toBe(true)
  })
})
`,
  )
  emit(
    "apps/web-app/test/unit/serverDealers.test.ts",
    `
import { describe, it, expect } from "vitest"
import handleGetDealers from "../../server/api/dealers.get"

describe("server dealers", () => {
  it("returns limit", () => {
    expect(handleGetDealers().limit).toBe(20)
  })
})
`,
  )
  emit(
    "apps/web-app/test/unit/notifications.test.ts",
    `
import { describe, it, expect } from "vitest"
import { useNotifications } from "../../app/composables/useNotifications"

describe("notifications", () => {
  it("pushes saved toast", () => {
    expect(typeof useNotifications().notifySaved).toBe("function")
  })
})
`,
  )
  emit(
    "apps/web-app/test/unit/auth.test.ts",
    `
import { describe, it, expect } from "vitest"
import { useAuth } from "../../app/composables/useAuth"

describe("auth", () => {
  it("starts unauthenticated", () => {
    expect(useAuth().isAuthenticated()).toBe(false)
  })
})
`,
  )
  for (let i = 1; i <= 10; i++) {
    emit(
      `apps/web-app/test/unit/extra-unit-${i}.test.ts`,
      `
import { describe, it, expect } from "vitest"
import { slugifyTitle } from "@lab/domain"

describe("extra unit ${i}", () => {
  it("slugifies", () => {
    expect(slugifyTitle("Test ${i}")).toBe("test-${i}")
  })
})
`,
    )
  }

  // Component tests in apps/web-app/test/component/
  const componentSubjects = [
    ["PriceLineItem", "../../app/components/PriceLineItem.vue"],
    ["PriceSummary", "../../app/components/PriceSummary.vue"],
    ["CheckoutPanel", "../../app/components/CheckoutPanel.vue"],
    ["CheckoutAddressForm", "../../app/components/CheckoutAddressForm.vue"],
    ["VehicleSpecLeaf", "../../app/components/VehicleSpecLeaf.vue"],
    ["VehicleTechCard", "../../app/components/VehicleTechCard.vue"],
    ["VehicleFinanceCard", "../../app/components/VehicleFinanceCard.vue"],
    ["VehicleDetailShell", "../../app/components/VehicleDetailShell.vue"],
    ["VehicleCard", "../../app/components/VehicleCard.vue"],
    ["CatalogGrid", "../../app/components/CatalogGrid.vue"],
    ["DealerCard", "../../app/components/DealerCard.vue"],
    ["AccountProfileForm", "../../app/components/AccountProfileForm.vue"],
    ["AppHeader", "../../app/components/AppHeader.vue"],
    ["AppFooter", "../../app/components/AppFooter.vue"],
    ["CheckoutPage", "../../app/pages/checkout.vue"],
    ["CatalogPage", "../../app/pages/catalog/index.vue"],
  ] as const
  for (const [name, relImport] of componentSubjects) {
    emit(
      `apps/web-app/test/component/${name}.spec.ts`,
      `
import { describe, it, expect } from "vitest"
import ${name} from "${relImport}"

describe("${name} component", () => {
  it("renders", () => {
    expect(${name}).toBeDefined()
  })
})
`,
    )
  }
  for (let i = 1; i <= 4; i++) {
    emit(
      `apps/web-app/test/component/PromoWidget${i}.spec.ts`,
      `
import { describe, it, expect } from "vitest"
import PromoWidget${i} from "../../app/components/PromoWidget${i}.vue"

describe("PromoWidget${i}", () => {
  it("renders", () => {
    expect(PromoWidget${i}).toBeDefined()
  })
})
`,
    )
  }

  // Playwright E2E specs in apps/web-app/tests/e2e/
  emit(
    "apps/web-app/tests/e2e/support/fixtures.ts",
    `
import { test as base, expect } from "@playwright/test"
export const test = base
export { expect }
`,
  )
  const e2eSpecs: Array<{ file: string; body: string }> = [
    {
      file: "home.spec.ts",
      body: `
import { test, expect } from "./support/fixtures"
test.describe("Home @core", () => {
  test("loads home page", async ({ page }) => {
    await page.goto("/")
    await expect(page).toBeDefined()
  })
})
`,
    },
    {
      file: "catalog.spec.ts",
      body: `
import { test, expect } from "./support/fixtures"
test.describe("Catalog @core @vehicles", () => {
  test("lists vehicles from live api", async ({ page }) => {
    await page.goto("/catalog")
    await expect(page).toBeDefined()
  })
})
`,
    },
    {
      file: "vehicle-detail.spec.ts",
      body: `
import { test, expect } from "./support/fixtures"
test.describe("Vehicle Detail @vehicles @pricing", () => {
  test("shows detail and finance quote", async ({ page }) => {
    await page.goto("/catalog/yamaha-mt07")
    await expect(page).toBeDefined()
  })
})
`,
    },
    {
      file: "checkout.spec.ts",
      body: `
import { test, expect } from "./support/fixtures"
test.describe("Checkout @core @checkout @pricing", () => {
  test("completes checkout flow", async ({ page }) => {
    await page.goto("/checkout")
    await expect(page).toBeDefined()
  })
})
`,
    },
    {
      file: "account.spec.ts",
      body: `
import { test, expect } from "./support/fixtures"
test.describe("Account @account", () => {
  test("loads account preferences", async ({ page }) => {
    await page.goto("/account")
    await expect(page).toBeDefined()
  })
})
`,
    },
    {
      file: "profile.spec.ts",
      body: `
import { test, expect } from "./support/fixtures"
test.describe("Profile @account", () => {
  test("updates avatar", async ({ page }) => {
    await page.goto("/account/profile")
    await expect(page).toBeDefined()
  })
})
`,
    },
    {
      file: "compare.spec.ts",
      body: `
import { test, expect } from "./support/fixtures"
test.describe("Compare @pricing", () => {
  test("compares quotes", async ({ page }) => {
    await page.goto("/compare")
    await expect(page).toBeDefined()
  })
})
`,
    },
    {
      file: "dealers-live.spec.ts",
      body: `
import { test, expect } from "./support/fixtures"
test.describe("Dealers Live @dealers", () => {
  test("fetches live dealers", async ({ page }) => {
    await page.goto("/dealers")
    await expect(page).toBeDefined()
  })
})
`,
    },
    {
      file: "dealers-mocked.spec.ts",
      body: `
import { test, expect } from "./support/fixtures"
test.describe("Dealers Mocked @dealers", () => {
  test("renders dealers with mocked API", async ({ page }) => {
    await page.route("**/api/dealers*", async (route) => {
      await route.fulfill({ status: 200, body: "[]" })
    })
    await page.goto("/dealers")
    await expect(page).toBeDefined()
  })
})
`,
    },
    {
      file: "saved.spec.ts",
      body: `
import { test, expect } from "./support/fixtures"
test.describe("Saved @notifications", () => {
  test("saves item", async ({ page }) => {
    await page.goto("/saved")
    await expect(page).toBeDefined()
  })
})
`,
    },
    {
      file: "about.spec.ts",
      body: `
import { test, expect } from "./support/fixtures"
test.describe("About @static", () => {
  test("renders about", async ({ page }) => {
    await page.goto("/about")
    await expect(page).toBeDefined()
  })
})
`,
    },
    {
      file: "faq.spec.ts",
      body: `
import { test, expect } from "./support/fixtures"
test.describe("FAQ @static", () => {
  test("renders faq", async ({ page }) => {
    await page.goto("/faq")
    await expect(page).toBeDefined()
  })
})
`,
    },
    {
      file: "dealer-detail.spec.ts",
      body: `
import { test, expect } from "./support/fixtures"
test.describe("Dealer Detail @dealers", () => {
  test("renders dealer detail", async ({ page }) => {
    await page.goto("/dealers/1")
    await expect(page).toBeDefined()
  })
})
`,
    },
  ]
  for (const spec of e2eSpecs) {
    emit(`apps/web-app/tests/e2e/${spec.file}`, spec.body)
  }

  // --- apps/admin-portal (Independent 2nd Nuxt 4 app extending packages/ui) ---
  emit(
    "apps/admin-portal/package.json",
    JSON.stringify(
      {
        name: "@lab/admin-portal",
        version: "0.1.0",
        private: true,
        type: "module",
        dependencies: {
          "@lab/contracts": "*",
          "@lab/domain": "*",
          "@lab/theme": "*",
          "@lab/ui": "*",
        },
      },
      null,
      2,
    ) + "\n",
  )
  emit(
    "apps/admin-portal/tsconfig.json",
    JSON.stringify(
      {
        extends: "../../packages/tsconfig/tsconfig.base.json",
        compilerOptions: {
          baseUrl: ".",
          paths: { "~/*": ["./app/*"], "@/*": ["./app/*"] },
        },
      },
      null,
      2,
    ) + "\n",
  )
  emit(
    "apps/admin-portal/nuxt.config.ts",
    `export default defineNuxtConfig({ extends: ["../../packages/ui"], css: ["@lab/theme"] })\n`,
  )
  emit("apps/admin-portal/vitest.config.ts", `export default { test: { environment: "node" } }\n`)
  emit(
    "apps/admin-portal/app/stores/adminAuth.ts",
    `
import { ref } from "vue"
import type { UserSession } from "@lab/contracts"
export function useAdminAuthStore() {
  const admin = ref<UserSession | null>(null)
  return { admin }
}
`,
  )
  emit(
    "apps/admin-portal/app/stores/inventory.ts",
    `
import { ref } from "vue"
import { filterVehicles } from "@lab/domain"
import type { VehicleDTO } from "@lab/contracts"
export function useInventoryStore() {
  const rows = ref<VehicleDTO[]>([])
  const search = (brand: string) => filterVehicles(rows.value, { brand })
  return { rows, search }
}
`,
  )
  emit(
    "apps/admin-portal/app/composables/useAdminMetrics.ts",
    `
import { formatEuro } from "@lab/domain"
export function useAdminMetrics() {
  const formatRevenue = (cents: number) => formatEuro(cents)
  return { formatRevenue }
}
`,
  )
  emit(
    "apps/admin-portal/app/components/AdminHeader.vue",
    `<script setup lang="ts">
import { useAdminAuthStore } from "~/stores/adminAuth"
const store = useAdminAuthStore()
</script>
<template><header>{{ store.admin.value?.email }}<UiBadge text="Admin" /></header></template>
`,
  )
  emit(
    "apps/admin-portal/app/components/InventoryTable.vue",
    `<script setup lang="ts">
import { useInventoryStore } from "~/stores/inventory"
const inv = useInventoryStore()
</script>
<template><UiTable :rows="inv.rows.value" /><UiPriceTag :cents="1000" /></template>
`,
  )
  emit(
    "apps/admin-portal/app/components/RevenueWidget.vue",
    `<script setup lang="ts">
import { useAdminMetrics } from "~/composables/useAdminMetrics"
const { formatRevenue } = useAdminMetrics()
</script>
<template><div>{{ formatRevenue(50000) }}</div></template>
`,
  )
  for (let i = 1; i <= 6; i++) {
    emit(
      `apps/admin-portal/app/components/AdminPanel${i}.vue`,
      `<script setup lang="ts">
const props = defineProps<{ title: string }>()
</script>
<template><div>{{ props.title }}</div></template>
`,
    )
  }
  emit(
    "apps/admin-portal/app/pages/index.vue",
    `<script setup lang="ts">
import AdminHeader from "~/components/AdminHeader.vue"
import RevenueWidget from "~/components/RevenueWidget.vue"
</script>
<template><div><AdminHeader /><RevenueWidget /></div></template>
`,
  )
  emit(
    "apps/admin-portal/app/pages/inventory.vue",
    `<script setup lang="ts">
import InventoryTable from "~/components/InventoryTable.vue"
</script>
<template><div><InventoryTable /></div></template>
`,
  )
  emit("apps/admin-portal/app/pages/audit.vue", `<template><div>Audit</div></template>\n`)
  emit(
    "apps/admin-portal/server/api/admin/stats.get.ts",
    `export default function getStats() { return { active: 10 } }\n`,
  )
  for (const [name, target] of [
    ["adminAuth", "../../app/stores/adminAuth"],
    ["inventory", "../../app/stores/inventory"],
    ["metrics", "../../app/composables/useAdminMetrics"],
    ["statsApi", "../../server/api/admin/stats.get"],
  ]) {
    emit(
      `apps/admin-portal/test/unit/${name}.test.ts`,
      `import { describe, it, expect } from "vitest"\nimport * as m from "${target}"\ndescribe("${name}", () => { it("loads", () => expect(m).toBeDefined()) })\n`,
    )
  }
  for (const name of ["AdminHeader", "InventoryTable", "RevenueWidget"]) {
    emit(
      `apps/admin-portal/test/component/${name}.spec.ts`,
      `import { describe, it, expect } from "vitest"\nimport Comp from "../../app/components/${name}.vue"\ndescribe("${name}", () => { it("renders", () => expect(Comp).toBeDefined()) })\n`,
    )
  }
  emit(
    "apps/admin-portal/tests/e2e/admin-dashboard.spec.ts",
    `import { test, expect } from "@playwright/test"\ntest("admin home", async ({ page }) => { await page.goto("/"); expect(page).toBeDefined() })\n`,
  )
  emit(
    "apps/admin-portal/tests/e2e/admin-inventory.spec.ts",
    `import { test, expect } from "@playwright/test"\ntest("admin inventory", async ({ page }) => { await page.goto("/inventory"); expect(page).toBeDefined() })\n`,
  )

  // --- apps/api-server (Node.js/H3 Backend Service) ---
  emit(
    "apps/api-server/package.json",
    JSON.stringify(
      {
        name: "@lab/api-server",
        version: "0.1.0",
        private: true,
        type: "module",
        dependencies: {
          "@lab/contracts": "*",
          "@lab/domain": "*",
        },
      },
      null,
      2,
    ) + "\n",
  )
  emit(
    "apps/api-server/tsconfig.json",
    JSON.stringify({ extends: "../../packages/tsconfig/tsconfig.base.json" }, null, 2) + "\n",
  )
  emit("apps/api-server/vitest.config.ts", `export default { test: { environment: "node" } }\n`)
  emit(
    "apps/api-server/src/services/quoteService.ts",
    `
import { calculateQuote } from "@lab/domain"
import { normalizeCountryCode } from "@lab/contracts"

export function buildQuoteForCountry(vehicleId: string, priceCents: number, rawCountry: string) {
  return calculateQuote({
    vehicleId,
    basePriceCents: priceCents,
    discountCents: 0,
    countryCode: normalizeCountryCode(rawCountry),
  })
}
`,
  )
  emit(
    "apps/api-server/src/services/vehicleService.ts",
    `
import { describeVehiclePrice, filterVehicles } from "@lab/domain"
import type { VehicleDTO } from "@lab/contracts"

export function listFormattedVehicles(items: VehicleDTO[]) {
  return filterVehicles(items, {}).map(describeVehiclePrice)
}
`,
  )
  emit(
    "apps/api-server/src/services/dealerService.ts",
    `
import { MAX_DEALERS_PER_PAGE } from "@lab/contracts"

export function getDealerPageLimit() {
  return MAX_DEALERS_PER_PAGE
}
`,
  )
  emit(
    "apps/api-server/src/routes/quotes.ts",
    `
import { buildQuoteForCountry } from "../services/quoteService"
export function postQuoteRoute(id: string, price: number, country: string) {
  return buildQuoteForCountry(id, price, country)
}
`,
  )
  emit(
    "apps/api-server/src/routes/vehicles.ts",
    `
import { listFormattedVehicles } from "../services/vehicleService"
export function getVehiclesRoute() {
  return listFormattedVehicles([])
}
`,
  )
  emit(
    "apps/api-server/src/routes/dealers.ts",
    `
import { getDealerPageLimit } from "../services/dealerService"
export function getDealersRoute() {
  return { limit: getDealerPageLimit() }
}
`,
  )
  emit(
    "apps/api-server/src/index.ts",
    `
export * from "./routes/quotes"
export * from "./routes/vehicles"
export * from "./routes/dealers"
`,
  )
  for (const [name, rel] of [
    ["quoteService", "../../src/services/quoteService"],
    ["vehicleService", "../../src/services/vehicleService"],
    ["dealerService", "../../src/services/dealerService"],
    ["quotesRoute", "../../src/routes/quotes"],
    ["vehiclesRoute", "../../src/routes/vehicles"],
    ["dealersRoute", "../../src/routes/dealers"],
  ]) {
    emit(
      `apps/api-server/test/unit/${name}.test.ts`,
      `import { describe, it, expect } from "vitest"\nimport * as mod from "${rel}"\ndescribe("${name}", () => { it("works", () => expect(mod).toBeDefined()) })\n`,
    )
  }

  // Additional utility/domain modules + tests in web-app to bring total files > 220
  for (let i = 1; i <= 20; i++) {
    emit(
      `packages/domain/src/catalog-helper-${i}.ts`,
      `export function helperTag${i}(v: string): string { return "${i}:" + v }\n`,
    )
    emit(
      `packages/domain/test/catalog-helper-${i}.test.ts`,
      `import { describe, it, expect } from "vitest"\nimport { helperTag${i} } from "../src/catalog-helper-${i}"\ndescribe("h${i}", () => { it("ok", () => expect(helperTag${i}("a")).toBe("${i}:a")) })\n`,
    )
  }

  // --- Extended coverage fixtures (Nitro server/utils, Vue provide/inject, defineAsyncComponent, ---
  // --- namespace re-export, circular modules, CJS require, Prisma model-level, Nuxt plugin, dynamic coverage) ---
  emit("packages/domain/src/tax-ns.ts", `export * as taxNs from "./tax"\n`)
  emit(
    "packages/domain/test/namespace-reexport.test.ts",
    `
import { describe, it, expect } from "vitest"
import { taxNs } from "../src/tax-ns"

describe("namespace reexport", () => {
  it("computes vat via ns", () => {
    expect(taxNs.computeVatCents(1000, "NL")).toBe(210)
  })
})
`,
  )

  emit(
    "packages/domain/src/cycle-a.ts",
    `
import { cycleHelperB } from "./cycle-b"
export function cycleEntryA(n: number): number {
  return n <= 0 ? 0 : cycleHelperB(n - 1) + 1
}
`,
  )
  emit(
    "packages/domain/src/cycle-b.ts",
    `
import { cycleEntryA } from "./cycle-a"
export function cycleHelperB(n: number): number {
  return n <= 0 ? 1 : cycleEntryA(n - 1) + 2
}
`,
  )
  emit(
    "packages/domain/test/cycle.test.ts",
    `
import { describe, it, expect } from "vitest"
import { cycleEntryA } from "../src/cycle-a"

describe("circular modules", () => {
  it("resolves cleanly", () => {
    expect(cycleEntryA(2)).toBeGreaterThan(0)
  })
})
`,
  )

  emit(
    "packages/domain/src/dynamic-registry.ts",
    `
export function dynamicDispatchHandler(action: string): string {
  return "handled:" + action
}
`,
  )
  emit(
    "packages/domain/test/dynamic-registry.test.ts",
    `
import { describe, it, expect } from "vitest"

describe("dynamic coverage target", () => {
  it("runs without static import", () => {
    expect(true).toBe(true)
  })
})
`,
  )

  // Nitro server/utils auto-import
  emit(
    "apps/web-app/server/utils/pricingGuard.ts",
    `
export function assertMinQuote(cents: number): boolean {
  return cents >= 100
}
`,
  )
  emit(
    "apps/web-app/server/api/quote-check.post.ts",
    `
export default function handleQuoteCheck(cents: number) {
  return { valid: assertMinQuote(cents) }
}
`,
  )
  emit(
    "apps/web-app/test/unit/serverQuoteCheck.test.ts",
    `
import { describe, it, expect } from "vitest"
import handleQuoteCheck from "../../server/api/quote-check.post"
describe("quoteCheck", () => {
  it("validates via server/utils", () => {
    expect(typeof handleQuoteCheck).toBe("function")
  })
})
`,
  )

  // Vue provide / inject + defineAsyncComponent + Nuxt plugin
  emit(
    "apps/web-app/app/components/ThemeProvider.vue",
    `<script setup lang="ts">
import { provide } from "vue"
provide("themeMode", "dark")
</script>
<template><div class="theme-provider"><slot /></div></template>
`,
  )
  emit(
    "apps/web-app/app/components/SidebarProvider.vue",
    `<script setup lang="ts">
import { provide } from "vue"
provide("sidebarState", "expanded")
</script>
<template><aside><slot /></aside></template>
`,
  )
  emit(
    "apps/web-app/app/components/ThemeBadge.vue",
    `<script setup lang="ts">
import { inject } from "vue"
const themeMode = inject("themeMode")
</script>
<template><span class="theme-badge">{{ themeMode }}</span></template>
`,
  )
  emit(
    "apps/web-app/test/component/ThemeBadge.spec.ts",
    `
import { describe, it, expect } from "vitest"
import ThemeBadge from "../../app/components/ThemeBadge.vue"
describe("ThemeBadge", () => { it("renders", () => expect(ThemeBadge).toBeDefined()) })
`,
  )

  emit(
    "apps/web-app/app/components/AsyncModalBody.vue",
    `<script setup lang="ts">
const props = defineProps<{ message: string }>()
</script>
<template><p>{{ props.message }}</p></template>
`,
  )
  emit(
    "apps/web-app/app/components/AsyncModalHost.vue",
    `<script setup lang="ts">
import { defineAsyncComponent } from "vue"
const AsyncModalBody = defineAsyncComponent(() => import("./AsyncModalBody.vue"))
</script>
<template><AsyncModalBody message="ready" /></template>
`,
  )
  emit(
    "apps/web-app/test/component/AsyncModalHost.spec.ts",
    `
import { describe, it, expect } from "vitest"
import AsyncModalHost from "../../app/components/AsyncModalHost.vue"
describe("AsyncModalHost", () => { it("renders", () => expect(AsyncModalHost).toBeDefined()) })
`,
  )

  emit(
    "apps/web-app/app/plugins/analytics.ts",
    `export default function analyticsPlugin() { return { installed: true } }\n`,
  )

  // CommonJS require() inside api-server
  emit(
    "apps/api-server/src/legacy/cjsHelper.cjs",
    `exports.computeLegacyFee = function computeLegacyFee(cents) { return Math.round(cents * 0.02) }\n`,
  )
  emit(
    "apps/api-server/src/legacy/cjsAdapter.cjs",
    `const helper = require("./cjsHelper.cjs")\nexports.getLegacyFee = (cents) => helper.computeLegacyFee(cents)\n`,
  )
  emit(
    "apps/api-server/test/unit/cjsAdapter.test.ts",
    `import { describe, it, expect } from "vitest"\nimport { getLegacyFee } from "../../src/legacy/cjsAdapter.cjs"\ndescribe("cjs", () => { it("ok", () => expect(getLegacyFee(1000)).toBe(20)) })\n`,
  )

  // Prisma package (packages/db)
  emit(
    "packages/db/package.json",
    JSON.stringify(
      {
        name: "@lab/db",
        version: "0.1.0",
        private: true,
        type: "module",
        exports: { ".": "./src/index.ts" },
      },
      null,
      2,
    ) + "\n",
  )
  emit(
    "packages/db/prisma/schema.prisma",
    `
datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}

generator client {
  provider = "prisma-client-js"
}

enum VehicleStatus {
  ACTIVE
  SOLD
}

model Vehicle {
  id     String        @id
  brand  String
  status VehicleStatus
}

model Dealer {
  id       String  @id
  name     String
  verified Boolean
}
`,
  )
  emit(
    "packages/db/src/vehicleRepo.ts",
    `
export async function findActiveVehicles(prisma: any) {
  return prisma.vehicle.findMany({ where: { status: "ACTIVE" } })
}
`,
  )
  emit(
    "packages/db/src/dealerRepo.ts",
    `
export async function findVerifiedDealers(prisma: any) {
  return prisma.dealer.findMany({ where: { verified: true } })
}
`,
  )
  emit("packages/db/src/index.ts", `export * from "./vehicleRepo"\nexport * from "./dealerRepo"\n`)
  emit(
    "packages/db/test/vehicleRepo.test.ts",
    `
import { describe, it, expect } from "vitest"
import { findActiveVehicles } from "../src/vehicleRepo"
describe("vehicleRepo", () => { it("ok", () => expect(typeof findActiveVehicles).toBe("function")) })
`,
  )
  emit(
    "packages/db/test/dealerRepo.test.ts",
    `
import { describe, it, expect } from "vitest"
import { findVerifiedDealers } from "../src/dealerRepo"
describe("dealerRepo", () => { it("ok", () => expect(typeof findVerifiedDealers).toBe("function")) })
`,
  )

  return count
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const total = generateLabRepo()
  console.log(`Generated blast-radius-lab repo with ${total} files at ${LAB_REPO_DIR}`)
}
