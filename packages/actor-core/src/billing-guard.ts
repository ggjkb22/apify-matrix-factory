import { Actor, log as crawleeLog } from 'apify';
import type {
  BillingGuardOptions,
  ChargeAdapter,
  ChargeAdapterResult,
  ChargeAttemptResult,
  EventPricingSpec,
  ItemValidator,
  MarginTelemetryReport,
  PushDataAdapter,
  SanityCheckResult,
} from './types.js';

const ANTI_BOT_OR_ERROR_PATTERNS: RegExp[] = [
  /attention required!\s*\|\s*cloudflare/i,
  /just a moment\.{3}/i,
  /cf-chl-bypass/i,
  /verify you are human/i,
  /pardon our interruption/i,
  /access denied/i,
  /404\s+not\s+found/i,
  /403\s+forbidden/i,
  /rate\s+limit\s+exceeded/i,
  /unusual traffic from your computer network/i,
  /enable javascript and cookies to continue/i,
];

interface ChargeParams<T> {
  eventName: string;
  count?: number;
  payload?: T;
  validator?: ItemValidator<T>;
  countsAsDatasetItem?: boolean;
}

function readHeaderValue(
  headers: Record<string, string | string[] | undefined>,
  lowerName: string,
): string | undefined {
  const direct = headers[lowerName];
  if (direct !== undefined) {
    return (Array.isArray(direct) ? direct[0] : direct)?.trim().toLowerCase();
  }
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lowerName && value !== undefined) {
      return (Array.isArray(value) ? value[0] : value)?.trim().toLowerCase();
    }
  }
  return undefined;
}

/** A soft error or challenge can arrive as HTTP 200. Inspect the page envelope, not free-form user content. */
export function isUnusableHtmlPage(html: string, headers: Record<string, string | string[] | undefined>): boolean {
  if (readHeaderValue(headers, 'cf-mitigated') === 'challenge') return true;
  const wafAction = readHeaderValue(headers, 'x-amzn-waf-action');
  if (wafAction === 'challenge' || wafAction === 'captcha') return true;
  const title = html.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i)?.[1]?.replace(/\s+/g, ' ').trim();
  return Boolean(title && ANTI_BOT_OR_ERROR_PATTERNS.some((pattern) => title.search(pattern) === 0));
}

function isEmptyValue(val: unknown): boolean {
  if (val === null || val === undefined) return true;
  if (typeof val === 'number') return Number.isNaN(val);
  if (typeof val === 'string') return val.trim().length === 0;
  if (val instanceof Date) return Number.isNaN(val.getTime());
  if (Array.isArray(val)) return val.length === 0;
  if (typeof val === 'object') return Object.keys(val as Record<string, unknown>).length === 0;
  return false;
}

/**
 * Built-in baseline sanity inspect to guarantee we NEVER charge users for empty payloads,
 * HTTP 404/403/429 error stubs, or anti-bot WAF / CAPTCHA block pages.
 */
export function runBaselineSanityCheck(
  item: unknown,
  requiredFields?: string[],
): { valid: boolean; reason?: string } {
  if (item === null || item === undefined) {
    return { valid: false, reason: 'Payload is null or undefined' };
  }
  if (typeof item !== 'object' || Array.isArray(item)) {
    return { valid: false, reason: 'Payload must be a non-empty record object' };
  }

  const record = item as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length === 0) {
    return { valid: false, reason: 'Payload object has zero keys' };
  }

  // Check explicit HTTP status code or error flags if present
  const statusCandidate = record.statusCode ?? record.httpStatus ?? record.status;
  if (typeof statusCandidate === 'number' && ((statusCandidate >= 400 && statusCandidate <= 599) || statusCandidate === 999)) {
    return { valid: false, reason: `Upstream returned error HTTP status ${statusCandidate}` };
  }

  if (record.isBlocked === true || record.isError === true) {
    return { valid: false, reason: 'Record explicitly flagged as blocked or error' };
  }

  // Inspect diagnostic text fields for anti-bot / 404 block signatures
  for (const field of ['pageTitle', 'html', 'rawHtml', 'errorMessage', 'blockReason']) {
    const val = record[field];
    if (typeof val === 'string' && val.length > 0) {
      const trimmedVal = field === 'pageTitle' ? val.replace(/\s+/g, ' ').trim() : val.trim();
      for (const pattern of ANTI_BOT_OR_ERROR_PATTERNS) {
        const matched = field === 'pageTitle' ? trimmedVal.search(pattern) === 0 : pattern.test(trimmedVal);
        if (matched) {
          return {
            valid: false,
            reason: `Detected anti-bot/error page signature in "${field}" (${pattern.source})`,
          };
        }
      }
    }
  }

  // Enforce required fields
  if (requiredFields && requiredFields.length > 0) {
    for (const reqKey of requiredFields) {
      if (isEmptyValue(record[reqKey])) {
        return { valid: false, reason: `Required field "${reqKey}" is missing or empty` };
      }
    }
  } else {
    // At least one meaningful non-empty value must exist
    const hasAnyNonEmpty = keys.some((k) => !isEmptyValue(record[k]));
    if (!hasAnyNonEmpty) {
      return { valid: false, reason: 'All fields in payload are empty' };
    }
  }

  return { valid: true };
}

function normalizeValidatorResult(res: SanityCheckResult): { valid: boolean; reason?: string } {
  if (typeof res === 'boolean') {
    return res ? { valid: true } : { valid: false, reason: 'Custom sanity validator returned false' };
  }
  return res.valid ? { valid: true } : { valid: false, reason: res.reason || 'Custom sanity validation failed' };
}

function normalizeNonnegativeCap(val: number | undefined): number | undefined {
  return typeof val === 'number' && Number.isFinite(val) && val >= 0 ? val : undefined;
}

const NANO_USD = 1_000_000_000;
const MAX_SAFE_NANO_USD = Math.floor(Number.MAX_SAFE_INTEGER / 2);

function toSafeNanoUsd(usd: number): number | undefined {
  const scaled = Math.round(usd * NANO_USD);
  return Number.isSafeInteger(scaled) && Math.abs(scaled) <= MAX_SAFE_NANO_USD ? scaled : undefined;
}

function parseNonnegativeEnvNumber(names: string[]): number | undefined {
  for (const name of names) {
    const raw = process.env[name];
    if (raw !== undefined && raw.trim() !== '') {
      const num = Number(raw);
      if (Number.isFinite(num) && num >= 0) {
        return num;
      }
    }
  }
  return undefined;
}

/**
 * BillingGuard: Safe Pay-Per-Event (PPE) monetization gatekeeper & unit-economics telemetry tracker.
 *
 * Core guarantees:
 * 1. Never charges a customer if a scraped item fails baseline or custom sanity checks (protects 5-star reviews).
 * 2. Strictly respects `maxTotalChargeUsd`, `ACTOR_MAX_PAID_DATASET_ITEMS`, and Apify's `eventChargeLimitReached`.
 * 3. Automatically degrades to a simulated local ledger when run outside Apify Cloud PPE without crashing.
 * 4. Computes Apify PPE net profit margin: `Profit = (0.8 * Paid_Revenue) - Platform_Usage_Costs`.
 */
export class BillingGuard {
  private readonly actorName: string;
  private readonly events: Record<string, EventPricingSpec<any>>;
  private readonly maxTotalChargeUsd?: number;
  private readonly maxPaidDatasetItems?: number;
  private readonly requestId?: string;
  private readonly estimatedProxyCostPerGbUsd: number;
  private readonly chargeAdapter?: ChargeAdapter;
  private readonly pushDataAdapter?: PushDataAdapter;
  private getBytesDownloadedFn?: () => number;

  private readonly simulationMode: boolean;
  private readonly isMultiTenantCloud: boolean;
  private readonly grossRevenueEstimated: boolean;
  private readonly getEstimatedProxyCostUsd?: () => number;
  private readonly exhaustedEvents = new Set<string>();
  private pendingCharge: Promise<unknown> = Promise.resolve();
  private budgetExhausted = false;
  private readonly startedAtMs = Date.now();
  private peakMemoryMb = Math.round((process.memoryUsage().rss / (1024 * 1024)) * 100) / 100;
  private manualBytesDownloaded = 0;

  private readonly chargedCounts: Record<string, number> = {};
  private totalDatasetItemsCharged = 0;
  private skippedSanityFailures = 0;
  private readonly sanityFailureReasons: Record<string, number> = {};

  constructor(options: BillingGuardOptions) {
    this.actorName = options.actorName;
    this.events = { ...options.events };
    this.requestId = options.requestId;
    this.chargeAdapter = options.chargeAdapter;
    this.pushDataAdapter = options.pushDataAdapter;
    this.getBytesDownloadedFn = options.getBytesDownloaded;
    this.getEstimatedProxyCostUsd = options.getEstimatedProxyCostUsd;
    this.estimatedProxyCostPerGbUsd = options.estimatedProxyCostPerGbUsd ?? 0;

    // Only activate Cloud PPE charging when either a custom chargeAdapter is injected OR
    // Apify Cloud ChargingManager confirms this Actor actually has PAY_PER_EVENT enabled!
    // Otherwise (local dev, tests, or newly pushed Actor before Monetization is enabled),
    // gracefully run in simulation pass-through mode so valid results are ALWAYS pushed to Dataset.
    let platformPpeEnabled = false;
    let usesRunPrices = false;
    let isMultiTenantCloud = false;
    if (!options.chargeAdapter && Actor.isAtHome() && options.simulationMode !== true) {
      const manager = Actor.getChargingManager();
      const pricing = manager.getPricingInfo();
      platformPpeEnabled = pricing.isPayPerEvent;
      isMultiTenantCloud = Boolean(manager.isMultiTenant);
      if (platformPpeEnabled) {
        for (const [name, spec] of Object.entries(this.events)) {
          if (!Object.hasOwn(pricing.perEventPrices, name)) {
            throw new Error(`Pay-per-event pricing is missing event "${name}"`);
          }
          // A multi-tenant deployment exposes the Actor's price table, not this caller's tier.
          // Keep the configured list price for conservative local limits and flag the estimate.
          if (!manager.isMultiTenant) {
            const priceUsd = pricing.perEventPrices[name];
            if (priceUsd === undefined || !Number.isFinite(priceUsd) || priceUsd < 0) {
              throw new Error(`Missing run price for pay-per-event event "${name}"`);
            }
            this.events[name] = { ...spec, priceUsd };
          }
        }
        usesRunPrices = !manager.isMultiTenant;
      }
    }
    this.isMultiTenantCloud = isMultiTenantCloud;
    this.grossRevenueEstimated = !usesRunPrices;
    this.simulationMode = options.simulationMode ?? !(options.chargeAdapter || platformPpeEnabled);

    const optMaxUsd = normalizeNonnegativeCap(options.maxTotalChargeUsd);
    const envMaxUsd = parseNonnegativeEnvNumber([
      'ACTOR_MAX_TOTAL_CHARGE_USD',
      'APIFY_MAX_TOTAL_CHARGE_USD',
    ]);
    if (optMaxUsd !== undefined && envMaxUsd !== undefined) {
      this.maxTotalChargeUsd = Math.min(optMaxUsd, envMaxUsd);
    } else {
      this.maxTotalChargeUsd = optMaxUsd ?? envMaxUsd;
    }

    const optMaxItems = normalizeNonnegativeCap(options.maxPaidDatasetItems);
    const envMaxItems = parseNonnegativeEnvNumber(['ACTOR_MAX_PAID_DATASET_ITEMS']);
    if (optMaxItems !== undefined && envMaxItems !== undefined) {
      this.maxPaidDatasetItems = Math.min(optMaxItems, envMaxItems);
    } else {
      this.maxPaidDatasetItems = optMaxItems ?? envMaxItems;
    }

    for (const [eventName, spec] of Object.entries(this.events)) {
      if (!Number.isFinite(spec.priceUsd) || spec.priceUsd < 0) throw new Error(`Invalid price for "${eventName}"`);
      this.chargedCounts[eventName] = 0;
    }
    this.refreshBudget();
  }

  public linkByteCounter(fn: () => number): void {
    this.getBytesDownloadedFn = fn;
  }

  public addBytesDownloaded(bytes: number): void {
    if (Number.isFinite(bytes) && bytes > 0) {
      this.manualBytesDownloaded += bytes;
    }
  }

  public isBudgetExhausted(): boolean {
    return this.budgetExhausted;
  }

  private getSpentNanoUsd(): number | undefined {
    let totalNano = 0;
    for (const [eventName, count] of Object.entries(this.chargedCounts)) {
      if (count <= 0) continue;
      const spec = this.events[eventName];
      if (!spec) continue;
      const priceNano = toSafeNanoUsd(spec.priceUsd);
      if (priceNano === undefined || (spec.priceUsd > 0 && priceNano === 0)) return undefined;
      const eventNano = count * priceNano;
      if (!Number.isSafeInteger(eventNano) || totalNano + eventNano > MAX_SAFE_NANO_USD) return undefined;
      totalNano += eventNano;
    }
    return totalNano;
  }

  private maxAffordableWithinUsdBudget(priceUsd: number): number {
    if (this.maxTotalChargeUsd === undefined) return Infinity;
    const capNano = toSafeNanoUsd(this.maxTotalChargeUsd);
    const spentNano = this.getSpentNanoUsd();
    const priceNano = toSafeNanoUsd(priceUsd);
    if (
      capNano !== undefined &&
      spentNano !== undefined &&
      priceNano !== undefined &&
      (priceUsd === 0 || priceNano > 0)
    ) {
      const remainingNano = capNano - spentNano;
      if (remainingNano < 0) return 0;
      if (priceNano > 0) return Math.floor(remainingNano / priceNano);
      return capNano === 0 ? 0 : Infinity;
    }
    const spentUsd = this.getExactGrossRevenueUsd();
    const remaining = this.maxTotalChargeUsd - spentUsd;
    const scaleEps = Math.max(Number.EPSILON, Math.abs(this.maxTotalChargeUsd) * Number.EPSILON * 4);
    if (remaining < -scaleEps) return 0;
    if (priceUsd > 0) return Math.max(0, Math.floor((remaining + scaleEps) / priceUsd));
    return this.maxTotalChargeUsd === 0 ? 0 : Infinity;
  }

  private getExactGrossRevenueUsd(): number {
    const spentNano = this.getSpentNanoUsd();
    if (spentNano !== undefined) {
      return spentNano / NANO_USD;
    }
    let total = 0;
    for (const [eventName, count] of Object.entries(this.chargedCounts)) {
      const spec = this.events[eventName];
      if (spec) total += count * spec.priceUsd;
    }
    return total;
  }

  public estimateMaxAffordableItems(eventName: string, countsAsDatasetItem = true): number {
    if (
      !Object.hasOwn(this.events, eventName) ||
      this.exhaustedEvents.has(eventName) ||
      (countsAsDatasetItem && this.budgetExhausted)
    ) {
      return 0;
    }
    let cap = Infinity;
    if (countsAsDatasetItem && this.maxPaidDatasetItems !== undefined) {
      cap = Math.min(cap, Math.max(0, Math.floor(this.maxPaidDatasetItems - this.totalDatasetItemsCharged)));
    }
    const spec = this.events[eventName]!;
    if (this.maxTotalChargeUsd !== undefined) {
      cap = Math.min(cap, this.maxAffordableWithinUsdBudget(spec.priceUsd));
    }
    if (!this.simulationMode && !this.chargeAdapter) {
      const manager = Actor.getChargingManager();
      if (!manager.isMultiTenant) {
        cap = Math.min(cap, Math.max(0, manager.calculateMaxEventChargeCountWithinLimit(eventName)));
      }
    }
    return cap;
  }

  /**
   * Estimates how many times a multi-event bundle can be charged within the remaining budget,
   * optionally after reserving one-time events (such as channel or app metadata lookups).
   */
  public estimateMaxAffordableBundle(
    bundleEvents: Record<string, number>,
    options?: {
      datasetItemsPerBundle?: number;
      reserveEvents?: Record<string, number>;
      reserveDatasetItems?: number;
    },
  ): number {
    const entries = Object.entries(bundleEvents).filter(([, count]) => Number.isFinite(count) && count > 0);
    if (entries.length === 0) return 0;

    const datasetItemsPerBundle = options?.datasetItemsPerBundle ?? 1;
    const reserveDatasetItems = Math.max(0, Math.floor(options?.reserveDatasetItems ?? 0));
    const reserveEvents = options?.reserveEvents ?? {};

    if (datasetItemsPerBundle > 0 && this.budgetExhausted) return 0;

    let bundlePriceUsd = 0;
    for (const [name, count] of entries) {
      if (!Object.hasOwn(this.events, name) || this.exhaustedEvents.has(name)) {
        return 0;
      }
      bundlePriceUsd += this.events[name]!.priceUsd * count;
    }

    let reservePriceUsd = 0;
    for (const [name, count] of Object.entries(reserveEvents)) {
      if (!Number.isFinite(count) || count <= 0) continue;
      if (!Object.hasOwn(this.events, name) || this.exhaustedEvents.has(name)) {
        return 0;
      }
      reservePriceUsd += this.events[name]!.priceUsd * count;
    }

    let cap = Infinity;
    if (datasetItemsPerBundle > 0 && this.maxPaidDatasetItems !== undefined) {
      const remainingItems = Math.max(
        0,
        Math.floor(this.maxPaidDatasetItems) - this.totalDatasetItemsCharged - reserveDatasetItems,
      );
      cap = Math.min(cap, Math.floor(remainingItems / datasetItemsPerBundle));
    }

    if (this.maxTotalChargeUsd !== undefined) {
      const capNano = toSafeNanoUsd(this.maxTotalChargeUsd);
      const spentNano = this.getSpentNanoUsd();
      const reserveNano = toSafeNanoUsd(reservePriceUsd);
      const bundleNano = toSafeNanoUsd(bundlePriceUsd);
      if (
        capNano !== undefined &&
        spentNano !== undefined &&
        reserveNano !== undefined &&
        bundleNano !== undefined &&
        (bundlePriceUsd === 0 || bundleNano > 0)
      ) {
        const remainingNano = capNano - spentNano - reserveNano;
        if (remainingNano < 0) return 0;
        if (bundleNano > 0) {
          cap = Math.min(cap, Math.floor(remainingNano / bundleNano));
        } else if (capNano === 0) {
          return 0;
        }
      } else {
        const remaining = this.maxTotalChargeUsd - this.getExactGrossRevenueUsd() - reservePriceUsd;
        const scaleEps = Math.max(Number.EPSILON, Math.abs(this.maxTotalChargeUsd) * Number.EPSILON * 4);
        if (remaining < -scaleEps) return 0;
        if (bundlePriceUsd > 0) {
          cap = Math.min(cap, Math.max(0, Math.floor((remaining + scaleEps) / bundlePriceUsd)));
        } else if (this.maxTotalChargeUsd === 0) {
          return 0;
        }
      }
    }

    if (!this.simulationMode && !this.chargeAdapter) {
      const manager = Actor.getChargingManager();
      if (!manager.isMultiTenant) {
        let minEstimatedRemainingUsd = Infinity;
        for (const [name, count] of entries) {
          const eventLimit = Math.max(0, manager.calculateMaxEventChargeCountWithinLimit(name));
          const reservedForEvent = Math.max(0, reserveEvents[name] ?? 0);
          cap = Math.min(cap, Math.floor(Math.max(0, eventLimit - reservedForEvent) / count));
          const price = this.events[name]!.priceUsd;
          if (price > 0 && Number.isFinite(eventLimit)) {
            minEstimatedRemainingUsd = Math.min(minEstimatedRemainingUsd, (eventLimit + 1) * price);
          }
        }
        if (Number.isFinite(minEstimatedRemainingUsd) && this.maxTotalChargeUsd === undefined && bundlePriceUsd > 0) {
          const remAfterReserve = Math.max(0, minEstimatedRemainingUsd - reservePriceUsd);
          cap = Math.min(cap, Math.floor(remAfterReserve / bundlePriceUsd));
        }
      }
    }

    return Math.max(0, cap);
  }

  public getGrossRevenueUsd(): number {
    return Math.round(this.getExactGrossRevenueUsd() * 1_000_000) / 1_000_000;
  }

  private sampleMemory(): void {
    const rssMb = Math.round((process.memoryUsage().rss / (1024 * 1024)) * 100) / 100;
    if (rssMb > this.peakMemoryMb) {
      this.peakMemoryMb = rssMb;
    }
  }

  private recordSanityFailure(reason: string): void {
    this.skippedSanityFailures += 1;
    this.sanityFailureReasons[reason] = (this.sanityFailureReasons[reason] ?? 0) + 1;
  }

  /**
   * Validates an item against both built-in anti-404/anti-WAF checks and event/caller validators.
   */
  public validateItem<T>(
    eventName: string,
    item: T,
    overrideValidator?: ItemValidator<T>,
  ): { valid: boolean; reason?: string } {
    const spec = this.events[eventName];
    const baseline = runBaselineSanityCheck(item, spec?.requiredFields);
    if (!baseline.valid) {
      return baseline;
    }

    if (spec?.validator) {
      const specCheck = normalizeValidatorResult(spec.validator(item));
      if (!specCheck.valid) {
        return specCheck;
      }
    }

    if (overrideValidator) {
      const customCheck = normalizeValidatorResult(overrideValidator(item));
      if (!customCheck.valid) {
        return customCheck;
      }
    }

    return { valid: true };
  }

  private refreshBudget(): void {
    this.budgetExhausted =
      (this.maxPaidDatasetItems !== undefined && this.totalDatasetItemsCharged >= Math.floor(this.maxPaidDatasetItems)) ||
      (Object.keys(this.events).length > 0 &&
        Object.entries(this.events).every(
          ([name, spec]) =>
            this.exhaustedEvents.has(name) ||
            (spec.priceUsd > 0
              ? this.maxAffordableWithinUsdBudget(spec.priceUsd) <= 0
              : this.maxTotalChargeUsd !== undefined && this.maxAffordableWithinUsdBudget(0) <= 0),
        ));
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.pendingCharge.then(operation);
    this.pendingCharge = next.catch(() => undefined);
    return next;
  }

  public charge<T = unknown>(params: ChargeParams<T>): Promise<ChargeAttemptResult> {
    return this.enqueue(() => this.applyCharge(params));
  }

  private async applyCharge<T>(params: ChargeParams<T>, persist?: Record<string, unknown>): Promise<ChargeAttemptResult> {
    this.sampleMemory();
    const { eventName, count = 1, payload, validator, countsAsDatasetItem = false } = params;
    const result = (chargedCount: number, reason: ChargeAttemptResult['reason'], detail?: string): ChargeAttemptResult => ({
      charged: chargedCount > 0, chargedCount, simulated: this.simulationMode,
      budgetExhausted: this.budgetExhausted, reason, detail,
    });
    if (!Number.isSafeInteger(count) || count <= 0) return result(0, 'ZERO_COUNT');
    if (!Object.hasOwn(this.events, eventName)) return result(0, 'UNKNOWN_EVENT');
    const spec = this.events[eventName]!;
    if (payload !== undefined || validator || spec.requiredFields?.length || spec.validator) {
      const validation = this.validateItem(eventName, payload as T, validator);
      if (!validation.valid) {
        const detail = validation.reason ?? 'Sanity check failed';
        this.recordSanityFailure(detail);
        return result(0, 'SANITY_CHECK_FAILED', detail);
      }
    }

    let allowed = count;
    if ((countsAsDatasetItem && this.budgetExhausted) || this.exhaustedEvents.has(eventName)) {
      return result(0, 'BUDGET_LIMIT_REACHED');
    }
    if (this.maxPaidDatasetItems !== undefined && countsAsDatasetItem) {
      allowed = Math.min(allowed, Math.floor(this.maxPaidDatasetItems - this.totalDatasetItemsCharged));
    }
    if (this.maxTotalChargeUsd !== undefined && spec.priceUsd > 0) {
      allowed = Math.min(allowed, this.maxAffordableWithinUsdBudget(spec.priceUsd));
    } else if (this.maxTotalChargeUsd === 0 && spec.priceUsd === 0) {
      allowed = 0;
    }
    if (!this.simulationMode && !this.chargeAdapter) {
      const manager = Actor.getChargingManager();
      if (!manager.isMultiTenant) {
        allowed = Math.min(allowed, manager.calculateMaxEventChargeCountWithinLimit(eventName));
      }
    }
    if (allowed <= 0) {
      this.exhaustedEvents.add(eventName);
      this.refreshBudget();
      return result(0, 'BUDGET_LIMIT_REACHED');
    }

    let receipt: ChargeAdapterResult | undefined;
    if (
      !this.simulationMode &&
      persist &&
      !this.chargeAdapter &&
      !this.pushDataAdapter &&
      !this.isMultiTenantCloud &&
      !this.requestId
    ) {
      // The SDK writes the row before charging. The receipt aggregates the
      // explicit event and the synthetic default-dataset event for this row.
      const combined = await Actor.pushData(persist, eventName);
      receipt = { ...combined, chargedCount: Math.min(1, combined.chargedCount) };
    } else {
      if (!this.simulationMode) {
        const chargeParams = { eventName, count: allowed, ...(this.requestId ? { requestId: this.requestId } : {}) };
        receipt = this.chargeAdapter ? await this.chargeAdapter(chargeParams) : await Actor.charge(chargeParams);
      }
      if (persist && (!receipt || receipt.chargedCount > 0)) {
        if (this.pushDataAdapter) await this.pushDataAdapter(persist);
        else await Actor.pushData(persist);
      }
    }
    const actual = receipt?.chargedCount ?? allowed;
    if (!Number.isSafeInteger(actual) || actual < 0 || actual > allowed) throw new Error('Invalid charge receipt');
    if (actual === 0 && !receipt?.eventChargeLimitReached) {
      throw new Error(`Charge for "${eventName}" was not acknowledged`);
    }
    this.chargedCounts[eventName] = (this.chargedCounts[eventName] ?? 0) + actual;
    if (countsAsDatasetItem) this.totalDatasetItemsCharged += actual;
    if (receipt?.eventChargeLimitReached || actual < allowed) {
      this.exhaustedEvents.add(eventName);
      if (!this.isMultiTenantCloud) {
        for (const [name, remaining] of Object.entries(receipt?.chargeableWithinLimit ?? {})) {
          if (remaining <= 0) this.exhaustedEvents.add(name);
        }
      }
    }
    this.refreshBudget();
    return result(actual, actual > 0 ? 'OK' : 'BUDGET_LIMIT_REACHED');
  }

  public async chargeAndPush<T extends Record<string, unknown>>(
    item: T,
    options: { eventName: string; validator?: ItemValidator<T>; pushToDataset?: boolean },
  ): Promise<{ pushed: boolean; chargeResult: ChargeAttemptResult }> {
    const persist = options.pushToDataset !== false;
    const chargeResult = await this.enqueue(() => this.applyCharge(
      { eventName: options.eventName, payload: item, validator: options.validator, countsAsDatasetItem: true },
      persist ? item : undefined,
    ));
    return { pushed: persist && chargeResult.charged, chargeResult };
  }

  /**
   * Calculates unit economics & net margin under Apify's official PPE formula:
   * `Profit = (0.8 * Paid_Revenue) - Platform_Usage_Costs`
   */
  public getTelemetryReport(): MarginTelemetryReport {
    this.sampleMemory();
    const durationMs = Math.max(1, Date.now() - this.startedAtMs);
    const durationHours = durationMs / 3_600_000;
    // Apify allocates at minimum 0.25 GB (256MB) or 0.5 GB container; use max(0.25, peakRssGb) for realistic CU estimate
    const effectiveMemoryGb = Math.max(0.25, (parseNonnegativeEnvNumber(['ACTOR_MEMORY_MBYTES', 'APIFY_MEMORY_MBYTES']) ?? this.peakMemoryMb) / 1024);
    const estimatedComputeUnits = effectiveMemoryGb * durationHours;
    // Apify PPE platform compute cost rate is ~$0.30 per Compute Unit
    const estimatedComputeCostUsd = estimatedComputeUnits * 0.3;

    const bytesDownloaded = (this.getBytesDownloadedFn ? this.getBytesDownloadedFn() : 0) + this.manualBytesDownloaded;
    const gigabytesDownloaded = bytesDownloaded / (1024 * 1024 * 1024);
    const estimatedProxyTrafficCostUsd = this.getEstimatedProxyCostUsd?.() ?? gigabytesDownloaded * this.estimatedProxyCostPerGbUsd;

    const estimatedPlatformUsageCostUsd = estimatedComputeCostUsd + estimatedProxyTrafficCostUsd;
    const grossRevenueUsd = this.getGrossRevenueUsd();
    const developerRevenueShareUsd = 0.8 * grossRevenueUsd;
    const estimatedNetProfitUsd = developerRevenueShareUsd - estimatedPlatformUsageCostUsd;
    const estimatedNetMarginPct =
      grossRevenueUsd > 0
        ? Math.round((estimatedNetProfitUsd / grossRevenueUsd) * 10000) / 100
        : 0;

    const totalChargedEvents = Object.values(this.chargedCounts).reduce((acc, n) => acc + n, 0);
    const kilobytesPerChargedEvent =
      totalChargedEvents > 0
        ? Math.round((bytesDownloaded / 1024 / totalChargedEvents) * 100) / 100
        : 0;

    return {
      actorName: this.actorName,
      mode: this.simulationMode ? 'local-simulation' : 'cloud-ppe',
      durationMs,
      peakMemoryMb: this.peakMemoryMb,
      bytesDownloaded,
      kilobytesPerChargedEvent,
      eventsCharged: { ...this.chargedCounts },
      totalChargedEvents,
      skippedSanityFailures: this.skippedSanityFailures,
      sanityFailureReasons: { ...this.sanityFailureReasons },
      budgetExhausted: this.budgetExhausted,
      grossRevenueUsd: Number(grossRevenueUsd.toFixed(6)),
      grossRevenueEstimated: this.grossRevenueEstimated,
      developerRevenueShareUsd: Number(developerRevenueShareUsd.toFixed(6)),
      estimatedComputeUnits: Number(estimatedComputeUnits.toFixed(6)),
      estimatedComputeCostUsd: Number(estimatedComputeCostUsd.toFixed(6)),
      estimatedProxyTrafficCostUsd: Number(estimatedProxyTrafficCostUsd.toFixed(6)),
      estimatedPlatformUsageCostUsd: Number(estimatedPlatformUsageCostUsd.toFixed(6)),
      estimatedNetProfitUsd: Number(estimatedNetProfitUsd.toFixed(6)),
      estimatedNetMarginPct,
    };
  }

  public printMarginReport(): MarginTelemetryReport {
    const r = this.getTelemetryReport();
    const marginBadge =
      r.totalChargedEvents === 0
        ? 'N/A (0 billable events)'
        : r.estimatedNetMarginPct >= 70
          ? `${r.estimatedNetMarginPct.toFixed(2)}% (HEALTHY >=70%)`
          : `${r.estimatedNetMarginPct.toFixed(2)}% (BELOW 70% TARGET - OPTIMIZE TRAFFIC/CU!)`;

    crawleeLog.info(
      [
        `================ [PPE Margin Telemetry: ${r.actorName}] ================`,
        `Billing Mode         : ${r.mode}`,
        `Charged Events       : ${r.totalChargedEvents} ${JSON.stringify(r.eventsCharged)}`,
        `Sanity Skips (Saved) : ${r.skippedSanityFailures}`,
        `Duration / Peak RSS  : ${(r.durationMs / 1000).toFixed(2)}s / ${r.peakMemoryMb.toFixed(1)} MB (${r.estimatedComputeUnits.toFixed(5)} CU)`,
        `Downstream Traffic   : ${(r.bytesDownloaded / 1024).toFixed(2)} KB (${r.kilobytesPerChargedEvent.toFixed(2)} KB/event)`,
        `${r.grossRevenueEstimated ? 'Estimated Revenue    ' : 'Gross Paid Revenue   '}: $${r.grossRevenueUsd.toFixed(5)}`,
        `80% Dev Share        : $${r.developerRevenueShareUsd.toFixed(5)}`,
        `Platform Usage Cost  : $${r.estimatedPlatformUsageCostUsd.toFixed(6)} (CU: $${r.estimatedComputeCostUsd.toFixed(6)}, Proxy: $${r.estimatedProxyTrafficCostUsd.toFixed(6)})`,
        `Estimated Net Profit : $${r.estimatedNetProfitUsd.toFixed(5)} | Net Margin: ${marginBadge}`,
        `========================================================================`,
      ].join('\n'),
    );
    return r;
  }
}
