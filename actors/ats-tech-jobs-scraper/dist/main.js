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
  if (typeof val === "string") return val.trim().length === 0;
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
  if (typeof statusCandidate === "number" && statusCandidate >= 400 && statusCandidate <= 599) {
    return { valid: false, reason: `Upstream returned error HTTP status ${statusCandidate}` };
  }
  if (record.isBlocked === true || record.isError === true) {
    return { valid: false, reason: "Record explicitly flagged as blocked or error" };
  }
  for (const field of ["pageTitle", "html", "rawHtml", "errorMessage", "blockReason"]) {
    const val = record[field];
    if (typeof val === "string" && val.length > 0) {
      const trimmedVal = val.trim();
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
    if (!options.chargeAdapter && Actor.isAtHome() && options.simulationMode !== true) {
      const manager = Actor.getChargingManager();
      const pricing = manager.getPricingInfo();
      platformPpeEnabled = pricing.isPayPerEvent;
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
    this.grossRevenueEstimated = !usesRunPrices;
    this.simulationMode = options.simulationMode ?? !(options.chargeAdapter || platformPpeEnabled);
    const envMaxUsd = parseNonnegativeEnvNumber([
      "ACTOR_MAX_TOTAL_CHARGE_USD",
      "APIFY_MAX_TOTAL_CHARGE_USD"
    ]);
    if (options.maxTotalChargeUsd !== void 0 && envMaxUsd !== void 0) {
      this.maxTotalChargeUsd = Math.min(options.maxTotalChargeUsd, envMaxUsd);
    } else {
      this.maxTotalChargeUsd = options.maxTotalChargeUsd ?? envMaxUsd;
    }
    const envMaxItems = parseNonnegativeEnvNumber(["ACTOR_MAX_PAID_DATASET_ITEMS"]);
    if (options.maxPaidDatasetItems !== void 0 && envMaxItems !== void 0) {
      this.maxPaidDatasetItems = Math.min(options.maxPaidDatasetItems, envMaxItems);
    } else {
      this.maxPaidDatasetItems = options.maxPaidDatasetItems ?? envMaxItems;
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
  estimateMaxAffordableItems(eventName, countsAsDatasetItem = true) {
    if (!Object.hasOwn(this.events, eventName) || this.exhaustedEvents.has(eventName)) {
      return 0;
    }
    let cap = Infinity;
    if (countsAsDatasetItem && this.maxPaidDatasetItems !== void 0) {
      cap = Math.min(cap, Math.max(0, Math.floor(this.maxPaidDatasetItems - this.totalDatasetItemsCharged)));
    }
    const spec = this.events[eventName];
    if (this.maxTotalChargeUsd !== void 0) {
      const remaining = this.maxTotalChargeUsd - this.getGrossRevenueUsd();
      if (remaining < 0) return 0;
      if (spec.priceUsd > 0) {
        cap = Math.min(cap, Math.max(0, Math.floor((remaining + Number.EPSILON) / spec.priceUsd)));
      } else if (this.maxTotalChargeUsd === 0) {
        return 0;
      }
    }
    if (!this.simulationMode && !this.chargeAdapter) {
      const manager = Actor.getChargingManager();
      if (!manager.isMultiTenant) {
        cap = Math.min(cap, Math.max(0, manager.calculateMaxEventChargeCountWithinLimit(eventName)));
      }
    }
    return cap;
  }
  getGrossRevenueUsd() {
    let total = 0;
    for (const [eventName, count] of Object.entries(this.chargedCounts)) {
      const spec = this.events[eventName];
      if (spec) {
        total += count * spec.priceUsd;
      }
    }
    return Math.round(total * 1e6) / 1e6;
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
    const remaining = (this.maxTotalChargeUsd ?? Infinity) - this.getGrossRevenueUsd();
    this.budgetExhausted = this.maxPaidDatasetItems !== void 0 && this.totalDatasetItemsCharged >= Math.floor(this.maxPaidDatasetItems) || Object.entries(this.events).every(([name, spec]) => this.exhaustedEvents.has(name) || spec.priceUsd > remaining + Number.EPSILON);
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
      const remaining = this.maxTotalChargeUsd - this.getGrossRevenueUsd();
      allowed = Math.min(allowed, Math.floor((remaining + Number.EPSILON) / spec.priceUsd));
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
    if (!this.simulationMode && persist && !this.chargeAdapter && !this.pushDataAdapter) {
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
      for (const [name, remaining] of Object.entries(receipt?.chargeableWithinLimit ?? {})) {
        if (remaining <= 0) this.exhaustedEvents.add(name);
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
function publicAddress(address) {
  if (isIP(address) === 4) return !reserved.check(address, "ipv4");
  return isIP(address) === 6 && globalV6.check(address, "ipv6") && !reserved.check(address, "ipv6");
}
async function resolvePublicDns(host, proxyUrl, resolver, cache) {
  const key = resolver.href + "|" + host;
  const cached = cache?.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.addresses;
  for (const type of [1, 28]) {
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
    if (data.Status !== 0) break;
    const addresses = (data.Answer ?? []).filter((record) => record.type === type).map((record) => ({ address: record.data, family: isIP(record.data) }));
    if (addresses.length) {
      const ttl = Math.min(60, ...(data.Answer ?? []).map((record) => record.TTL ?? 0));
      if (cache && ttl > 0 && addresses.every(({ address }) => publicAddress(address))) {
        if (cache.size >= 128) cache.delete(cache.keys().next().value);
        cache.set(key, { addresses, expiresAt: Date.now() + ttl * 1e3 });
      }
      return addresses;
    }
  }
  return [];
}
async function pinPublicTarget(origin, localProxyUrl, cache) {
  if (!["https:", "http:"].includes(origin.protocol) || origin.username || origin.password) {
    throw new Error("[TargetGuard] Expected a public HTTP(S) URL without credentials");
  }
  const host = origin.hostname.replace(/^\[|\]$/g, "");
  const family = isIP(host);
  const resolverUrl = process.env.ACTOR_PUBLIC_DNS_RESOLVER_URL;
  const name = host.toLowerCase().replace(/\.$/, "");
  if (!family && (!name.includes(".") || /(?:^|\.)(localhost|local|localdomain|internal|lan|home|corp|arpa|invalid|test|example|onion)$/.test(name))) {
    throw new Error("[TargetGuard] A public DNS name is required");
  }
  let addresses;
  if (family) {
    addresses = [{ address: host, family }];
  } else if (resolverUrl && localProxyUrl) {
    const resolver = new URL(resolverUrl);
    if (resolver.protocol !== "https:") throw new Error("[TargetGuard] Public DNS resolver must use HTTPS");
    addresses = await resolvePublicDns(name, localProxyUrl, resolver, cache);
  } else {
    addresses = await lookup(host, { all: true });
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
var BLOCK_ESCALATION_CODES = /* @__PURE__ */ new Set([403, 429]);
var AsyncSemaphore = class {
  constructor(maxConcurrency) {
    this.maxConcurrency = maxConcurrency;
  }
  maxConcurrency;
  active = 0;
  queue = [];
  async acquire() {
    if (this.active < this.maxConcurrency) {
      this.active += 1;
      return;
    }
    await new Promise((resolve) => {
      this.queue.push(() => {
        this.active += 1;
        resolve();
      });
    });
  }
  release() {
    this.active = Math.max(0, this.active - 1);
    const next = this.queue.shift();
    if (next) next();
  }
};
function getEnvProxyUrl() {
  const raw = process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy || process.env.ALL_PROXY;
  return raw && raw.trim().length > 0 ? raw.trim() : void 0;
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
    custom: 0
  };
  cachedApifyProxy;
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
    this.customDatacenterResolver = options.datacenterProxyUrlResolver;
    this.semaphore = new AsyncSemaphore(this.maxConcurrency);
    if (options.defaultProxyTier) {
      this.defaultProxyTier = options.defaultProxyTier;
    } else if (options.proxyConfiguration?.proxyUrls?.length || options.proxyConfiguration?.apifyProxyGroups?.some((g) => /residential/i.test(g))) {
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
  getEstimatedProxyCostPerGbUsd() {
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
  async resolveProxyUrl(tier) {
    if (tier === "direct") {
      return getEnvProxyUrl();
    }
    if (tier === "custom" && this.proxyConfigInput?.proxyUrls?.length) {
      const idx = this.totalRequests % this.proxyConfigInput.proxyUrls.length;
      return this.proxyConfigInput.proxyUrls[idx];
    }
    if (this.customDatacenterResolver) {
      const resolved = await this.customDatacenterResolver();
      if (resolved) return resolved;
    }
    if (Actor2.isAtHome() || Boolean(process.env.APIFY_PROXY_PASSWORD)) {
      if (this.cachedApifyProxy === void 0) {
        try {
          const customGroups = tier === "custom" && this.proxyConfigInput?.apifyProxyGroups?.length ? this.proxyConfigInput.apifyProxyGroups : void 0;
          const cfg = customGroups ? await Actor2.createProxyConfiguration({ groups: customGroups }) : await Actor2.createProxyConfiguration();
          this.cachedApifyProxy = cfg ?? null;
        } catch (err) {
          crawleeLog2.warning(
            `[HttpEngine] Could not initialize Apify Proxy (${err instanceof Error ? err.message : String(err)}); continuing without Apify Proxy.`
          );
          this.cachedApifyProxy = null;
        }
      }
      if (this.cachedApifyProxy) {
        return await this.cachedApifyProxy.newUrl(`sess_${this.totalRequests % 32}`);
      }
    }
    return getEnvProxyUrl();
  }
  async request(options) {
    this.signal?.throwIfAborted();
    await this.semaphore.acquire();
    try {
      return await this.executeWithRetry(options);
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
  async executeWithRetry(options) {
    const initialUrl = new URL(options.url);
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
      const proxyUrl = await this.resolveProxyUrl(currentTier);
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
        const localProxyUrl = getEnvProxyUrl();
        const useExternalProxy = currentTier !== "direct" && Boolean(proxyUrl);
        const pinned = options.publicTarget ? await pinPublicTarget(origin, localProxyUrl, this.publicDnsCache) : origin;
        const target = options.publicTarget && useExternalProxy ? origin : pinned;
        if (options.publicTarget) {
          for (const k of Object.keys(headers)) {
            if (k.toLowerCase() === "host") delete headers[k];
          }
          headers.host = origin.host;
        }
        const tlsName = (url) => isIP2(url.hostname.replace(/^\[|\]$/g, "")) ? void 0 : url.hostname;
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
              const next = new URL(response.headers.location, origin);
              if (next.origin !== origin.origin) {
                delete redirect.headers.authorization;
                delete redirect.headers.cookie;
              }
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
          if (this.rejectMediaStreams && /^(video|audio)\//.test(type)) {
            stream.destroy(new Error(`[CostGuard] Blocked media content type ${type}`));
          } else if (Number(res2.headers["content-length"]) > this.maxResponseBytes) {
            stream.destroy(new Error(`[CostGuard] Response exceeds ${this.maxResponseBytes} bytes`));
          }
        });
        const residential = this.proxyConfigInput?.apifyProxyGroups?.some((group) => /residential/i.test(group));
        const proxyRate = !proxyUrl || currentTier === "direct" ? 0 : currentTier === "custom" ? residential ? 8 : 0.5 : 0.1;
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
          const retryAfterHeader = res.headers["retry-after"];
          const retryAfterSec = retryAfterHeader ? Number(retryAfterHeader) : NaN;
          const backoffMs = canEscalate ? 300 : Number.isFinite(retryAfterSec) ? Math.min(15e3, retryAfterSec * 1e3) : this.computeBackoffMs(attempt);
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
    this.active--;
  }
};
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
          const headerBudgetRaw = reqHeaders["x-apify-max-total-charge-usd"];
          const parsedHeaderBudget = typeof headerBudgetRaw === "string" && headerBudgetRaw.trim() !== "" ? Number(headerBudgetRaw) : NaN;
          const headerBudget = Number.isFinite(parsedHeaderBudget) && parsedHeaderBudget >= 0 ? parsedHeaderBudget : void 0;
          const requestIdRaw = reqHeaders["x-actor-request-id"];
          const requestId = typeof requestIdRaw === "string" && requestIdRaw.trim().length > 0 ? requestIdRaw.trim() : void 0;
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
            requestHeaders: reqHeaders
          });
          const billableItems = [];
          let partial = false;
          if (result.chargeEventName || result.getChargeEventName) {
            for (const item of result.items) {
              if (signal.aborted || billing.isBudgetExhausted()) break;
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
  ].filter((value) => Boolean(value)).map((value) => new URL(value).origin);
  const configuredOrigins = options.allowedOrigins ?? (process.env.ACTOR_STANDBY_ALLOWED_ORIGINS ?? "").split(",").map((value) => value.trim()).filter(Boolean);
  const trustedOrigins = /* @__PURE__ */ new Set([...serverOrigins, ...configuredOrigins.map((value) => {
    const url = new URL(value);
    if (!["https:", "http:"].includes(url.protocol) || url.origin !== value) {
      throw new Error("Standby allowed origins must be HTTP(S) origins without paths");
    }
    return url.origin;
  })]);
  const serverAuthorities = new Set(serverOrigins.map((origin) => new URL(origin).host));
  const localNames = ["localhost", "127.0.0.1", "[::1]", host.includes(":") ? `[${host}]` : host];
  const server = http.createServer({
    headersTimeout: 15e3,
    requestTimeout: 3e4,
    connectionsCheckingInterval: 5e3
  }, async (req, res) => {
    try {
      const urlObj = new URL(req.url ?? "/", "http://localhost");
      const pathname = urlObj.pathname;
      const authority = req.headers.host?.toLowerCase();
      const localHosts = localNames.map((name) => req.socket.localPort === 80 ? name : `${name}:${req.socket.localPort}`);
      if (!cloud && (!authority || !localHosts.includes(authority) && !serverAuthorities.has(authority))) {
        sendJson(res, 403, { error: "Unrecognized Standby host" });
        return;
      }
      const origin = req.headers.origin;
      const sameOrigin = origin === `http://${authority}` || cloud && origin === `https://${authority}`;
      if (origin !== void 0 && !sameOrigin && !trustedOrigins.has(origin)) {
        sendJson(res, 403, { error: "Unrecognized Standby origin" });
        return;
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
      if ((pathname === "/" || pathname === "/health") && req.method === "GET") {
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
      if (pathname === "/mcp") {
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
          const controller = new AbortController();
          res.once("close", () => {
            requestCapacity.release();
            if (!res.writableFinished) controller.abort();
          });
          const parsedBody = await readJsonBody(req);
          const mcpServer = buildMcpServerInstance(definition, req.headers, toolCapacity, controller.signal, {
            chargeAdapter: options.chargeAdapter,
            simulationMode: options.simulationMode
          });
          const transport = new StreamableHTTPServerTransport({
            sessionIdGenerator: void 0,
            enableJsonResponse: true
          });
          res.on("close", () => {
            void transport.close().catch(() => void 0);
            void mcpServer.close().catch(() => void 0);
          });
          await mcpServer.connect(transport);
          await transport.handleRequest(req, res, parsedBody);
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
    server.once("error", reject);
    server.listen(desiredPort, host, () => resolve());
  });
  const addr = server.address();
  const boundPort = typeof addr === "object" && addr ? addr.port : desiredPort;
  crawleeLog3.info(
    `[DualModeRunner] Standby MCP server for "${definition.name}" listening on http://${host}:${boundPort}/mcp`
  );
  return {
    server,
    port: boundPort,
    close: () => new Promise((resolve, reject) => {
      server.close((err) => err ? reject(err) : resolve());
    })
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
  Actor3.on("aborting", () => {
    aborting = true;
    abortController.abort();
    log.warning(`[DualModeRunner] Received aborting signal \u2014 stopping in-flight requests cleanly.`);
  });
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
    await Actor3.setValue("RUN_SUMMARY", {
      ...telemetry,
      httpStats: httpEngine.getStats(),
      ...customSummary ?? {}
    });
    await Actor3.exit();
  } catch (err) {
    if (aborting && billing && httpEngine) {
      log.warning(`[DualModeRunner] Run aborted cleanly during execution.`);
      const telemetry = billing.printMarginReport();
      await Actor3.setValue("RUN_SUMMARY", {
        ...telemetry,
        aborted: true,
        httpStats: httpEngine.getStats()
      }).catch(() => void 0);
      await Actor3.exit();
      return;
    }
    const message = err instanceof Error ? err.message : String(err);
    log.error(`[DualModeRunner] Batch run failed: ${message}`);
    await Actor3.fail(message);
  }
}

// ../../packages/actor-core/src/types.ts
function defineMcpTool(tool) {
  return tool;
}

// src/actor-definition.ts
import { z } from "zod";

// src/ats-jobs-client.ts
var SLUG_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
function isSafeAtsSlug(slug) {
  return SLUG_RE.test(slug) && !slug.includes("..");
}
function parseAtsBoardTarget(raw) {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const prefixMatch = trimmed.match(/^(greenhouse|lever|ashby):([a-zA-Z0-9._-]+)$/i);
  if (prefixMatch?.[1] && prefixMatch[2] && isSafeAtsSlug(prefixMatch[2])) {
    return {
      provider: prefixMatch[1].toLowerCase(),
      slug: prefixMatch[2].toLowerCase()
    };
  }
  try {
    if (/^https?:\/\//i.test(trimmed)) {
      const u = new URL(trimmed);
      const segs = u.pathname.split("/").filter(Boolean);
      const host = u.hostname.toLowerCase();
      if (/(^|\.)greenhouse\.io$/.test(host)) {
        const forParam = u.searchParams.get("for")?.trim();
        const candidate = segs[0]?.toLowerCase() === "embed" && forParam ? forParam : segs[0]?.toLowerCase() === "v1" && segs[1]?.toLowerCase() === "boards" ? segs[2] : segs[0];
        if (candidate && isSafeAtsSlug(candidate)) {
          return { provider: "greenhouse", slug: candidate.toLowerCase() };
        }
      }
      if (/(^|\.)lever\.co$/.test(host)) {
        const candidate = segs[0]?.toLowerCase() === "v0" && segs[1]?.toLowerCase() === "postings" ? segs[2] : segs[0];
        if (candidate && isSafeAtsSlug(candidate)) {
          return { provider: "lever", slug: candidate.toLowerCase() };
        }
      }
      if (/(^|\.)ashbyhq\.com$/.test(host)) {
        const candidate = segs[0]?.toLowerCase() === "posting-api" && segs[1]?.toLowerCase() === "job-board" ? segs[2] : segs[0];
        if (candidate && isSafeAtsSlug(candidate)) {
          return { provider: "ashby", slug: candidate.toLowerCase() };
        }
      }
    }
  } catch {
  }
  if (trimmed.length >= 2 && isSafeAtsSlug(trimmed)) {
    return { provider: "auto", slug: trimmed.toLowerCase() };
  }
  return null;
}
function normalizeGreenhouseJobs(payload, companySlug, departmentsByJobId) {
  const list = payload?.jobs;
  if (!Array.isArray(list)) return [];
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const out = [];
  for (const j of list) {
    const jobId = j?.id != null ? String(j.id) : "";
    const title = typeof j?.title === "string" ? j.title.trim() : "";
    const applyUrl = typeof j?.absolute_url === "string" ? j.absolute_url : "";
    if (!jobId || !title || !applyUrl) continue;
    const location = (typeof j?.location?.name === "string" ? j.location.name.trim() : "") || "Unspecified";
    const inlineDepts = Array.isArray(j?.departments) ? j.departments.map((d) => String(d?.name ?? "").trim()).filter(Boolean) : [];
    const departments = inlineDepts.length > 0 ? inlineDepts : departmentsByJobId?.get(jobId) ?? [];
    const department = departments[0] ?? "General";
    const isRemote = /\bremote\b/i.test(location) || /\bremote\b/i.test(title);
    out.push({
      atsProvider: "greenhouse",
      companySlug,
      jobId,
      title,
      department,
      team: departments[1] ?? null,
      location,
      isRemote,
      employmentType: "Unspecified",
      compensationSummary: null,
      applyUrl,
      updatedAt: typeof j?.updated_at === "string" ? j.updated_at : null,
      scrapedAt: nowIso
    });
  }
  return out;
}
function normalizeLeverJobs(payload, companySlug) {
  if (!Array.isArray(payload)) return [];
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const out = [];
  for (const j of payload) {
    const jobId = typeof j?.id === "string" ? j.id : "";
    const title = typeof j?.text === "string" ? j.text.trim() : "";
    const applyUrl = typeof j?.hostedUrl === "string" ? j.hostedUrl : typeof j?.applyUrl === "string" ? j.applyUrl : "";
    if (!jobId || !title || !applyUrl) continue;
    const location = String(j?.categories?.location ?? "").trim() || "Unspecified";
    const department = String(j?.categories?.department ?? j?.categories?.team ?? "").trim() || "General";
    const teamRaw = typeof j?.categories?.team === "string" ? j.categories.team.trim() : "";
    const team = teamRaw || null;
    const workplaceType = String(j?.workplaceType ?? "");
    const isRemote = /remote/i.test(workplaceType) || /\bremote\b/i.test(location) || /\bremote\b/i.test(title);
    const employmentType = String(j?.categories?.commitment ?? "").trim() || "Unspecified";
    let compensationSummary = null;
    if (j?.salaryRange?.min || j?.salaryRange?.max) {
      const cur = j.salaryRange.currency ?? "";
      compensationSummary = `${cur} ${j.salaryRange.min ?? ""} - ${j.salaryRange.max ?? ""}`.trim();
    } else if (typeof j?.additionalPlain === "string") {
      const m = j.additionalPlain.match(/\$[\d,]+\s*[-–]\s*\$[\d,]+/);
      if (m) compensationSummary = m[0];
    }
    const createdAtMs = Number(j?.createdAt);
    const updatedAt = Number.isFinite(new Date(createdAtMs).getTime()) && createdAtMs > 0 ? new Date(createdAtMs).toISOString() : null;
    out.push({
      atsProvider: "lever",
      companySlug,
      jobId,
      title,
      department,
      team,
      location,
      isRemote,
      employmentType,
      compensationSummary,
      applyUrl,
      updatedAt,
      scrapedAt: nowIso
    });
  }
  return out;
}
function normalizeAshbyJobs(payload, companySlug) {
  const list = payload?.jobs;
  if (!Array.isArray(list)) return [];
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const out = [];
  for (const j of list) {
    if (j?.isListed === false) continue;
    const title = typeof j?.title === "string" ? j.title.trim() : "";
    const applyUrl = typeof j?.jobUrl === "string" ? j.jobUrl : typeof j?.applyUrl === "string" ? j.applyUrl : "";
    const idFromUrl = applyUrl.match(/\/([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})(?:[/?#]|$)/i)?.[1];
    const jobId = typeof j?.id === "string" && j.id ? j.id : idFromUrl;
    if (!jobId || !title || !applyUrl) continue;
    const location = (typeof j?.location === "string" ? j.location.trim() : "") || "Unspecified";
    const department = (typeof j?.department === "string" ? j.department.trim() : "") || "General";
    const teamRaw = typeof j?.team === "string" ? j.team.trim() : "";
    const team = teamRaw || null;
    const isRemote = Boolean(j?.isRemote) || /remote/i.test(String(j?.workplaceType ?? "")) || /\bremote\b/i.test(location);
    const employmentType = (typeof j?.employmentType === "string" ? j.employmentType.trim() : "") || "Unspecified";
    const compText = typeof j?.compensation?.compensationTierSummary === "string" ? j.compensation.compensationTierSummary : null;
    out.push({
      atsProvider: "ashby",
      companySlug,
      jobId,
      title,
      department,
      team,
      location,
      isRemote,
      employmentType,
      compensationSummary: compText,
      applyUrl,
      updatedAt: typeof j?.publishedAt === "string" ? j.publishedAt : null,
      scrapedAt: nowIso
    });
  }
  return out;
}
async function fetchSingleProviderBoard(http2, provider, slug) {
  if (provider === "greenhouse") {
    const [res2, deptRes] = await Promise.all([
      http2.getJson(`https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(slug)}/jobs`, {
        http2: false,
        useBrowserHeaders: false,
        maxRetries: 1
      }),
      http2.getJson(
        `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(slug)}/departments`,
        {
          http2: false,
          useBrowserHeaders: false,
          maxRetries: 0
        }
      ).catch(() => null)
    ]);
    if (res2.statusCode !== 200) return [];
    const departmentsByJobId = /* @__PURE__ */ new Map();
    if (deptRes?.statusCode === 200 && Array.isArray(deptRes.data?.departments)) {
      for (const dept of deptRes.data.departments) {
        const deptName = typeof dept?.name === "string" ? dept.name.trim() : "";
        if (!deptName || /^no department$/i.test(deptName)) continue;
        for (const dj of dept.jobs ?? []) {
          if (dj?.id == null) continue;
          const id = String(dj.id);
          const list = departmentsByJobId.get(id) ?? [];
          if (!list.includes(deptName)) list.push(deptName);
          departmentsByJobId.set(id, list);
        }
      }
    }
    return normalizeGreenhouseJobs(res2.data, slug, departmentsByJobId);
  }
  if (provider === "lever") {
    const res2 = await http2.getJson(`https://api.lever.co/v0/postings/${encodeURIComponent(slug)}?mode=json`, {
      http2: false,
      useBrowserHeaders: false,
      maxRetries: 1
    });
    return res2.statusCode === 200 ? normalizeLeverJobs(res2.data, slug) : [];
  }
  const res = await http2.getJson(`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(slug)}`, {
    http2: false,
    useBrowserHeaders: false,
    maxRetries: 1
  });
  return res.statusCode === 200 ? normalizeAshbyJobs(res.data, slug) : [];
}
async function scrapeAtsCompanyJobs(http2, params) {
  const parsed = parseAtsBoardTarget(params.boardTarget);
  if (!parsed) return [];
  let jobs = [];
  if (parsed.provider !== "auto") {
    jobs = await fetchSingleProviderBoard(http2, parsed.provider, parsed.slug);
  } else {
    for (const provider of ["greenhouse", "ashby", "lever"]) {
      jobs = await fetchSingleProviderBoard(http2, provider, parsed.slug);
      if (jobs.length > 0) break;
    }
  }
  const kw = params.keywordFilter?.trim().toLowerCase();
  const loc = params.locationFilter?.trim().toLowerCase();
  const seenIds = /* @__PURE__ */ new Set();
  const filtered = jobs.filter((j) => {
    const key = `${j.atsProvider}/${j.companySlug}/${j.jobId}`;
    if (seenIds.has(key)) return false;
    seenIds.add(key);
    if (params.remoteOnly && !j.isRemote) return false;
    if (kw) {
      const hay = `${j.title} ${j.department} ${j.team ?? ""}`.toLowerCase();
      if (!hay.includes(kw)) return false;
    }
    if (loc && !j.location.toLowerCase().includes(loc)) return false;
    return true;
  });
  return filtered.slice(0, params.maxJobs);
}

// src/actor-definition.ts
var AtsTechJobsInputSchema = z.object({
  boards: z.array(z.string().min(1)).min(1).default(["greenhouse:anthropic", "lever:spotify"]).describe("ATS company boards (greenhouse:anthropic, lever:spotify, ashby:openai, or career URLs)"),
  keywordFilter: z.string().optional(),
  locationFilter: z.string().optional(),
  remoteOnly: z.boolean().default(false),
  maxJobsPerBoard: z.number().int().min(1).max(500).default(15),
  maxTotalChargeUsd: z.number().positive().optional(),
  proxyConfiguration: z.object({
    useApifyProxy: z.boolean().optional(),
    apifyProxyGroups: z.array(z.string()).optional(),
    proxyUrls: z.array(z.string()).optional()
  }).optional()
});
var atsTechJobsActorDefinition = {
  name: "ats-tech-jobs-scraper",
  version: "1.0.0",
  description: "Scrape live tech job openings, departments, locations, remote status, salary ranges, and apply URLs from Greenhouse, Lever, and Ashby career boards via official public JSON APIs + Standby MCP.",
  inputSchema: AtsTechJobsInputSchema,
  events: {
    "job-scraped": {
      priceUsd: 18e-4,
      // $1.80 / 1,000 jobs
      title: "Tech Job Posting Scraped",
      description: "Charged once per verified active ATS job posting returned.",
      requiredFields: ["atsProvider", "companySlug", "jobId", "title", "applyUrl"],
      validator: (item) => Boolean(item.jobId && item.title && item.applyUrl.startsWith("http")) ? { valid: true } : { valid: false, reason: "Incomplete ATS job record" }
    }
  },
  httpOptions: {
    maxConcurrency: 6,
    maxRetries: 1,
    timeoutMs: 18e3,
    maxResponseBytes: 25 * 1024 * 1024
    // Large tech boards like OpenAI/Stripe can exceed 5MB JSON
  },
  extractProxyConfig: (input) => input.proxyConfiguration,
  extractMaxChargeUsd: (input) => input.maxTotalChargeUsd,
  runBatch: async ({ input, http: http2, billing, log, isAborting }) => {
    let totalEmitted = 0;
    let boardsProcessed = 0;
    let boardsFailed = 0;
    const seen = /* @__PURE__ */ new Set();
    for (const board of input.boards) {
      if (isAborting()) break;
      let jobs;
      try {
        jobs = await scrapeAtsCompanyJobs(http2, {
          boardTarget: board,
          keywordFilter: input.keywordFilter,
          locationFilter: input.locationFilter,
          remoteOnly: input.remoteOnly,
          maxJobs: input.maxJobsPerBoard
        });
      } catch (err) {
        boardsFailed += 1;
        log.warning(
          `[AtsTechJobs] Failed board "${board}": ${err instanceof Error ? err.message : String(err)}`
        );
        continue;
      }
      boardsProcessed += 1;
      let pushedCount = 0;
      for (const job of jobs) {
        if (isAborting()) break;
        const key = `${job.atsProvider}/${job.companySlug}/${job.jobId}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const { pushed } = await billing.chargeAndPush(job, { eventName: "job-scraped" });
        if (pushed) {
          pushedCount += 1;
          totalEmitted += 1;
        }
      }
      log.info(`[AtsTechJobs] Board "${board}" -> pushed ${pushedCount} jobs.`);
    }
    if (boardsFailed > 0 && boardsProcessed === 0 && !isAborting()) {
      throw new Error(`All ${boardsFailed} requested ATS boards failed to load.`);
    }
    return { boardsProcessed, boardsFailed, totalJobsEmitted: totalEmitted };
  },
  mcpTools: [
    defineMcpTool({
      requiresBudget: true,
      name: "search_ats_tech_jobs",
      description: 'Fetch live open jobs from any company hosted on Greenhouse, Lever, or Ashby (e.g. "greenhouse:anthropic", "ashby:openai", "lever:spotify") with optional keyword/location/remote filters.',
      inputShape: {
        boardTarget: z.string().min(1).describe('Company board slug or URL (e.g. "greenhouse:anthropic", "ashby:openai", "lever:spotify")'),
        keywordFilter: z.string().optional(),
        locationFilter: z.string().optional(),
        remoteOnly: z.boolean().default(false),
        maxJobs: z.number().int().min(1).max(100).default(15)
      },
      handler: async ({ args, http: http2 }) => {
        const jobs = await scrapeAtsCompanyJobs(http2, {
          boardTarget: args.boardTarget,
          keywordFilter: args.keywordFilter,
          locationFilter: args.locationFilter,
          remoteOnly: args.remoteOnly,
          maxJobs: args.maxJobs
        });
        return {
          items: jobs,
          chargeEventName: "job-scraped",
          summaryText: `Found ${jobs.length} active tech jobs for "${args.boardTarget}".`
        };
      }
    })
  ]
};

// src/main.ts
await runDualModeActor(atsTechJobsActorDefinition);
//# sourceMappingURL=main.js.map