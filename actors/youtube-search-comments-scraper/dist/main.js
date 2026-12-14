// ../../packages/actor-core/src/billing-guard.ts
import { Actor, log as crawleeLog } from "apify";
var ANTI_BOT_OR_ERROR_PATTERNS = [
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
  /enable javascript and cookies to continue/i
];
function isEmptyValue(val) {
  if (val === null || val === void 0) return true;
  if (typeof val === "number") return Number.isNaN(val);
  if (typeof val === "string") return val.trim().length === 0;
  if (val instanceof Date) return Number.isNaN(val.getTime());
  if (Array.isArray(val)) return val.length === 0;
  if (typeof val === "object") return Object.keys(val).length === 0;
  return false;
}
function runBaselineSanityCheck(item, requiredFields) {
  if (item === null || item === void 0) {
    return { valid: false, reason: "Payload is null or undefined" };
  }
  if (typeof item !== "object" || Array.isArray(item)) {
    return { valid: false, reason: "Payload must be a non-empty record object" };
  }
  const record = item;
  const keys = Object.keys(record);
  if (keys.length === 0) {
    return { valid: false, reason: "Payload object has zero keys" };
  }
  const statusCandidate = record.statusCode ?? record.httpStatus ?? record.status;
  if (typeof statusCandidate === "number" && (statusCandidate >= 400 && statusCandidate <= 599 || statusCandidate === 999)) {
    return { valid: false, reason: `Upstream returned error HTTP status ${statusCandidate}` };
  }
  if (record.isBlocked === true || record.isError === true) {
    return { valid: false, reason: "Record explicitly flagged as blocked or error" };
  }
  for (const field of ["pageTitle", "html", "rawHtml", "errorMessage", "blockReason"]) {
    const val = record[field];
    if (typeof val === "string" && val.length > 0) {
      const trimmedVal = field === "pageTitle" ? val.replace(/\s+/g, " ").trim() : val.trim();
      for (const pattern of ANTI_BOT_OR_ERROR_PATTERNS) {
        const matched = field === "pageTitle" ? trimmedVal.search(pattern) === 0 : pattern.test(trimmedVal);
        if (matched) {
          return {
            valid: false,
            reason: `Detected anti-bot/error page signature in "${field}" (${pattern.source})`
          };
        }
      }
    }
  }
  if (requiredFields && requiredFields.length > 0) {
    for (const reqKey of requiredFields) {
      if (isEmptyValue(record[reqKey])) {
        return { valid: false, reason: `Required field "${reqKey}" is missing or empty` };
      }
    }
  } else {
    const hasAnyNonEmpty = keys.some((k) => !isEmptyValue(record[k]));
    if (!hasAnyNonEmpty) {
      return { valid: false, reason: "All fields in payload are empty" };
    }
  }
  return { valid: true };
}
function normalizeValidatorResult(res) {
  if (typeof res === "boolean") {
    return res ? { valid: true } : { valid: false, reason: "Custom sanity validator returned false" };
  }
  return res.valid ? { valid: true } : { valid: false, reason: res.reason || "Custom sanity validation failed" };
}
function normalizeNonnegativeCap(val) {
  return typeof val === "number" && Number.isFinite(val) && val >= 0 ? val : void 0;
}
var NANO_USD = 1e9;
var MAX_SAFE_NANO_USD = Math.floor(Number.MAX_SAFE_INTEGER / 2);
function toSafeNanoUsd(usd) {
  const scaled = Math.round(usd * NANO_USD);
  return Number.isSafeInteger(scaled) && Math.abs(scaled) <= MAX_SAFE_NANO_USD ? scaled : void 0;
}
function parseNonnegativeEnvNumber(names) {
  for (const name of names) {
    const raw = process.env[name];
    if (raw !== void 0 && raw.trim() !== "") {
      const num = Number(raw);
      if (Number.isFinite(num) && num >= 0) {
        return num;
      }
    }
  }
  return void 0;
}
var BillingGuard = class {
  actorName;
  events;
  maxTotalChargeUsd;
  maxPaidDatasetItems;
  requestId;
  estimatedProxyCostPerGbUsd;
  chargeAdapter;
  pushDataAdapter;
  getBytesDownloadedFn;
  simulationMode;
  isMultiTenantCloud;
  grossRevenueEstimated;
  getEstimatedProxyCostUsd;
  exhaustedEvents = /* @__PURE__ */ new Set();
  pendingCharge = Promise.resolve();
  budgetExhausted = false;
  startedAtMs = Date.now();
  peakMemoryMb = Math.round(process.memoryUsage().rss / (1024 * 1024) * 100) / 100;
  manualBytesDownloaded = 0;
  chargedCounts = {};
  totalDatasetItemsCharged = 0;
  skippedSanityFailures = 0;
  sanityFailureReasons = {};
  constructor(options) {
    this.actorName = options.actorName;
    this.events = { ...options.events };
    this.requestId = options.requestId;
    this.chargeAdapter = options.chargeAdapter;
    this.pushDataAdapter = options.pushDataAdapter;
    this.getBytesDownloadedFn = options.getBytesDownloaded;
    this.getEstimatedProxyCostUsd = options.getEstimatedProxyCostUsd;
    this.estimatedProxyCostPerGbUsd = options.estimatedProxyCostPerGbUsd ?? 0;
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
          if (!manager.isMultiTenant) {
            const priceUsd = pricing.perEventPrices[name];
            if (priceUsd === void 0 || !Number.isFinite(priceUsd) || priceUsd < 0) {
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
      "ACTOR_MAX_TOTAL_CHARGE_USD",
      "APIFY_MAX_TOTAL_CHARGE_USD"
    ]);
    if (optMaxUsd !== void 0 && envMaxUsd !== void 0) {
      this.maxTotalChargeUsd = Math.min(optMaxUsd, envMaxUsd);
    } else {
      this.maxTotalChargeUsd = optMaxUsd ?? envMaxUsd;
    }
    const optMaxItems = normalizeNonnegativeCap(options.maxPaidDatasetItems);
    const envMaxItems = parseNonnegativeEnvNumber(["ACTOR_MAX_PAID_DATASET_ITEMS"]);
    if (optMaxItems !== void 0 && envMaxItems !== void 0) {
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
  linkByteCounter(fn) {
    this.getBytesDownloadedFn = fn;
  }
  addBytesDownloaded(bytes) {
    if (Number.isFinite(bytes) && bytes > 0) {
      this.manualBytesDownloaded += bytes;
    }
  }
  isBudgetExhausted() {
    return this.budgetExhausted;
  }
  getSpentNanoUsd() {
    let totalNano = 0;
    for (const [eventName, count] of Object.entries(this.chargedCounts)) {
      if (count <= 0) continue;
      const spec = this.events[eventName];
      if (!spec) continue;
      const priceNano = toSafeNanoUsd(spec.priceUsd);
      if (priceNano === void 0 || spec.priceUsd > 0 && priceNano === 0) return void 0;
      const eventNano = count * priceNano;
      if (!Number.isSafeInteger(eventNano) || totalNano + eventNano > MAX_SAFE_NANO_USD) return void 0;
      totalNano += eventNano;
    }
    return totalNano;
  }
  maxAffordableWithinUsdBudget(priceUsd) {
    if (this.maxTotalChargeUsd === void 0) return Infinity;
    const capNano = toSafeNanoUsd(this.maxTotalChargeUsd);
    const spentNano = this.getSpentNanoUsd();
    const priceNano = toSafeNanoUsd(priceUsd);
    if (capNano !== void 0 && spentNano !== void 0 && priceNano !== void 0 && (priceUsd === 0 || priceNano > 0)) {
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
  getExactGrossRevenueUsd() {
    const spentNano = this.getSpentNanoUsd();
    if (spentNano !== void 0) {
      return spentNano / NANO_USD;
    }
    let total = 0;
    for (const [eventName, count] of Object.entries(this.chargedCounts)) {
      const spec = this.events[eventName];
      if (spec) total += count * spec.priceUsd;
    }
    return total;
  }
  estimateMaxAffordableItems(eventName, countsAsDatasetItem = true) {
    if (!Object.hasOwn(this.events, eventName) || this.exhaustedEvents.has(eventName) || countsAsDatasetItem && this.budgetExhausted) {
      return 0;
    }
    let cap = Infinity;
    if (countsAsDatasetItem && this.maxPaidDatasetItems !== void 0) {
      cap = Math.min(cap, Math.max(0, Math.floor(this.maxPaidDatasetItems - this.totalDatasetItemsCharged)));
    }
    const spec = this.events[eventName];
    if (this.maxTotalChargeUsd !== void 0) {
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
  estimateMaxAffordableBundle(bundleEvents, options) {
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
      bundlePriceUsd += this.events[name].priceUsd * count;
    }
    let reservePriceUsd = 0;
    for (const [name, count] of Object.entries(reserveEvents)) {
      if (!Number.isFinite(count) || count <= 0) continue;
      if (!Object.hasOwn(this.events, name) || this.exhaustedEvents.has(name)) {
        return 0;
      }
      reservePriceUsd += this.events[name].priceUsd * count;
    }
    let cap = Infinity;
    if (datasetItemsPerBundle > 0 && this.maxPaidDatasetItems !== void 0) {
      const remainingItems = Math.max(
        0,
        Math.floor(this.maxPaidDatasetItems) - this.totalDatasetItemsCharged - reserveDatasetItems
      );
      cap = Math.min(cap, Math.floor(remainingItems / datasetItemsPerBundle));
    }
    if (this.maxTotalChargeUsd !== void 0) {
      const capNano = toSafeNanoUsd(this.maxTotalChargeUsd);
      const spentNano = this.getSpentNanoUsd();
      const reserveNano = toSafeNanoUsd(reservePriceUsd);
      const bundleNano = toSafeNanoUsd(bundlePriceUsd);
      if (capNano !== void 0 && spentNano !== void 0 && reserveNano !== void 0 && bundleNano !== void 0 && (bundlePriceUsd === 0 || bundleNano > 0)) {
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
          const price = this.events[name].priceUsd;
          if (price > 0 && Number.isFinite(eventLimit)) {
            minEstimatedRemainingUsd = Math.min(minEstimatedRemainingUsd, (eventLimit + 1) * price);
          }
        }
        if (Number.isFinite(minEstimatedRemainingUsd) && this.maxTotalChargeUsd === void 0 && bundlePriceUsd > 0) {
          const remAfterReserve = Math.max(0, minEstimatedRemainingUsd - reservePriceUsd);
          cap = Math.min(cap, Math.floor(remAfterReserve / bundlePriceUsd));
        }
      }
    }
    return Math.max(0, cap);
  }
  getGrossRevenueUsd() {
    return Math.round(this.getExactGrossRevenueUsd() * 1e6) / 1e6;
  }
  sampleMemory() {
    const rssMb = Math.round(process.memoryUsage().rss / (1024 * 1024) * 100) / 100;
    if (rssMb > this.peakMemoryMb) {
      this.peakMemoryMb = rssMb;
    }
  }
  recordSanityFailure(reason) {
    this.skippedSanityFailures += 1;
    this.sanityFailureReasons[reason] = (this.sanityFailureReasons[reason] ?? 0) + 1;
  }
  /**
   * Validates an item against both built-in anti-404/anti-WAF checks and event/caller validators.
   */
  validateItem(eventName, item, overrideValidator) {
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
  refreshBudget() {
    this.budgetExhausted = this.maxPaidDatasetItems !== void 0 && this.totalDatasetItemsCharged >= Math.floor(this.maxPaidDatasetItems) || Object.keys(this.events).length > 0 && Object.entries(this.events).every(
      ([name, spec]) => this.exhaustedEvents.has(name) || (spec.priceUsd > 0 ? this.maxAffordableWithinUsdBudget(spec.priceUsd) <= 0 : this.maxTotalChargeUsd !== void 0 && this.maxAffordableWithinUsdBudget(0) <= 0)
    );
  }
  enqueue(operation) {
    const next = this.pendingCharge.then(operation);
    this.pendingCharge = next.catch(() => void 0);
    return next;
  }
  charge(params) {
    return this.enqueue(() => this.applyCharge(params));
  }
  async applyCharge(params, persist) {
    this.sampleMemory();
    const { eventName, count = 1, payload, validator, countsAsDatasetItem = false } = params;
    const result = (chargedCount, reason, detail) => ({
      charged: chargedCount > 0,
      chargedCount,
      simulated: this.simulationMode,
      budgetExhausted: this.budgetExhausted,
      reason,
      detail
    });
    if (!Number.isSafeInteger(count) || count <= 0) return result(0, "ZERO_COUNT");
    if (!Object.hasOwn(this.events, eventName)) return result(0, "UNKNOWN_EVENT");
    const spec = this.events[eventName];
    if (payload !== void 0 || validator || spec.requiredFields?.length || spec.validator) {
      const validation = this.validateItem(eventName, payload, validator);
      if (!validation.valid) {
        const detail = validation.reason ?? "Sanity check failed";
        this.recordSanityFailure(detail);
        return result(0, "SANITY_CHECK_FAILED", detail);
      }
    }
    let allowed = count;
    if (countsAsDatasetItem && this.budgetExhausted || this.exhaustedEvents.has(eventName)) {
      return result(0, "BUDGET_LIMIT_REACHED");
    }
    if (this.maxPaidDatasetItems !== void 0 && countsAsDatasetItem) {
      allowed = Math.min(allowed, Math.floor(this.maxPaidDatasetItems - this.totalDatasetItemsCharged));
    }
    if (this.maxTotalChargeUsd !== void 0 && spec.priceUsd > 0) {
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
      return result(0, "BUDGET_LIMIT_REACHED");
    }
    let receipt;
    if (!this.simulationMode && persist && !this.chargeAdapter && !this.pushDataAdapter && !this.isMultiTenantCloud && !this.requestId) {
      const combined = await Actor.pushData(persist, eventName);
      receipt = { ...combined, chargedCount: Math.min(1, combined.chargedCount) };
    } else {
      if (!this.simulationMode) {
        const chargeParams = { eventName, count: allowed, ...this.requestId ? { requestId: this.requestId } : {} };
        receipt = this.chargeAdapter ? await this.chargeAdapter(chargeParams) : await Actor.charge(chargeParams);
      }
      if (persist && (!receipt || receipt.chargedCount > 0)) {
        if (this.pushDataAdapter) await this.pushDataAdapter(persist);
        else await Actor.pushData(persist);
      }
    }
    const actual = receipt?.chargedCount ?? allowed;
    if (!Number.isSafeInteger(actual) || actual < 0 || actual > allowed) throw new Error("Invalid charge receipt");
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
    return result(actual, actual > 0 ? "OK" : "BUDGET_LIMIT_REACHED");
  }
  async chargeAndPush(item, options) {
    const persist = options.pushToDataset !== false;
    const chargeResult = await this.enqueue(() => this.applyCharge(
      { eventName: options.eventName, payload: item, validator: options.validator, countsAsDatasetItem: true },
      persist ? item : void 0
    ));
    return { pushed: persist && chargeResult.charged, chargeResult };
  }
  /**
   * Calculates unit economics & net margin under Apify's official PPE formula:
   * `Profit = (0.8 * Paid_Revenue) - Platform_Usage_Costs`
   */
  getTelemetryReport() {
    this.sampleMemory();
    const durationMs = Math.max(1, Date.now() - this.startedAtMs);
    const durationHours = durationMs / 36e5;
    const effectiveMemoryGb = Math.max(0.25, (parseNonnegativeEnvNumber(["ACTOR_MEMORY_MBYTES", "APIFY_MEMORY_MBYTES"]) ?? this.peakMemoryMb) / 1024);
    const estimatedComputeUnits = effectiveMemoryGb * durationHours;
    const estimatedComputeCostUsd = estimatedComputeUnits * 0.3;
    const bytesDownloaded = (this.getBytesDownloadedFn ? this.getBytesDownloadedFn() : 0) + this.manualBytesDownloaded;
    const gigabytesDownloaded = bytesDownloaded / (1024 * 1024 * 1024);
    const estimatedProxyTrafficCostUsd = this.getEstimatedProxyCostUsd?.() ?? gigabytesDownloaded * this.estimatedProxyCostPerGbUsd;
    const estimatedPlatformUsageCostUsd = estimatedComputeCostUsd + estimatedProxyTrafficCostUsd;
    const grossRevenueUsd = this.getGrossRevenueUsd();
    const developerRevenueShareUsd = 0.8 * grossRevenueUsd;
    const estimatedNetProfitUsd = developerRevenueShareUsd - estimatedPlatformUsageCostUsd;
    const estimatedNetMarginPct = grossRevenueUsd > 0 ? Math.round(estimatedNetProfitUsd / grossRevenueUsd * 1e4) / 100 : 0;
    const totalChargedEvents = Object.values(this.chargedCounts).reduce((acc, n) => acc + n, 0);
    const kilobytesPerChargedEvent = totalChargedEvents > 0 ? Math.round(bytesDownloaded / 1024 / totalChargedEvents * 100) / 100 : 0;
    return {
      actorName: this.actorName,
      mode: this.simulationMode ? "local-simulation" : "cloud-ppe",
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
      estimatedNetMarginPct
    };
  }
  printMarginReport() {
    const r = this.getTelemetryReport();
    const marginBadge = r.totalChargedEvents === 0 ? "N/A (0 billable events)" : r.estimatedNetMarginPct >= 70 ? `${r.estimatedNetMarginPct.toFixed(2)}% (HEALTHY >=70%)` : `${r.estimatedNetMarginPct.toFixed(2)}% (BELOW 70% TARGET - OPTIMIZE TRAFFIC/CU!)`;
    crawleeLog.info(
      [
        `================ [PPE Margin Telemetry: ${r.actorName}] ================`,
        `Billing Mode         : ${r.mode}`,
        `Charged Events       : ${r.totalChargedEvents} ${JSON.stringify(r.eventsCharged)}`,
        `Sanity Skips (Saved) : ${r.skippedSanityFailures}`,
        `Duration / Peak RSS  : ${(r.durationMs / 1e3).toFixed(2)}s / ${r.peakMemoryMb.toFixed(1)} MB (${r.estimatedComputeUnits.toFixed(5)} CU)`,
        `Downstream Traffic   : ${(r.bytesDownloaded / 1024).toFixed(2)} KB (${r.kilobytesPerChargedEvent.toFixed(2)} KB/event)`,
        `${r.grossRevenueEstimated ? "Estimated Revenue    " : "Gross Paid Revenue   "}: $${r.grossRevenueUsd.toFixed(5)}`,
        `80% Dev Share        : $${r.developerRevenueShareUsd.toFixed(5)}`,
        `Platform Usage Cost  : $${r.estimatedPlatformUsageCostUsd.toFixed(6)} (CU: $${r.estimatedComputeCostUsd.toFixed(6)}, Proxy: $${r.estimatedProxyTrafficCostUsd.toFixed(6)})`,
        `Estimated Net Profit : $${r.estimatedNetProfitUsd.toFixed(5)} | Net Margin: ${marginBadge}`,
        `========================================================================`
      ].join("\n")
    );
    return r;
  }
};

// ../../packages/actor-core/src/dual-mode-runner.ts
import http from "http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { Actor as Actor3, log as crawleeLog3 } from "apify";

// ../../packages/actor-core/src/http-engine.ts
import { Actor as Actor2, log as crawleeLog2 } from "apify";
import { gotScraping as gotScraping2 } from "got-scraping";
import { isIP as isIP2 } from "net";
import { setTimeout as delay } from "timers/promises";

// ../../packages/actor-core/src/public-target.ts
import { gotScraping } from "got-scraping";
import { lookup } from "dns/promises";
import { BlockList, isIP } from "net";
var reserved = new BlockList();
var reservedV4 = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4]
];
for (const [address, prefix] of reservedV4) reserved.addSubnet(address, prefix);
reserved.addSubnet("2001::", 23, "ipv6");
reserved.addSubnet("2001:db8::", 32, "ipv6");
reserved.addSubnet("2002::", 16, "ipv6");
reserved.addSubnet("3fff::", 20, "ipv6");
var globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
var RESERVED_DNS_SUFFIX = /(?:^|\.)(localhost|local|localdomain|internal|intranet|private|lan|home|corp|arpa|invalid|test|example|onion|alt)$/;
function publicAddress(address) {
  if (isIP(address) === 4) return !reserved.check(address, "ipv4");
  return isIP(address) === 6 && globalV6.check(address, "ipv6") && !reserved.check(address, "ipv6");
}
function isValidPublicDnsName(name) {
  if (!name || name.length > 253 || RESERVED_DNS_SUFFIX.test(name)) return false;
  const labels = name.split(".");
  if (labels.length < 2) return false;
  const tld = labels[labels.length - 1];
  if (!/^(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/i.test(tld)) return false;
  return labels.every(
    (label) => label.length >= 1 && label.length <= 63 && /^[a-z0-9_](?:[a-z0-9_-]*[a-z0-9_])?$/i.test(label)
  );
}
async function resolvePublicDns(host, proxyUrl, resolver, cache) {
  const key = resolver.href + "|" + host;
  const cached = cache?.get(key);
  if (cached) {
    if (cached.expiresAt > Date.now()) return cached.addresses;
    cache?.delete(key);
  }
  const responses = await Promise.all(
    [1, 28].map(async (type) => {
      const data = await gotScraping({
        url: resolver,
        searchParams: { name: host, type },
        headers: { accept: "application/dns-json" },
        proxyUrl,
        http2: false,
        useHeaderGenerator: false,
        followRedirect: false,
        https: { rejectUnauthorized: true },
        retry: { limit: 0 },
        timeout: { request: 5e3 }
      }).json();
      return { type, data };
    })
  );
  if (responses.every(({ data }) => data.Status !== 0 && data.Status !== 3)) {
    throw new Error(`Public DNS resolver returned transient status ${responses[0].data.Status}`);
  }
  const addresses = [];
  const ttls = [];
  for (const { type, data } of responses) {
    if (data.Status !== 0) continue;
    const matched = (data.Answer ?? []).filter((record) => record.type === type);
    if (matched.length > 0) {
      for (const record of data.Answer ?? []) {
        if (typeof record.TTL === "number" && Number.isFinite(record.TTL)) {
          ttls.push(Math.max(0, record.TTL));
        }
      }
      for (const record of matched) {
        addresses.push({ address: record.data, family: isIP(record.data) });
      }
    }
  }
  if (addresses.length > 0) {
    const ttl = ttls.length > 0 ? Math.min(60, ...ttls) : 0;
    if (cache && ttl > 0 && addresses.every(({ address }) => publicAddress(address))) {
      if (cache.size >= 128) cache.delete(cache.keys().next().value);
      cache.set(key, { addresses, expiresAt: Date.now() + ttl * 1e3 });
    }
  }
  return addresses;
}
async function pinPublicTarget(origin, localProxyUrl, cache) {
  if (!["https:", "http:"].includes(origin.protocol) || origin.username || origin.password) {
    throw new Error("[TargetGuard] Expected a public HTTP(S) URL without credentials");
  }
  if (origin.port !== "") {
    const portNum = Number(origin.port);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      throw new Error("[TargetGuard] Invalid destination port");
    }
  }
  const host = origin.hostname.replace(/^\[|\]$/g, "");
  const family = isIP(host);
  const resolverUrl = process.env.ACTOR_PUBLIC_DNS_RESOLVER_URL;
  const name = host.toLowerCase().replace(/\.$/, "");
  if (!family && !isValidPublicDnsName(name)) {
    throw new Error("[TargetGuard] A public DNS name is required");
  }
  let addresses;
  if (family) {
    addresses = [{ address: host, family }];
  } else if (resolverUrl && localProxyUrl) {
    let resolver;
    try {
      resolver = new URL(resolverUrl);
    } catch {
      throw new Error("[TargetGuard] Invalid ACTOR_PUBLIC_DNS_RESOLVER_URL");
    }
    if (resolver.protocol !== "https:") throw new Error("[TargetGuard] Public DNS resolver must use HTTPS");
    addresses = await resolvePublicDns(name, localProxyUrl, resolver, cache);
  } else {
    addresses = await lookup(name, { all: true });
  }
  if (!addresses.length || addresses.some(({ address: address2 }) => !publicAddress(address2))) {
    throw new Error("[TargetGuard] Destination did not resolve exclusively to public IP addresses");
  }
  const { address, family: version } = addresses.find((entry) => entry.family === 4) ?? addresses[0];
  const pinned = new URL(origin);
  pinned.hostname = version === 6 ? `[${address}]` : address;
  return pinned;
}

// ../../packages/actor-core/src/http-engine.ts
var BROWSER_PROFILES = [
  {
    os: "windows",
    browser: "chrome",
    acceptLanguage: "en-US,en;q=0.9",
    userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    secChUa: '"Google Chrome";v="131", "Chromium";v="131", "Not_A Brand";v="24"',
    secChUaPlatform: '"Windows"'
  },
  {
    os: "macos",
    browser: "chrome",
    acceptLanguage: "en-US,en;q=0.9",
    userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    secChUa: '"Google Chrome";v="131", "Chromium";v="131", "Not_A Brand";v="24"',
    secChUaPlatform: '"macOS"'
  },
  {
    os: "windows",
    browser: "edge",
    acceptLanguage: "en-US,en;q=0.9,en-GB;q=0.8",
    userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
    secChUa: '"Microsoft Edge";v="131", "Chromium";v="131", "Not_A Brand";v="24"',
    secChUaPlatform: '"Windows"'
  },
  {
    os: "macos",
    browser: "chrome",
    acceptLanguage: "en-GB,en-US;q=0.9,en;q=0.8",
    userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
    secChUa: '"Google Chrome";v="130", "Chromium";v="130", "Not_A Brand";v="24"',
    secChUaPlatform: '"macOS"'
  }
];
var RETRIABLE_STATUS_CODES = /* @__PURE__ */ new Set([408, 425, 429, 500, 502, 503, 504]);
var BLOCK_ESCALATION_CODES = /* @__PURE__ */ new Set([403, 429, 999]);
var AsyncSemaphore = class {
  constructor(maxConcurrency) {
    this.maxConcurrency = maxConcurrency;
  }
  maxConcurrency;
  active = 0;
  queue = [];
  async acquire(signal) {
    signal?.throwIfAborted();
    if (this.active < this.maxConcurrency) {
      this.active += 1;
      return;
    }
    await new Promise((resolve, reject) => {
      const onGrant = () => {
        signal?.removeEventListener("abort", onAbort);
        this.active += 1;
        resolve();
      };
      const onAbort = () => {
        const idx = this.queue.indexOf(onGrant);
        if (idx !== -1) this.queue.splice(idx, 1);
        reject(signal?.reason ?? new Error("The operation was aborted"));
      };
      this.queue.push(onGrant);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }
  release() {
    this.active = Math.max(0, this.active - 1);
    const next = this.queue.shift();
    if (next) next();
  }
};
function isBypassedByNoProxy(targetUrl) {
  const raw = process.env.NO_PROXY || process.env.no_proxy;
  if (!raw || !raw.trim()) return false;
  const host = targetUrl.hostname.replace(/^\[|\]$/g, "").toLowerCase().replace(/\.$/, "");
  const port = targetUrl.port || (targetUrl.protocol === "https:" ? "443" : "80");
  for (const entry of raw.split(",")) {
    const token = entry.trim().toLowerCase();
    if (!token) continue;
    if (token === "*") return true;
    let patternHost = token;
    let patternPort;
    if (token.startsWith("[")) {
      const closeIdx = token.indexOf("]");
      if (closeIdx !== -1) {
        patternHost = token.slice(1, closeIdx);
        if (token[closeIdx + 1] === ":") patternPort = token.slice(closeIdx + 2);
      }
    } else {
      const colonIdx = token.lastIndexOf(":");
      if (colonIdx !== -1 && token.indexOf(":") === colonIdx) {
        patternHost = token.slice(0, colonIdx);
        patternPort = token.slice(colonIdx + 1);
      }
    }
    patternHost = patternHost.replace(/\.$/, "");
    if (patternPort && patternPort !== port) continue;
    if (patternHost.startsWith(".")) {
      const suffix = patternHost.slice(1);
      if (host === suffix || host.endsWith(`.${suffix}`)) return true;
    } else if (host === patternHost || host.endsWith(`.${patternHost}`)) {
      return true;
    }
  }
  return false;
}
function getEnvProxyUrl(targetUrl) {
  if (targetUrl && isBypassedByNoProxy(targetUrl)) {
    return void 0;
  }
  const isHttp = targetUrl?.protocol === "http:";
  const raw = isHttp ? process.env.HTTP_PROXY || process.env.http_proxy || process.env.HTTPS_PROXY || process.env.https_proxy || process.env.ALL_PROXY || process.env.all_proxy : process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy || process.env.ALL_PROXY || process.env.all_proxy;
  return raw && raw.trim().length > 0 ? raw.trim() : void 0;
}
function parseRetryAfterMs(header) {
  const raw = (Array.isArray(header) ? header[0] : header)?.trim();
  if (!raw) return void 0;
  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    const seconds = Number(raw);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.min(15e3, Math.round(seconds * 1e3));
    }
    return void 0;
  }
  const dateMs = Date.parse(raw);
  if (Number.isFinite(dateMs)) {
    return Math.min(15e3, Math.max(0, dateMs - Date.now()));
  }
  return void 0;
}
var HttpEngine = class {
  signal;
  maxConcurrency;
  maxRetries;
  baseRetryDelayMs;
  timeoutMs;
  maxResponseBytes;
  rejectMediaStreams;
  defaultProxyTier;
  escalateToDatacenterOnBlock;
  proxyConfigInput;
  customProxyUrls;
  customDatacenterResolver;
  semaphore;
  publicDnsCache = /* @__PURE__ */ new Map();
  profileCursor = 0;
  totalBytesDownloaded = 0;
  estimatedProxyCostUsd = 0;
  totalRequests = 0;
  retriedRequests = 0;
  proxyTierCounts = {
    direct: 0,
    datacenter: 0,
    residential: 0,
    custom: 0
  };
  apifyProxyCache = /* @__PURE__ */ new Map();
  constructor(options = {}) {
    this.signal = options.signal;
    this.maxConcurrency = Math.max(1, options.maxConcurrency ?? 8);
    this.maxRetries = Math.max(0, options.maxRetries ?? 3);
    this.baseRetryDelayMs = Math.max(100, options.baseRetryDelayMs ?? 600);
    this.timeoutMs = Math.max(1e3, options.timeoutMs ?? 2e4);
    this.maxResponseBytes = options.maxResponseBytes ?? 5 * 1024 * 1024;
    this.rejectMediaStreams = options.rejectMediaStreams ?? true;
    this.escalateToDatacenterOnBlock = options.escalateToDatacenterOnBlock ?? true;
    this.proxyConfigInput = options.proxyConfiguration;
    this.customProxyUrls = options.proxyConfiguration?.proxyUrls?.map((u) => u.trim()).filter(Boolean) ?? [];
    this.customDatacenterResolver = options.datacenterProxyUrlResolver;
    this.semaphore = new AsyncSemaphore(this.maxConcurrency);
    if (options.defaultProxyTier) {
      this.defaultProxyTier = options.defaultProxyTier;
    } else if (this.customProxyUrls.length > 0 || options.proxyConfiguration?.apifyProxyGroups?.some((g) => /residential/i.test(g))) {
      crawleeLog2.warning(
        "[HttpEngine][CostGuard] Residential/custom proxy detected in input ($8+/GB risk). Media streams & oversize responses remain strictly blocked."
      );
      this.defaultProxyTier = "custom";
    } else if (options.proxyConfiguration?.useApifyProxy) {
      this.defaultProxyTier = "datacenter";
    } else {
      this.defaultProxyTier = "direct";
    }
  }
  getBytesDownloaded() {
    return this.totalBytesDownloaded;
  }
  getEstimatedProxyCostUsd() {
    return this.estimatedProxyCostUsd;
  }
  getDefaultProxyTier() {
    return this.defaultProxyTier;
  }
  getEstimatedProxyCostPerGbUsd() {
    if (this.proxyTierCounts.residential > 0) {
      return 8;
    }
    if (this.proxyTierCounts.custom > 0) {
      const usesResidential = this.proxyConfigInput?.apifyProxyGroups?.some(
        (g) => /residential/i.test(g)
      );
      return usesResidential ? 8 : 0.5;
    }
    if (this.proxyTierCounts.datacenter > 0) {
      return 0.1;
    }
    return 0;
  }
  getStats() {
    return {
      totalRequests: this.totalRequests,
      retriedRequests: this.retriedRequests,
      totalBytesDownloaded: this.totalBytesDownloaded,
      proxyTierCounts: { ...this.proxyTierCounts }
    };
  }
  nextBrowserProfile() {
    const profile = BROWSER_PROFILES[this.profileCursor % BROWSER_PROFILES.length];
    this.profileCursor += 1;
    return profile;
  }
  async resolveProxyUrl(tier, targetUrl, proxySessionId) {
    if (tier === "direct") {
      return getEnvProxyUrl(targetUrl);
    }
    if (tier === "custom" && this.customProxyUrls.length > 0) {
      const idx = proxySessionId ? Array.from(proxySessionId).reduce((acc, ch) => acc * 31 + ch.charCodeAt(0) >>> 0, 0) % this.customProxyUrls.length : (Math.max(1, this.totalRequests) - 1) % this.customProxyUrls.length;
      return this.customProxyUrls[idx];
    }
    if (tier === "datacenter" && this.customDatacenterResolver) {
      const resolved = await this.customDatacenterResolver();
      if (resolved) return resolved;
    }
    if (Actor2.isAtHome() || Boolean(process.env.APIFY_PROXY_PASSWORD)) {
      const configuredGroups = this.proxyConfigInput?.apifyProxyGroups?.filter(Boolean);
      const selectedGroups = tier === "residential" ? ["RESIDENTIAL"] : tier === "custom" ? configuredGroups : configuredGroups?.filter((group) => !/residential/i.test(group));
      const groups = selectedGroups && selectedGroups.length > 0 ? selectedGroups : void 0;
      const countryCode = this.proxyConfigInput?.apifyProxyCountry?.trim().toUpperCase() || void 0;
      const cacheKey = `${groups ? groups.join(",") : "__AUTO__"}::${countryCode ?? "__ANY__"}`;
      let pending = this.apifyProxyCache.get(cacheKey);
      if (!pending) {
        pending = (async () => {
          try {
            const proxyOpts = {};
            if (groups) proxyOpts.groups = groups;
            if (countryCode) proxyOpts.countryCode = countryCode;
            const cfg = Object.keys(proxyOpts).length > 0 ? await Actor2.createProxyConfiguration(proxyOpts) : await Actor2.createProxyConfiguration();
            return cfg ?? null;
          } catch (err) {
            crawleeLog2.warning(
              `[HttpEngine] Could not initialize Apify Proxy (${err instanceof Error ? err.message : String(err)}); continuing without Apify Proxy.`
            );
            return null;
          }
        })();
        this.apifyProxyCache.set(cacheKey, pending);
      }
      const proxyCfg = await pending;
      if (proxyCfg) {
        const sessionId = proxySessionId ? proxySessionId.replace(/[^a-zA-Z0-9._~]/g, "_").slice(0, 50) : `sess_${(Math.max(1, this.totalRequests) - 1) % 32}`;
        return await proxyCfg.newUrl(sessionId);
      }
    }
    return getEnvProxyUrl(targetUrl);
  }
  async request(options) {
    this.signal?.throwIfAborted();
    const initialUrl = new URL(options.url);
    await this.semaphore.acquire(this.signal);
    try {
      return await this.executeWithRetry(options, initialUrl);
    } finally {
      this.semaphore.release();
    }
  }
  async getJson(url, options = {}) {
    return await this.request({ ...options, url, method: "GET", parseJson: true });
  }
  async postJson(url, jsonBody, options = {}) {
    return await this.request({
      ...options,
      url,
      method: "POST",
      json: jsonBody,
      parseJson: true
    });
  }
  async postFormJson(url, formFields, options = {}) {
    return await this.request({
      ...options,
      url,
      method: "POST",
      form: formFields,
      parseJson: true
    });
  }
  async executeWithRetry(options, initialUrl) {
    const maxRetries = options.maxRetries ?? this.maxRetries;
    const timeoutMs = options.timeoutMs ?? this.timeoutMs;
    let currentTier = options.proxyTier ?? this.defaultProxyTier;
    const startedAt = Date.now();
    let lastError;
    for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
      this.signal?.throwIfAborted();
      this.totalRequests += 1;
      if (attempt > 1) {
        this.retriedRequests += 1;
      }
      const profile = this.nextBrowserProfile();
      const proxyUrl = await this.resolveProxyUrl(currentTier, initialUrl, options.proxySessionId);
      this.proxyTierCounts[currentTier] += 1;
      const customHeaderKeys = new Set(
        Object.keys(options.headers ?? {}).map((h) => h.toLowerCase())
      );
      const hasCustomUa = customHeaderKeys.has("user-agent");
      const wantBrowserHeaders = options.useBrowserHeaders ?? !hasCustomUa;
      const useHeaderGenerator = !options.publicTarget && wantBrowserHeaders;
      const defaultHeaders = {
        "accept-encoding": "gzip, deflate, br",
        ...options.parseJson ? { accept: "application/json, text/plain, */*" } : {},
        ...useHeaderGenerator ? { "accept-language": profile.acceptLanguage } : {},
        ...options.publicTarget && wantBrowserHeaders ? {
          "user-agent": profile.userAgent,
          "accept-language": profile.acceptLanguage,
          "sec-ch-ua": profile.secChUa,
          "sec-ch-ua-mobile": "?0",
          "sec-ch-ua-platform": profile.secChUaPlatform,
          "sec-fetch-dest": options.parseJson ? "empty" : "document",
          "sec-fetch-mode": options.parseJson ? "cors" : "navigate",
          "sec-fetch-site": options.parseJson ? "same-origin" : "none",
          ...options.parseJson ? {} : {
            accept: "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
            "upgrade-insecure-requests": "1"
          }
        } : {}
      };
      const headers = {};
      for (const [k, v] of Object.entries(defaultHeaders)) {
        if (!customHeaderKeys.has(k.toLowerCase())) {
          headers[k] = v;
        }
      }
      if (options.headers) {
        Object.assign(headers, options.headers);
      }
      let bodyPayload = options.body;
      if (options.form) {
        bodyPayload = new URLSearchParams(options.form).toString();
        if (!Object.keys(headers).some((k) => k.toLowerCase() === "content-type")) {
          headers["content-type"] = "application/x-www-form-urlencoded;charset=UTF-8";
        }
      } else if (options.json !== void 0) {
        bodyPayload = JSON.stringify(options.json);
        if (!Object.keys(headers).some((k) => k.toLowerCase() === "content-type")) {
          headers["content-type"] = "application/json";
        }
      }
      const cleanSearchParams = {};
      if (options.searchParams) {
        for (const [k, v] of Object.entries(options.searchParams)) {
          if (v !== void 0) {
            cleanSearchParams[k] = v;
          }
        }
      }
      const isGoogleFrontEnd = /(?:^|\.)(?:google\.com|youtube\.com|googleusercontent\.com|googlesyndication\.com)$/i.test(
        initialUrl.hostname
      );
      const enableHttp2 = !options.publicTarget && (options.http2 ?? (!isGoogleFrontEnd && attempt === 1));
      try {
        let origin = new URL(initialUrl.href);
        for (const [key, value] of Object.entries(cleanSearchParams)) origin.searchParams.set(key, String(value));
        let localProxyUrl = getEnvProxyUrl(origin);
        const useExternalProxy = currentTier !== "direct" && Boolean(proxyUrl);
        const pinned = options.publicTarget ? await pinPublicTarget(origin, localProxyUrl, this.publicDnsCache) : origin;
        const target = options.publicTarget && useExternalProxy ? origin : pinned;
        let initialCookie;
        let initialAuthorization;
        for (const [k, v] of Object.entries(headers)) {
          const lower = k.toLowerCase();
          if (lower === "cookie") initialCookie = v;
          else if (lower === "authorization") initialAuthorization = v;
        }
        let sameOriginChain = true;
        if (options.publicTarget) {
          for (const k of Object.keys(headers)) {
            if (k.toLowerCase() === "host") delete headers[k];
          }
          headers.host = origin.host;
        }
        const tlsName = (url) => {
          const clean = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
          return !clean || isIP2(clean) ? void 0 : clean;
        };
        const stream = gotScraping2.stream({
          url: target,
          signal: this.signal,
          method: options.method ?? "GET",
          headers,
          ...bodyPayload !== void 0 ? { body: bodyPayload } : {},
          ...proxyUrl ? { proxyUrl } : {},
          http2: enableHttp2,
          https: {
            rejectUnauthorized: true,
            ...options.publicTarget && !useExternalProxy ? { serverName: tlsName(origin) } : {}
          },
          ...options.publicTarget ? { hooks: {
            beforeRedirect: [(async (redirect, response) => {
              const rawLocation = response.headers.location;
              const locationStr = Buffer.from(
                Array.isArray(rawLocation) ? rawLocation[0] ?? "" : rawLocation ?? "",
                "latin1"
              ).toString("utf8");
              let next;
              try {
                next = new URL(locationStr, origin);
              } catch {
                throw new Error("[TargetGuard] Invalid redirect location URL");
              }
              if (next.origin !== origin.origin) {
                sameOriginChain = false;
                delete redirect.headers.authorization;
                delete redirect.headers.cookie;
                delete redirect.headers["proxy-authorization"];
              } else if (sameOriginChain) {
                if (initialCookie !== void 0 && redirect.headers.cookie === void 0) {
                  redirect.headers.cookie = initialCookie;
                }
                if (initialAuthorization !== void 0 && redirect.headers.authorization === void 0) {
                  redirect.headers.authorization = initialAuthorization;
                }
              }
              localProxyUrl = getEnvProxyUrl(next);
              const nextPinned = await pinPublicTarget(next, localProxyUrl, this.publicDnsCache);
              redirect.url = useExternalProxy ? next : nextPinned;
              redirect.headers.host = next.host;
              if (!useExternalProxy) {
                redirect.https.serverName = tlsName(next);
              }
              origin = next;
            })]
          } } : {},
          useHeaderGenerator,
          ...useHeaderGenerator ? {
            headerGeneratorOptions: {
              browsers: [{ name: profile.browser, minVersion: 128 }],
              devices: ["desktop"],
              operatingSystems: [profile.os],
              locales: ["en-US"]
            }
          } : {},
          throwHttpErrors: false,
          timeout: { request: timeoutMs },
          retry: { limit: 0 }
          // Managed explicitly by HttpEngine for jitter & tier escalation
        });
        let rawBytes = 0;
        const chunks = [];
        stream.once("response", (res2) => {
          const type = String(res2.headers["content-type"] ?? "").trim().toLowerCase();
          const clHeader = res2.headers["content-length"];
          const contentLength = Number(Array.isArray(clHeader) ? clHeader[0] : clHeader);
          if (this.rejectMediaStreams && /^(video|audio)\//.test(type)) {
            stream.destroy(new Error(`[CostGuard] Blocked media content type ${type}`));
          } else if (contentLength > this.maxResponseBytes) {
            stream.destroy(new Error(`[CostGuard] Response exceeds ${this.maxResponseBytes} bytes`));
          }
        });
        const residential = this.proxyConfigInput?.apifyProxyGroups?.some((group) => /residential/i.test(group));
        const proxyRate = !proxyUrl || currentTier === "direct" ? 0 : currentTier === "residential" ? 8 : currentTier === "custom" ? residential ? 8 : 0.5 : 0.1;
        for await (const data of stream) {
          const chunk = Buffer.isBuffer(data) ? data : Buffer.from(data);
          rawBytes += chunk.length;
          this.totalBytesDownloaded += chunk.length;
          this.estimatedProxyCostUsd += chunk.length / 1024 ** 3 * proxyRate;
          if (rawBytes > this.maxResponseBytes) {
            const limitErr = new Error(`[CostGuard] Response exceeds ${this.maxResponseBytes} bytes`);
            stream.destroy(limitErr);
            throw limitErr;
          }
          chunks.push(chunk);
        }
        const res = stream.response;
        if (!res) throw new Error("Missing HTTP response");
        const canEscalate = !options.publicTarget && BLOCK_ESCALATION_CODES.has(res.statusCode) && currentTier === "direct" && this.escalateToDatacenterOnBlock && (Boolean(this.customDatacenterResolver) || Actor2.isAtHome() || Boolean(process.env.APIFY_PROXY_PASSWORD));
        if (attempt <= maxRetries && (RETRIABLE_STATUS_CODES.has(res.statusCode) || canEscalate)) {
          if (canEscalate) {
            currentTier = "datacenter";
            crawleeLog2.info(`[HttpEngine] Escalating proxy tier direct -> datacenter after HTTP ${res.statusCode} on ${options.url}`);
          }
          const retryAfterMs = parseRetryAfterMs(res.headers["retry-after"]);
          const backoffMs = canEscalate ? 300 : retryAfterMs ?? this.computeBackoffMs(attempt);
          await delay(backoffMs, void 0, { signal: this.signal });
          continue;
        }
        const text = Buffer.concat(chunks, rawBytes).toString("utf8");
        let parsedData;
        if (options.parseJson && text.trim().length > 0) {
          const normalized = text.replace(/^\)\]\}'\s*/, "").trim();
          try {
            parsedData = JSON.parse(normalized);
          } catch (err) {
            if (res.statusCode < 400) throw err;
          }
        }
        return {
          statusCode: res.statusCode,
          headers: res.headers,
          text,
          data: parsedData,
          bytes: rawBytes,
          durationMs: Date.now() - startedAt,
          attempts: attempt,
          proxyTierUsed: currentTier,
          url: options.publicTarget ? origin.href : res.url || options.url
        };
      } catch (err) {
        this.signal?.throwIfAborted();
        lastError = err;
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes("[CostGuard]") || msg.includes("[TargetGuard]") || attempt > maxRetries) {
          throw err;
        }
        const backoffMs = this.computeBackoffMs(attempt);
        crawleeLog2.debug(
          `[HttpEngine] Attempt ${attempt}/${maxRetries + 1} failed (${msg}); retrying in ${backoffMs}ms`
        );
        await delay(backoffMs, void 0, { signal: this.signal });
      }
    }
    throw lastError instanceof Error ? lastError : new Error("HTTP request failed after retries");
  }
  computeBackoffMs(attempt) {
    const exp = this.baseRetryDelayMs * Math.pow(2, attempt - 1);
    const jitter = Math.floor(Math.random() * this.baseRetryDelayMs);
    return Math.min(15e3, exp + jitter);
  }
};

// ../../packages/actor-core/src/dual-mode-runner.ts
function createDefaultLogger() {
  return {
    info: (msg, data) => data ? crawleeLog3.info(msg, data) : crawleeLog3.info(msg),
    warning: (msg, data) => data ? crawleeLog3.warning(msg, data) : crawleeLog3.warning(msg),
    error: (msg, data) => data ? crawleeLog3.error(msg, data) : crawleeLog3.error(msg),
    debug: (msg, data) => data ? crawleeLog3.debug(msg, data) : crawleeLog3.debug(msg)
  };
}
function isStandbyExecution(argv = process.argv, env = process.env) {
  return env.APIFY_META_ORIGIN === "STANDBY" || env.ACTOR_META_ORIGIN === "STANDBY" || env.ACTOR_STANDBY_MODE === "true" || argv.includes("--standby");
}
var InvalidMcpBody = class extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
  status;
};
async function readJsonBody(req, maxBytes = 2 * 1024 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.byteLength;
    if (total > maxBytes) {
      throw new InvalidMcpBody(413, `Request body exceeded ${maxBytes} bytes`);
    }
    chunks.push(buf);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new InvalidMcpBody(400, "Invalid JSON body");
  }
}
function sendJson(res, statusCode, body) {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload)
  });
  res.end(payload);
}
var Capacity = class {
  constructor(maximum) {
    this.maximum = maximum;
  }
  maximum;
  active = 0;
  take() {
    if (this.active >= this.maximum) return false;
    this.active++;
    return true;
  }
  release() {
    this.active = Math.max(0, this.active - 1);
  }
};
function parseMinimumHeaderBudget(raw) {
  if (raw === void 0) return void 0;
  const parts = (Array.isArray(raw) ? raw : [raw]).flatMap((entry) => entry.split(","));
  const valid = [];
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const num = Number(trimmed);
    if (Number.isFinite(num) && num >= 0) {
      valid.push(num);
    }
  }
  return valid.length > 0 ? Math.min(...valid) : void 0;
}
function parseHeaderRequestId(raw) {
  if (raw === void 0) return void 0;
  const parts = (Array.isArray(raw) ? raw : [raw]).flatMap((entry) => entry.split(",")).map((entry) => entry.trim()).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : void 0;
}
function normalizeMcpAcceptHeader(req) {
  const current = req.headers.accept;
  const acceptStr = Array.isArray(current) ? current.join(", ") : current;
  const lower = acceptStr?.toLowerCase();
  if (lower && lower.includes("application/json") && lower.includes("text/event-stream")) {
    return;
  }
  if (!lower || lower.includes("*/*") || lower.includes("application/*") || lower.includes("application/json")) {
    const upgraded = "application/json, text/event-stream";
    req.headers.accept = upgraded;
    let replaced = false;
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      if (req.rawHeaders[i]?.toLowerCase() === "accept") {
        req.rawHeaders[i + 1] = upgraded;
        replaced = true;
      }
    }
    if (!replaced) {
      req.rawHeaders.push("Accept", upgraded);
    }
  }
}
function buildMcpServerInstance(definition, reqHeaders, toolCapacity, signal, options) {
  const mcpServer = new McpServer({
    name: definition.name,
    version: definition.version
  });
  const log = createDefaultLogger();
  for (const tool of definition.mcpTools) {
    mcpServer.tool(
      tool.name,
      tool.description,
      tool.inputShape,
      async (parsedArgs) => {
        if (!toolCapacity.take()) {
          return { isError: true, content: [{ type: "text", text: "Standby tool capacity reached. Retry later." }] };
        }
        try {
          const httpEngine = new HttpEngine({ ...definition.httpOptions, signal });
          const headerBudget = parseMinimumHeaderBudget(reqHeaders["x-apify-max-total-charge-usd"]);
          const requestId = parseHeaderRequestId(reqHeaders["x-actor-request-id"]);
          const billing = new BillingGuard({
            actorName: definition.name,
            events: definition.events,
            maxTotalChargeUsd: headerBudget,
            requestId,
            simulationMode: options?.simulationMode,
            chargeAdapter: options?.chargeAdapter,
            getEstimatedProxyCostUsd: () => httpEngine.getEstimatedProxyCostUsd(),
            getBytesDownloaded: () => httpEngine.getBytesDownloaded()
          });
          const result = tool.requiresBudget && billing.isBudgetExhausted() ? { items: [] } : await tool.handler({
            args: parsedArgs,
            http: httpEngine,
            billing,
            log,
            requestHeaders: reqHeaders,
            isAborting: () => signal.aborted || billing.isBudgetExhausted()
          });
          const billableItems = [];
          let partial = false;
          if (result.chargeEventName || result.getChargeEventName) {
            for (let idx = 0; idx < result.items.length; idx++) {
              const item = result.items[idx];
              if (signal.aborted) {
                if (billableItems.length > 0 && idx < result.items.length) partial = true;
                break;
              }
              if (billing.isBudgetExhausted()) break;
              try {
                const chargeRes = await billing.charge({
                  eventName: result.getChargeEventName?.(item) ?? result.chargeEventName,
                  payload: item,
                  countsAsDatasetItem: true
                });
                if (chargeRes.charged) {
                  billableItems.push(item);
                  await result.onItemCharged?.(item);
                }
              } catch (error) {
                if (!billableItems.length) throw error;
                partial = true;
                log.error(`[MCP:${tool.name}] Billing interrupted after ${billableItems.length} accepted items`);
                break;
              }
            }
          } else {
            billableItems.push(...result.items);
          }
          const telemetry = billing.printMarginReport();
          const responsePayload = {
            actor: definition.name,
            count: billableItems.length,
            items: billableItems,
            ...partial ? { partial: true, warning: "Billing interrupted while preparing the remaining items." } : {},
            billing: {
              mode: telemetry.mode,
              eventsCharged: telemetry.eventsCharged,
              grossRevenueUsd: telemetry.grossRevenueUsd,
              grossRevenueEstimated: telemetry.grossRevenueEstimated,
              bytesDownloaded: telemetry.bytesDownloaded
            }
          };
          const textBlocks = [];
          if (result.summaryText) {
            textBlocks.push({ type: "text", text: result.summaryText });
          }
          textBlocks.push({
            type: "text",
            text: JSON.stringify(responsePayload, null, 2)
          });
          return { content: textBlocks };
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          log.error(`[MCP:${tool.name}] Tool execution failed: ${message}`);
          return {
            isError: true,
            content: [
              {
                type: "text",
                text: `Error executing ${tool.name}: ${message}`
              }
            ]
          };
        } finally {
          toolCapacity.release();
        }
      }
    );
  }
  return mcpServer;
}
async function startStandbyServer(definition, options = {}) {
  const desiredPort = options.port ?? Number(process.env.ACTOR_STANDBY_PORT || process.env.ACTOR_WEB_SERVER_PORT || process.env.APIFY_CONTAINER_PORT || 8080);
  const cloud = Actor3.isAtHome();
  const host = options.host ?? (cloud ? "0.0.0.0" : "127.0.0.1");
  const limit = options.maxConcurrentRequests ?? Number(process.env.ACTOR_STANDBY_MAX_CONCURRENT_REQUESTS || 8);
  if (!Number.isSafeInteger(limit) || limit < 1) throw new Error("Standby concurrency must be a positive integer");
  const requestCapacity = new Capacity(limit);
  const toolCapacity = new Capacity(limit);
  const serverOrigins = [
    process.env.ACTOR_STANDBY_URL,
    process.env.ACTOR_WEB_SERVER_URL,
    process.env.APIFY_CONTAINER_URL
  ].map((value) => value?.trim()).filter((value) => Boolean(value)).map((value) => new URL(value).origin);
  const configuredOrigins = options.allowedOrigins ?? (process.env.ACTOR_STANDBY_ALLOWED_ORIGINS ?? "").split(",").map((value) => value.trim()).filter(Boolean);
  const trustedOrigins = /* @__PURE__ */ new Set([...serverOrigins, ...configuredOrigins.map((value) => {
    const url = new URL(value);
    if (!["https:", "http:"].includes(url.protocol) || url.origin !== value) {
      throw new Error("Standby allowed origins must be HTTP(S) origins without paths");
    }
    return url.origin;
  })]);
  const serverAuthorities = new Set(serverOrigins.map((origin) => new URL(origin).host.toLowerCase()));
  const cleanHost = host.replace(/^\[|\]$/g, "").toLowerCase();
  const formattedHost = cleanHost.includes(":") ? `[${cleanHost}]` : cleanHost;
  const localNames = Array.from(/* @__PURE__ */ new Set(["localhost", "127.0.0.1", "[::1]", formattedHost]));
  const server = http.createServer({
    headersTimeout: 15e3,
    requestTimeout: 3e4,
    connectionsCheckingInterval: 5e3
  }, async (req, res) => {
    try {
      const urlObj = new URL(req.url ?? "/", "http://localhost");
      const pathname = urlObj.pathname;
      const authority = req.headers.host?.trim().toLowerCase();
      const localPort = req.socket.localPort;
      const localHosts = localNames.flatMap(
        (name) => localPort === 80 ? [name, `${name}:80`] : [`${name}:${localPort}`]
      );
      if (!cloud && (!authority || !localHosts.includes(authority) && !serverAuthorities.has(authority))) {
        sendJson(res, 403, { error: "Unrecognized Standby host" });
        return;
      }
      const rawOrigin = req.headers.origin;
      if (rawOrigin !== void 0) {
        let normalizedOrigin;
        try {
          const parsedOrigin = new URL(rawOrigin);
          if (["http:", "https:"].includes(parsedOrigin.protocol) && parsedOrigin.origin.toLowerCase() === rawOrigin.trim().toLowerCase()) {
            normalizedOrigin = parsedOrigin.origin;
          }
        } catch {
          normalizedOrigin = void 0;
        }
        let sameOrigin = false;
        if (authority && normalizedOrigin) {
          try {
            const httpOrigin = new URL(`http://${authority}`).origin;
            const httpsOrigin = cloud ? new URL(`https://${authority}`).origin : void 0;
            sameOrigin = normalizedOrigin === httpOrigin || httpsOrigin !== void 0 && normalizedOrigin === httpsOrigin;
          } catch {
            sameOrigin = false;
          }
        }
        if (!normalizedOrigin || !sameOrigin && !trustedOrigins.has(normalizedOrigin)) {
          sendJson(res, 403, { error: "Unrecognized Standby origin" });
          return;
        }
      }
      if ("x-apify-container-server-readiness-probe" in req.headers) {
        sendJson(res, 200, {
          status: "ready",
          actor: definition.name,
          version: definition.version,
          standby: true,
          mcpPath: "/mcp"
        });
        return;
      }
      if ((pathname === "/" || pathname === "/health") && (req.method === "GET" || req.method === "HEAD")) {
        sendJson(res, 200, {
          status: "ok",
          actor: definition.name,
          version: definition.version,
          description: definition.description,
          mode: "standby",
          mcpEndpoint: "/mcp",
          tools: definition.mcpTools.map((t) => ({
            name: t.name,
            description: t.description
          }))
        });
        return;
      }
      if (pathname === "/mcp" || pathname === "/mcp/") {
        if (req.method === "POST") {
          if (req.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
            req.resume();
            sendJson(res, 415, { jsonrpc: "2.0", id: null, error: { code: -32e3, message: "Expected application/json" } });
            return;
          }
          if (!requestCapacity.take()) {
            res.setHeader("Retry-After", "1");
            res.setHeader("Connection", "close");
            sendJson(res, 503, { jsonrpc: "2.0", id: null, error: { code: -32e3, message: "Standby capacity reached" } });
            return;
          }
          let capacityReleased = false;
          const releaseRequestCapacity = () => {
            if (!capacityReleased) {
              capacityReleased = true;
              requestCapacity.release();
            }
          };
          const controller = new AbortController();
          res.once("finish", releaseRequestCapacity);
          res.once("close", () => {
            releaseRequestCapacity();
            if (!res.writableFinished) controller.abort();
          });
          try {
            const parsedBody = await readJsonBody(req);
            const originalHeaders = { ...req.headers };
            normalizeMcpAcceptHeader(req);
            const mcpServer = buildMcpServerInstance(definition, originalHeaders, toolCapacity, controller.signal, {
              chargeAdapter: options.chargeAdapter,
              simulationMode: options.simulationMode
            });
            const transport = new StreamableHTTPServerTransport({
              sessionIdGenerator: void 0,
              enableJsonResponse: true
            });
            let mcpClosed = false;
            const closeMcpResources = () => {
              if (mcpClosed) return;
              mcpClosed = true;
              void transport.close().catch(() => void 0);
              void mcpServer.close().catch(() => void 0);
            };
            res.once("close", closeMcpResources);
            await mcpServer.connect(transport);
            await transport.handleRequest(req, res, parsedBody);
            if (res.writableEnded) {
              releaseRequestCapacity();
              closeMcpResources();
            }
          } catch (innerErr) {
            releaseRequestCapacity();
            throw innerErr;
          }
          return;
        }
        res.setHeader("Allow", "POST");
        sendJson(res, 405, {
          jsonrpc: "2.0",
          error: {
            code: -32e3,
            message: "Stateless Streamable HTTP MCP endpoint: send JSON-RPC requests via POST /mcp."
          },
          id: null
        });
        return;
      }
      sendJson(res, 404, {
        error: "Not Found",
        hint: "Use POST /mcp for Model Context Protocol requests or GET /health for status."
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (err instanceof InvalidMcpBody) {
        if (err.status === 413) res.setHeader("Connection", "close");
        req.resume();
        sendJson(res, err.status, { jsonrpc: "2.0", id: null, error: { code: -32700, message } });
        return;
      }
      crawleeLog3.error(`[StandbyServer] Unhandled request error: ${message}`);
      if (!res.headersSent) {
        sendJson(res, 500, {
          jsonrpc: "2.0",
          error: { code: -32603, message },
          id: null
        });
      }
    }
  });
  server.maxConnections = 4 * limit + 16;
  await new Promise((resolve, reject) => {
    const onListenError = (err) => reject(err);
    server.once("error", onListenError);
    server.listen(desiredPort, host, () => {
      server.off("error", onListenError);
      resolve();
    });
  });
  const addr = server.address();
  const boundPort = typeof addr === "object" && addr ? addr.port : desiredPort;
  crawleeLog3.info(
    `[DualModeRunner] Standby MCP server for "${definition.name}" listening on http://${host}:${boundPort}/mcp`
  );
  let closePromise;
  return {
    server,
    port: boundPort,
    close: () => {
      if (closePromise) return closePromise;
      if (!server.listening) return Promise.resolve();
      server.closeIdleConnections?.();
      closePromise = new Promise((resolve, reject) => {
        server.close((err) => err ? reject(err) : resolve());
      });
      return closePromise;
    }
  };
}
async function runDualModeActor(definition) {
  await Actor3.init();
  const log = createDefaultLogger();
  if (isStandbyExecution()) {
    const handle = await startStandbyServer(definition);
    let shuttingDown = false;
    const shutdown = async () => {
      if (shuttingDown) return;
      shuttingDown = true;
      log.info(`[DualModeRunner] Shutting down Standby MCP server for ${definition.name}...`);
      await handle.close().catch(() => void 0);
      await Actor3.exit();
    };
    Actor3.on("aborting", () => void shutdown());
    process.once("SIGTERM", () => void shutdown());
    process.once("SIGINT", () => void shutdown());
    return;
  }
  let aborting = false;
  const abortController = new AbortController();
  const onBatchAborting = () => {
    aborting = true;
    abortController.abort();
    log.warning(`[DualModeRunner] Received aborting signal \u2014 stopping in-flight requests cleanly.`);
  };
  Actor3.on("aborting", onBatchAborting);
  let httpEngine;
  let billing;
  try {
    const rawInput = await Actor3.getInput() ?? {};
    const parsedInput = definition.inputSchema.parse(rawInput);
    const proxyConfiguration = definition.extractProxyConfig?.(parsedInput);
    const maxTotalChargeUsd = definition.extractMaxChargeUsd?.(parsedInput);
    httpEngine = new HttpEngine({
      ...definition.httpOptions,
      proxyConfiguration,
      signal: abortController.signal
    });
    billing = new BillingGuard({
      actorName: definition.name,
      events: definition.events,
      maxTotalChargeUsd,
      getEstimatedProxyCostUsd: () => httpEngine.getEstimatedProxyCostUsd(),
      getBytesDownloaded: () => httpEngine.getBytesDownloaded()
    });
    log.info(`[DualModeRunner] Starting Batch run for "${definition.name}" v${definition.version}`);
    const customSummary = await definition.runBatch({
      input: parsedInput,
      http: httpEngine,
      billing,
      log,
      isAborting: () => aborting || billing.isBudgetExhausted()
    });
    const telemetry = billing.printMarginReport();
    await saveRunSummaryBounded(
      {
        ...telemetry,
        ...aborting ? { aborted: true } : {},
        httpStats: httpEngine.getStats(),
        ...customSummary ?? {}
      },
      log
    );
    abortController.abort();
    await exitActorBounded(0);
  } catch (err) {
    if (aborting) {
      log.warning(`[DualModeRunner] Run aborted cleanly during execution.`);
      if (billing && httpEngine) {
        const telemetry = billing.printMarginReport();
        await saveRunSummaryBounded(
          {
            ...telemetry,
            aborted: true,
            httpStats: httpEngine.getStats()
          },
          log
        );
      }
      abortController.abort();
      await exitActorBounded(0);
      return;
    }
    const message = err instanceof Error ? err.message : String(err);
    log.error(`[DualModeRunner] Batch run failed: ${message}`);
    if (billing && httpEngine) {
      const telemetry = billing.printMarginReport();
      await saveRunSummaryBounded(
        {
          ...telemetry,
          failed: true,
          error: message,
          httpStats: httpEngine.getStats()
        },
        log
      );
    }
    abortController.abort();
    await failActorBounded(message);
  } finally {
    Actor3.off("aborting", onBatchAborting);
  }
}
async function saveRunSummaryBounded(payload, log, timeoutMs = 8e3) {
  let timer;
  try {
    await Promise.race([
      Actor3.setValue("RUN_SUMMARY", payload),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`RUN_SUMMARY write timed out after ${timeoutMs}ms`)), timeoutMs);
        timer.unref?.();
      })
    ]);
  } catch (err) {
    log.warning(
      `[DualModeRunner] Skipping RUN_SUMMARY persistence: ${err instanceof Error ? err.message : String(err)}`
    );
  } finally {
    if (timer) clearTimeout(timer);
  }
}
async function exitActorBounded(exitCode, timeoutMs = 1e4) {
  const watchdog = Actor3.isAtHome() ? setTimeout(() => {
    process.exit(exitCode);
  }, timeoutMs) : void 0;
  watchdog?.unref?.();
  try {
    await Actor3.exit();
  } finally {
    if (watchdog) clearTimeout(watchdog);
  }
}
async function failActorBounded(message, timeoutMs = 1e4) {
  const watchdog = Actor3.isAtHome() ? setTimeout(() => {
    process.exit(1);
  }, timeoutMs) : void 0;
  watchdog?.unref?.();
  try {
    await Actor3.fail(message);
  } finally {
    if (watchdog) clearTimeout(watchdog);
  }
}

// ../../packages/actor-core/src/types.ts
import { z } from "zod";
var ProxyConfigurationSchema = z.object({
  useApifyProxy: z.boolean().optional(),
  apifyProxyGroups: z.array(z.string()).optional(),
  apifyProxyCountry: z.string().trim().regex(/^[a-zA-Z]{2}$/, "Must be a 2-letter ISO country code").transform((s) => s.toUpperCase()).optional(),
  proxyUrls: z.array(z.string()).optional()
}).optional();
function cleanStringList(minItems = 0) {
  const base = minItems > 0 ? z.array(z.string().min(1)).min(minItems) : z.array(z.string().min(1)).default([]);
  return z.preprocess(
    (v) => Array.isArray(v) ? v.map((x) => typeof x === "string" ? x.trim() : x).filter((x) => x !== "") : v,
    base
  );
}
function defineMcpTool(tool) {
  return tool;
}

// ../../packages/actor-core/src/index.ts
function isAbortError(err) {
  if (!(err instanceof Error)) return false;
  return err.name === "AbortError" || /\baborted\b/i.test(err.message);
}
function withTargetDefaults(input, targetKeys, defaults) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return input;
  const record = input;
  return targetKeys.every((key) => record[key] === void 0) ? { ...record, ...defaults } : input;
}

// src/actor-definition.ts
import { z as z2 } from "zod";

// src/youtube-search-client.ts
var INNERTUBE_CLIENT = (hl = "en", gl = "US") => ({
  client: {
    clientName: "WEB",
    clientVersion: "2.20250201.00.00",
    hl: hl || "en",
    gl: (gl || "US").toUpperCase()
  }
});
var YT_WEB_HEADERS = {
  origin: "https://www.youtube.com",
  referer: "https://www.youtube.com/",
  "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
};
function extractVideoIdFromUrl(raw) {
  const trimmed = raw.trim();
  if (!trimmed || /^[A-Za-z0-9_-]{11}$/.test(trimmed)) return null;
  try {
    const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : trimmed.startsWith("//") ? `https:${trimmed}` : `https://${trimmed}`;
    const url = new URL(withProto);
    const host = url.hostname.replace(/^(?:www\.|m\.|gaming\.)/i, "").toLowerCase();
    const [kind, id] = url.pathname.split("/").filter(Boolean);
    let candidate;
    if (host === "youtu.be") candidate = kind;
    if (host === "youtube.com" || host === "youtube-nocookie.com" || host === "music.youtube.com") {
      const vParam = url.searchParams.get("v");
      if (vParam && /^[A-Za-z0-9_-]{11}$/.test(vParam)) {
        candidate = vParam;
      } else if (kind === "attribution_link") {
        const inner = url.searchParams.get("u");
        if (inner) {
          const innerUrl = new URL(inner, "https://www.youtube.com");
          candidate = innerUrl.searchParams.get("v");
        }
      } else if (/^(?:shorts|embed|live|v)$/i.test(kind ?? "")) {
        candidate = id;
      }
    }
    return candidate && /^[A-Za-z0-9_-]{11}$/.test(candidate) ? candidate : null;
  } catch {
    return null;
  }
}
function extractVideoId(raw) {
  const trimmed = raw.trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(trimmed)) return trimmed;
  return extractVideoIdFromUrl(trimmed);
}
function parseCompactCount(raw) {
  if (typeof raw === "number" && Number.isFinite(raw)) return Math.max(0, Math.round(raw));
  if (typeof raw !== "string" || !raw.trim()) return 0;
  const m = raw.replace(/,/g, "").match(/(\d+(?:\.\d+)?)\s*([KMB])?(?![a-zA-Z])/i);
  if (!m?.[1]) return 0;
  const base = Number(m[1]);
  if (!Number.isFinite(base)) return 0;
  const suffix = (m[2] ?? "").toUpperCase();
  const mult = suffix === "B" ? 1e9 : suffix === "M" ? 1e6 : suffix === "K" ? 1e3 : 1;
  return Math.round(base * mult);
}
function readRunsText(node) {
  if (!node) return "";
  if (typeof node === "string") return node.trim();
  if (typeof node.content === "string") return node.content.trim();
  if (typeof node.simpleText === "string") return node.simpleText.trim();
  if (Array.isArray(node.runs)) {
    return node.runs.map((r) => String(r?.text ?? "")).join("").trim();
  }
  return "";
}
function parseYoutubeSearchResponse(payload, query) {
  const data = payload;
  const videos = [];
  let continuationToken = null;
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const collectContainers = () => {
    const firstPage = data?.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents;
    if (Array.isArray(firstPage)) return firstPage;
    const commands = Array.isArray(data?.onResponseReceivedCommands) ? data.onResponseReceivedCommands : [];
    const out = [];
    for (const cmd of commands) {
      const appended = cmd?.appendContinuationItemsAction?.continuationItems;
      if (Array.isArray(appended)) out.push(...appended);
    }
    return out;
  };
  for (const section of collectContainers()) {
    if (section?.continuationItemRenderer?.continuationEndpoint?.continuationCommand?.token) {
      continuationToken = String(
        section.continuationItemRenderer.continuationEndpoint.continuationCommand.token
      );
      continue;
    }
    const items = Array.isArray(section?.itemSectionRenderer?.contents) ? section.itemSectionRenderer.contents : section?.videoRenderer || section?.lockupViewModel ? [section] : [];
    for (const entry of items) {
      if (entry?.lockupViewModel && !entry?.videoRenderer) {
        const lv = entry.lockupViewModel;
        if (typeof lv.contentType === "string" && lv.contentType !== "LOCKUP_CONTENT_TYPE_VIDEO" && lv.contentType !== "LOCKUP_CONTENT_TYPE_SHORT") {
          continue;
        }
        const videoId2 = typeof lv.contentId === "string" ? lv.contentId.trim() : "";
        const title2 = readRunsText(lv.metadata?.lockupMetadataViewModel?.title);
        if (!/^[A-Za-z0-9_-]{11}$/.test(videoId2) || !title2) continue;
        let channelName2 = "Unknown";
        let viewCountText = null;
        let publishedTimeText = null;
        const metadataRows = Array.isArray(
          lv.metadata?.lockupMetadataViewModel?.metadata?.contentMetadataViewModel?.metadataRows
        ) ? lv.metadata.lockupMetadataViewModel.metadata.contentMetadataViewModel.metadataRows : [];
        const VIEW_METRIC_RE = /(?:\d[\d.,\s]*[KMB万億]?|\bno\b)\s*(?:views?|watching|回視聴|次观看|次觀看|visualizaciones|vues|Aufrufe|조회|visualizações)/i;
        const TIME_METRIC_RE = /(?:\d+\s*(?:second|minute|hour|day|week|month|year)s?\s*ago|\b(?:streamed|premiered|live)\b|前|il y a\s+\d+|vor\s+\d+|hace\s+\d+|há\s+\d+|刚刚|昨天)/i;
        for (let rowIdx = 0; rowIdx < metadataRows.length; rowIdx++) {
          const parts = (metadataRows[rowIdx]?.metadataParts ?? []).map((part) => readRunsText(part?.text)).filter(Boolean);
          if (parts.length === 0) continue;
          if (rowIdx === 0) {
            const first = parts[0];
            if (!VIEW_METRIC_RE.test(first) && !TIME_METRIC_RE.test(first)) {
              channelName2 = first;
            }
            for (const txt of parts.slice(channelName2 === first ? 1 : 0)) {
              if (!viewCountText && VIEW_METRIC_RE.test(txt)) viewCountText = txt;
              else if (!publishedTimeText && TIME_METRIC_RE.test(txt)) publishedTimeText = txt;
            }
            continue;
          }
          const unmatchedMetrics = [];
          for (const txt of parts) {
            if (!viewCountText && VIEW_METRIC_RE.test(txt)) {
              viewCountText = txt;
            } else if (!publishedTimeText && TIME_METRIC_RE.test(txt)) {
              publishedTimeText = txt;
            } else {
              unmatchedMetrics.push(txt);
            }
          }
          for (const txt of unmatchedMetrics) {
            if (!viewCountText && /\d/.test(txt)) {
              viewCountText = txt;
            } else if (!publishedTimeText) {
              publishedTimeText = txt;
            } else if (channelName2 === "Unknown") {
              channelName2 = txt;
            }
          }
        }
        const avatarBrowse = lv.metadata?.lockupMetadataViewModel?.image?.decoratedAvatarViewModel?.rendererContext?.commandContext?.onTap?.innertubeCommand?.browseEndpoint;
        const lvBrowseId = typeof avatarBrowse?.browseId === "string" && avatarBrowse.browseId.trim() ? avatarBrowse.browseId.trim() : null;
        const lvCanonical = typeof avatarBrowse?.canonicalBaseUrl === "string" && avatarBrowse.canonicalBaseUrl.trim() ? avatarBrowse.canonicalBaseUrl.trim() : null;
        const lvChannelUrl = lvCanonical ? `https://www.youtube.com${lvCanonical}` : lvBrowseId ? `https://www.youtube.com/channel/${lvBrowseId}` : null;
        let durationText = null;
        for (const overlay of lv.contentImage?.thumbnailViewModel?.overlays ?? []) {
          const badgeTxt = overlay?.thumbnailBottomOverlayViewModel?.badges?.[0]?.thumbnailBadgeViewModel?.text;
          if (typeof badgeTxt === "string" && badgeTxt.trim()) {
            durationText = badgeTxt.trim();
            break;
          }
        }
        const sources = lv.contentImage?.thumbnailViewModel?.image?.sources ?? [];
        const thumbnailUrl2 = sources.slice(-1)?.[0]?.url ?? `https://i.ytimg.com/vi/${videoId2}/hqdefault.jpg`;
        videos.push({
          recordType: "video",
          query,
          videoId: videoId2,
          title: title2,
          channelName: channelName2,
          channelId: lvBrowseId,
          channelUrl: lvChannelUrl,
          viewCountText,
          publishedTimeText,
          durationText,
          descriptionSnippet: null,
          thumbnailUrl: thumbnailUrl2,
          videoUrl: `https://www.youtube.com/watch?v=${videoId2}`,
          scrapedAt: nowIso
        });
        continue;
      }
      const vr = entry?.videoRenderer;
      if (!vr || typeof vr.videoId !== "string") continue;
      const videoId = vr.videoId.trim();
      const title = readRunsText(vr.title);
      if (!/^[A-Za-z0-9_-]{11}$/.test(videoId) || !title) continue;
      const ownerRun = vr.ownerText?.runs?.[0] ?? vr.longBylineText?.runs?.[0];
      const channelName = readRunsText(vr.ownerText) || readRunsText(vr.longBylineText) || "Unknown";
      const browseId = ownerRun?.navigationEndpoint?.browseEndpoint?.browseId ?? null;
      const canonicalPath = ownerRun?.navigationEndpoint?.browseEndpoint?.canonicalBaseUrl ?? null;
      const channelUrl = canonicalPath ? `https://www.youtube.com${canonicalPath}` : browseId ? `https://www.youtube.com/channel/${browseId}` : null;
      const thumbs = Array.isArray(vr.thumbnail?.thumbnails) ? vr.thumbnail.thumbnails : [];
      const thumbnailUrl = thumbs.length > 0 && typeof thumbs[thumbs.length - 1]?.url === "string" ? thumbs[thumbs.length - 1].url : `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
      const snippetRuns = vr.detailedMetadataSnippets?.[0]?.snippetText ?? vr.descriptionSnippet;
      const descriptionSnippet = readRunsText(snippetRuns) || null;
      videos.push({
        recordType: "video",
        query,
        videoId,
        title,
        channelName,
        channelId: typeof browseId === "string" ? browseId : null,
        channelUrl,
        viewCountText: readRunsText(vr.viewCountText) || null,
        publishedTimeText: readRunsText(vr.publishedTimeText) || null,
        durationText: readRunsText(vr.lengthText) || null,
        descriptionSnippet,
        thumbnailUrl,
        videoUrl: `https://www.youtube.com/watch?v=${videoId}`,
        scrapedAt: nowIso
      });
    }
  }
  return { videos, continuationToken };
}
function extractCommentPanelToken(nextPayload) {
  const root = nextPayload;
  const watchResults = root?.contents?.twoColumnWatchNextResults?.results?.results?.contents;
  if (Array.isArray(watchResults)) {
    for (const item of watchResults) {
      const section = item?.itemSectionRenderer;
      if (!section) continue;
      if (section.sectionIdentifier === "comment-item-section" || section.targetId === "comments-section") {
        const contents = Array.isArray(section.contents) ? section.contents : [];
        for (const entry of contents) {
          const tok = entry?.continuationItemRenderer?.continuationEndpoint?.continuationCommand?.token;
          if (typeof tok === "string" && tok.length > 0) return tok;
        }
      }
    }
  }
  const panels = root?.engagementPanels;
  if (!Array.isArray(panels)) return null;
  for (const p of panels) {
    const str = JSON.stringify(p);
    if (str.includes("comment-item-section") || str.includes("engagement-panel-comments-section")) {
      const m = str.match(/"continuationCommand":\{"token":"([^"]+)"/);
      if (m?.[1]) return m[1];
    }
  }
  return null;
}
function parseYoutubeCommentsResponse(payload, videoId) {
  const data = payload;
  const mutations = Array.isArray(data?.frameworkUpdates?.entityBatchUpdate?.mutations) ? data.frameworkUpdates.entityBatchUpdate.mutations : [];
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const comments = [];
  for (const m of mutations) {
    const cep = m?.payload?.commentEntityPayload;
    if (!cep) continue;
    const commentId = typeof cep?.properties?.commentId === "string" ? cep.properties.commentId.trim() : "";
    const text = typeof cep?.properties?.content?.content === "string" ? cep.properties.content.content.trim() : "";
    if (!commentId || !text) continue;
    const replyCount = parseCompactCount(cep?.toolbar?.replyCount);
    const authorDisplay = typeof cep?.author?.displayName === "string" && cep.author.displayName.trim() ? cep.author.displayName.trim() : "YouTube User";
    const authorChannelId = typeof cep?.author?.channelId === "string" && cep.author.channelId.trim() ? cep.author.channelId.trim() : null;
    comments.push({
      recordType: "comment",
      videoId,
      commentId,
      channelName: authorDisplay,
      authorChannelId,
      text,
      publishedTimeText: typeof cep?.properties?.publishedTime === "string" && cep.properties.publishedTime.trim() ? cep.properties.publishedTime.trim() : null,
      likeCountText: typeof cep?.toolbar?.likeCountNotliked === "string" ? cep.toolbar.likeCountNotliked.trim() || "0" : "0",
      replyCount,
      videoUrl: `https://www.youtube.com/watch?v=${videoId}`,
      scrapedAt: nowIso
    });
  }
  let nextToken = null;
  const endpoints = Array.isArray(data?.onResponseReceivedEndpoints) ? data.onResponseReceivedEndpoints : [];
  const allowClassicFallback = comments.length === 0;
  for (const ep of endpoints) {
    const items = ep?.reloadContinuationItemsCommand?.continuationItems ?? ep?.appendContinuationItemsAction?.continuationItems ?? [];
    for (const item of items) {
      const tok = item?.continuationItemRenderer?.continuationEndpoint?.continuationCommand?.token;
      if (typeof tok === "string" && tok.length > 10) {
        nextToken = tok;
        continue;
      }
      if (allowClassicFallback) {
        const cr = item?.commentThreadRenderer?.comment?.commentRenderer ?? item?.commentRenderer;
        if (!cr) continue;
        const commentId = typeof cr.commentId === "string" ? cr.commentId.trim() : "";
        const text = readRunsText(cr.contentText);
        if (!commentId || !text) continue;
        const authorChannelId = typeof cr.authorEndpoint?.browseEndpoint?.browseId === "string" && cr.authorEndpoint.browseEndpoint.browseId.trim() ? cr.authorEndpoint.browseEndpoint.browseId.trim() : null;
        comments.push({
          recordType: "comment",
          videoId,
          commentId,
          channelName: readRunsText(cr.authorText) || "YouTube User",
          authorChannelId,
          text,
          publishedTimeText: readRunsText(cr.publishedTimeText) || null,
          likeCountText: readRunsText(cr.voteCount) || "0",
          replyCount: parseCompactCount(cr.replyCount ?? readRunsText(item?.commentThreadRenderer?.replies?.commentRepliesRenderer?.viewReplies?.buttonRenderer?.text)),
          videoUrl: `https://www.youtube.com/watch?v=${videoId}`,
          scrapedAt: nowIso
        });
      }
    }
  }
  return { comments, nextToken };
}
async function searchYoutubeVideos(http2, params) {
  const cleanQuery = params.query.trim();
  if (!cleanQuery || params.maxVideos <= 0) return [];
  const collected = [];
  const seenIds = /* @__PURE__ */ new Set();
  const seenTokens = /* @__PURE__ */ new Set();
  let continuation = null;
  const maxPages = Math.min(20, Math.ceil(params.maxVideos / 12) + 2);
  for (let page = 0; page < maxPages; page++) {
    if (collected.length >= params.maxVideos || params.shouldStop?.()) break;
    const body = continuation ? { context: INNERTUBE_CLIENT(params.language, params.country), continuation } : { context: INNERTUBE_CLIENT(params.language, params.country), query: cleanQuery };
    const res = await http2.postJson("https://www.youtube.com/youtubei/v1/search?prettyPrint=false", body, {
      http2: false,
      useBrowserHeaders: false,
      headers: YT_WEB_HEADERS,
      maxRetries: 2
    });
    if (res.statusCode !== 200 || !res.data) break;
    const parsed = parseYoutubeSearchResponse(res.data, cleanQuery);
    if (parsed.videos.length === 0) break;
    const seenBeforePage = seenIds.size;
    for (const v of parsed.videos) {
      if (collected.length >= params.maxVideos) break;
      if (seenIds.has(v.videoId)) continue;
      seenIds.add(v.videoId);
      if (params.excludeVideoIds?.has(v.videoId)) continue;
      collected.push(v);
    }
    if (seenIds.size === seenBeforePage || !parsed.continuationToken || seenTokens.has(parsed.continuationToken)) break;
    seenTokens.add(parsed.continuationToken);
    continuation = parsed.continuationToken;
  }
  return collected;
}
async function fetchYoutubeVideoComments(http2, params) {
  if (params.maxComments <= 0 || params.shouldStop?.()) return [];
  const initialRes = await http2.postJson(
    "https://www.youtube.com/youtubei/v1/next?prettyPrint=false",
    {
      context: INNERTUBE_CLIENT(params.language, params.country),
      videoId: params.videoId
    },
    {
      http2: false,
      useBrowserHeaders: false,
      headers: YT_WEB_HEADERS,
      maxRetries: 2
    }
  );
  if (initialRes.statusCode !== 200 || !initialRes.data) return [];
  let token = extractCommentPanelToken(initialRes.data);
  if (!token) return [];
  const collected = [];
  const seenIds = /* @__PURE__ */ new Set();
  const seenTokens = /* @__PURE__ */ new Set();
  const maxPages = Math.min(35, Math.ceil(params.maxComments / 15) + 3);
  for (let page = 0; page < maxPages && token; page++) {
    if (collected.length >= params.maxComments || params.shouldStop?.() || seenTokens.has(token)) break;
    seenTokens.add(token);
    const res = await http2.postJson(
      "https://www.youtube.com/youtubei/v1/next?prettyPrint=false",
      {
        context: INNERTUBE_CLIENT(params.language, params.country),
        continuation: token
      },
      {
        http2: false,
        useBrowserHeaders: false,
        headers: YT_WEB_HEADERS,
        maxRetries: 2
      }
    );
    if (res.statusCode !== 200 || !res.data) break;
    const parsed = parseYoutubeCommentsResponse(res.data, params.videoId);
    if (parsed.comments.length === 0) break;
    let addedOnPage = 0;
    for (const c of parsed.comments) {
      if (collected.length >= params.maxComments) break;
      if (seenIds.has(c.commentId)) continue;
      seenIds.add(c.commentId);
      addedOnPage += 1;
      collected.push(c);
    }
    if (addedOnPage === 0) break;
    token = parsed.nextToken;
  }
  return collected;
}

// src/actor-definition.ts
var inputFields = z2.object({
  searchQueries: cleanStringList(0).describe("YouTube search keywords"),
  videoUrls: cleanStringList(0).describe("YouTube video URLs or 11-char IDs to extract comments from"),
  maxVideosPerQuery: z2.number().int().min(1).max(200).default(10),
  maxCommentsPerVideo: z2.number().int().min(1).max(500).default(15),
  country: z2.string().trim().regex(/^[a-zA-Z]{2}$/, "Must be a 2-letter ISO country code").default("US"),
  language: z2.string().trim().min(2).max(10).default("en"),
  maxTotalChargeUsd: z2.number().positive().optional(),
  proxyConfiguration: ProxyConfigurationSchema
});
var YoutubeSearchCommentsInputSchema = z2.preprocess(
  (input) => withTargetDefaults(input, ["searchQueries", "videoUrls"], {
    searchQueries: ["AI agents tutorial"]
  }),
  inputFields
);
var youtubeSearchCommentsActorDefinition = {
  name: "youtube-search-comments-scraper",
  version: "1.0.0",
  description: "Fast pure-HTTP YouTube keyword video search and paginated video comments extractor via Innertube API + Standby MCP Server.",
  inputSchema: YoutubeSearchCommentsInputSchema,
  events: {
    "video-scraped": {
      priceUsd: 15e-4,
      // $1.50 / 1,000 videos
      title: "YouTube Video Scraped",
      description: "Charged once per verified YouTube search video record returned.",
      requiredFields: ["videoId", "title", "videoUrl"],
      validator: (item) => Boolean(item.videoId && item.title) ? { valid: true } : { valid: false, reason: "Missing videoId or title" }
    },
    "comment-scraped": {
      priceUsd: 5e-4,
      // $0.50 / 1,000 comments
      title: "YouTube Comment Scraped",
      description: "Charged once per verified YouTube viewer comment returned.",
      requiredFields: ["videoId", "commentId", "text"],
      validator: (item) => Boolean(item.commentId && item.text) ? { valid: true } : { valid: false, reason: "Empty comment payload" }
    }
  },
  httpOptions: {
    maxConcurrency: 6,
    maxRetries: 2,
    timeoutMs: 18e3
  },
  extractProxyConfig: (input) => input.proxyConfiguration,
  extractMaxChargeUsd: (input) => input.maxTotalChargeUsd,
  runBatch: async ({ input, http: http2, billing, log, isAborting }) => {
    let videosEmitted = 0;
    let commentsEmitted = 0;
    let attemptedTargets = 0;
    let succeededTargets = 0;
    let failedTargets = 0;
    let lastError;
    const seenQueryKeys = /* @__PURE__ */ new Set();
    const uniqueQueries = [];
    for (const rawQ of input.searchQueries) {
      const clean = rawQ.trim().replace(/\s+/g, " ");
      const lower = clean.toLowerCase();
      if (!clean || seenQueryKeys.has(lower)) continue;
      seenQueryKeys.add(lower);
      uniqueQueries.push(clean);
    }
    const seenSearchVideos = /* @__PURE__ */ new Set();
    const seenCommentVideos = /* @__PURE__ */ new Set();
    for (const q of uniqueQueries) {
      if (isAborting() || billing.estimateMaxAffordableItems("video-scraped") <= 0) break;
      const effectiveMaxVideos = Math.min(
        input.maxVideosPerQuery,
        billing.estimateMaxAffordableItems("video-scraped")
      );
      if (effectiveMaxVideos <= 0) break;
      attemptedTargets += 1;
      try {
        const videos = await searchYoutubeVideos(http2, {
          query: q,
          maxVideos: effectiveMaxVideos,
          country: input.country,
          language: input.language,
          excludeVideoIds: seenSearchVideos,
          shouldStop: () => isAborting() || billing.estimateMaxAffordableItems("video-scraped") <= 0
        });
        let queryPushed = 0;
        for (const v of videos) {
          if (isAborting() || billing.estimateMaxAffordableItems("video-scraped") <= 0) break;
          if (seenSearchVideos.has(v.videoId)) continue;
          const { pushed } = await billing.chargeAndPush(v, { eventName: "video-scraped" });
          if (pushed) {
            seenSearchVideos.add(v.videoId);
            queryPushed += 1;
            videosEmitted += 1;
          }
        }
        succeededTargets += 1;
        log.info(`[YouTubeSearch] Query "${q}" -> pushed ${queryPushed} unique videos.`);
      } catch (err) {
        if (isAbortError(err)) throw err;
        failedTargets += 1;
        lastError = err;
        log.warning(
          `[YouTubeSearch] Query "${q}" failed: ${err instanceof Error ? err.message : String(err)} \u2014 continuing ($0.00 charged).`
        );
      }
    }
    for (const rawUrl of input.videoUrls) {
      if (isAborting() || billing.estimateMaxAffordableItems("comment-scraped") <= 0) break;
      const vid = extractVideoId(rawUrl);
      if (!vid) {
        log.warning(`[YouTubeComments] Invalid video URL/ID "${rawUrl}" \u2014 skipped ($0.00).`);
        continue;
      }
      if (seenCommentVideos.has(vid)) continue;
      seenCommentVideos.add(vid);
      const effectiveMaxComments = Math.min(
        input.maxCommentsPerVideo,
        billing.estimateMaxAffordableItems("comment-scraped")
      );
      if (effectiveMaxComments <= 0) break;
      attemptedTargets += 1;
      try {
        const comments = await fetchYoutubeVideoComments(http2, {
          videoId: vid,
          maxComments: effectiveMaxComments,
          country: input.country,
          language: input.language,
          shouldStop: () => isAborting() || billing.estimateMaxAffordableItems("comment-scraped") <= 0
        });
        let videoCommentsPushed = 0;
        for (const c of comments) {
          if (isAborting() || billing.estimateMaxAffordableItems("comment-scraped") <= 0) break;
          const { pushed } = await billing.chargeAndPush(c, { eventName: "comment-scraped" });
          if (pushed) {
            videoCommentsPushed += 1;
            commentsEmitted += 1;
          }
        }
        succeededTargets += 1;
        log.info(`[YouTubeComments] Video ${vid} -> pushed ${videoCommentsPushed} comments.`);
      } catch (err) {
        if (isAbortError(err)) throw err;
        failedTargets += 1;
        lastError = err;
        log.warning(
          `[YouTubeComments] Video ${vid} failed: ${err instanceof Error ? err.message : String(err)} \u2014 continuing ($0.00 charged).`
        );
      }
    }
    if (attemptedTargets > 0 && succeededTargets === 0 && videosEmitted === 0 && commentsEmitted === 0 && lastError) {
      throw lastError;
    }
    return { videosEmitted, commentsEmitted, failedTargets };
  },
  mcpTools: [
    defineMcpTool({
      requiresBudget: true,
      name: "search_youtube_and_comments",
      description: "Search YouTube videos by keyword OR extract paginated viewer comments for a YouTube video URL/ID.",
      inputShape: {
        queryOrVideoUrl: z2.string().trim().min(1).describe('Keyword query (e.g. "AI agents") OR YouTube video URL/ID for comments'),
        mode: z2.enum(["auto", "search", "comments"]).default("auto").describe('Optional routing override: "search" for keyword search, "comments" for video comments, or "auto"'),
        maxResults: z2.number().int().min(1).max(100).default(15),
        country: z2.string().trim().regex(/^[a-zA-Z]{2}$/, "Must be a 2-letter ISO country code").default("US"),
        language: z2.string().trim().min(2).max(10).default("en")
      },
      handler: async ({ args, http: http2, billing, isAborting }) => {
        const raw = args.queryOrVideoUrl.trim();
        const urlVid = extractVideoIdFromUrl(raw);
        const bareVid = /^[A-Za-z0-9_-]{11}$/.test(raw) ? raw : null;
        const looksLikeYoutubeId = Boolean(
          urlVid || bareVid && /[A-Z]/.test(bareVid) && /[a-z0-9]/.test(bareVid)
        );
        const targetCommentVid = args.mode === "comments" ? extractVideoId(raw) : args.mode === "auto" && looksLikeYoutubeId ? urlVid ?? bareVid : null;
        if (args.mode === "comments" && !targetCommentVid) {
          throw new Error(`Invalid YouTube video URL or 11-character video ID for mode="comments": "${raw}"`);
        }
        if (targetCommentVid) {
          const effectiveMaxComments = Math.min(
            args.maxResults,
            billing.estimateMaxAffordableItems("comment-scraped")
          );
          const comments = effectiveMaxComments > 0 ? await fetchYoutubeVideoComments(http2, {
            videoId: targetCommentVid,
            maxComments: effectiveMaxComments,
            country: args.country,
            language: args.language,
            shouldStop: () => Boolean(isAborting?.()) || billing.estimateMaxAffordableItems("comment-scraped") <= 0
          }) : [];
          if (comments.length > 0 || args.mode === "comments" || Boolean(urlVid) || effectiveMaxComments <= 0) {
            return {
              items: comments,
              chargeEventName: "comment-scraped",
              summaryText: `Extracted ${comments.length} YouTube comments for video ${targetCommentVid}.`
            };
          }
        }
        const effectiveMaxVideos = Math.min(
          args.maxResults,
          billing.estimateMaxAffordableItems("video-scraped")
        );
        const videos = effectiveMaxVideos > 0 ? await searchYoutubeVideos(http2, {
          query: raw,
          maxVideos: effectiveMaxVideos,
          country: args.country,
          language: args.language,
          shouldStop: () => Boolean(isAborting?.()) || billing.estimateMaxAffordableItems("video-scraped") <= 0
        }) : [];
        return {
          items: videos,
          chargeEventName: "video-scraped",
          summaryText: `Found ${videos.length} YouTube videos for "${raw}".`
        };
      }
    })
  ]
};

// src/main.ts
await runDualModeActor(youtubeSearchCommentsActorDefinition);
//# sourceMappingURL=main.js.map