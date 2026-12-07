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

// src/youtube-client.ts
var YOUTUBE_PLAYER_ENDPOINT = "https://www.youtube.com/youtubei/v1/player?prettyPrint=false";
var PLAYER_FIELD_MASK = "playabilityStatus(status,reason),videoDetails(videoId,title,author,channelId,lengthSeconds,viewCount,isPrivate,isLiveContent),captions.playerCaptionsTracklistRenderer.captionTracks";
var INNERTUBE_CLIENTS = [
  {
    name: "ANDROID_VR",
    userAgent: "com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 14; en_US; Quest 3; Build/UP1A.231005.007.A1) gzip",
    clientContext: {
      clientName: "ANDROID_VR",
      clientVersion: "1.60.19",
      osName: "Android",
      osVersion: "14",
      androidSdkVersion: 34
    }
  },
  {
    name: "ANDROID",
    userAgent: "com.google.android.youtube/20.10.38 (Linux; U; Android 14) gzip",
    clientContext: {
      clientName: "ANDROID",
      clientVersion: "20.10.38",
      androidSdkVersion: 34
    }
  },
  {
    name: "IOS",
    userAgent: "com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)",
    clientContext: {
      clientName: "IOS",
      clientVersion: "20.10.4",
      deviceMake: "Apple",
      deviceModel: "iPhone16,2",
      osName: "iPhone",
      osVersion: "18.3.2.22D82"
    }
  }
];
function extractYoutubeVideoId(rawInput) {
  const trimmed = rawInput.trim();
  if (!trimmed) return { videoId: null, isShorts: false };
  if (/^[A-Za-z0-9_-]{11}$/.test(trimmed)) {
    return { videoId: trimmed, isShorts: false };
  }
  try {
    const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const u = new URL(withProto);
    const host = u.hostname.replace(/^www\./i, "").replace(/^m\./i, "").toLowerCase();
    if (host === "youtu.be") {
      const id = u.pathname.split("/").filter(Boolean)[0] ?? "";
      return /^[A-Za-z0-9_-]{11}$/.test(id) ? { videoId: id, isShorts: false } : { videoId: null, isShorts: false };
    }
    if (host === "youtube.com" || host === "youtube-nocookie.com" || host === "music.youtube.com") {
      const vParam = u.searchParams.get("v");
      if (vParam && /^[A-Za-z0-9_-]{11}$/.test(vParam)) {
        return { videoId: vParam, isShorts: false };
      }
      const pathParts = u.pathname.split("/").filter(Boolean);
      const prefix = pathParts[0]?.toLowerCase();
      const candidate = pathParts[1] ?? "";
      if ((prefix === "shorts" || prefix === "embed" || prefix === "live" || prefix === "v") && /^[A-Za-z0-9_-]{11}$/.test(candidate)) {
        return { videoId: candidate, isShorts: prefix === "shorts" };
      }
    }
  } catch {
  }
  return { videoId: null, isShorts: false };
}
function decodeXmlEntities(str) {
  return str.replace(/&amp;(#(?:x[0-9a-f]+|\d+);|quot;|apos;)/gi, "&$1").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&#(?:x([0-9a-f]+)|(\d+));/gi, (_, hex, decimal) => {
    const code = hex ? parseInt(hex, 16) : Number(decimal);
    return code > 0 && code <= 1114111 && (code < 55296 || code > 57343) ? String.fromCodePoint(code) : "\uFFFD";
  }).replace(/&amp;/g, "&");
}
function formatTimestampMs(ms) {
  const totalSeconds = Math.max(0, Math.floor(ms / 1e3));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor(totalSeconds % 3600 / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  }
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}
function getTrackDisplayName(track) {
  return (track.name?.simpleText || track.name?.runs?.map((r) => r.text ?? "").join("") || track.languageCode).trim();
}
function selectBestCaptionTrack(tracks, preferredLanguage = "en", fallbackToAnyLanguage = true) {
  if (!Array.isArray(tracks) || tracks.length === 0) return null;
  const target = preferredLanguage.trim().toLowerCase();
  const baseLang = target.split("-")[0];
  if (target && target !== "auto") {
    const exactManual = tracks.find(
      (t) => t.languageCode.toLowerCase() === target && t.kind !== "asr"
    );
    if (exactManual) return exactManual;
    const exactAsr = tracks.find((t) => t.languageCode.toLowerCase() === target);
    if (exactAsr) return exactAsr;
    const prefixManual = tracks.find(
      (t) => t.languageCode.toLowerCase().split("-")[0] === baseLang && t.kind !== "asr"
    );
    if (prefixManual) return prefixManual;
    const prefixAsr = tracks.find(
      (t) => t.languageCode.toLowerCase().split("-")[0] === baseLang
    );
    if (prefixAsr) return prefixAsr;
    if (!fallbackToAnyLanguage) {
      return null;
    }
  }
  return tracks.find((t) => t.kind !== "asr") ?? tracks[0] ?? null;
}
function parseTimedTextPayload(rawPayload) {
  const trimmed = rawPayload.trim();
  if (!trimmed) return [];
  const segments = [];
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed);
      for (const ev of parsed.events ?? []) {
        if (!Array.isArray(ev.segs)) continue;
        const rawText = ev.segs.map((s) => s.utf8 ?? "").join("");
        const cleanText = rawText.replace(/\s+/g, " ").trim();
        if (!cleanText) continue;
        const startMs = Math.max(0, Math.round(ev.tStartMs ?? 0));
        const durationMs = Math.max(0, Math.round(ev.dDurationMs ?? 0));
        segments.push({
          startMs,
          durationMs,
          endMs: startMs + durationMs,
          timestamp: formatTimestampMs(startMs),
          text: cleanText
        });
      }
      return segments;
    } catch {
      return [];
    }
  }
  const pTagRegex = /<p\b([^>]*)>([\s\S]*?)<\/p>/gi;
  let match;
  while ((match = pTagRegex.exec(trimmed)) !== null) {
    const attrs = match[1] ?? "";
    const innerHtml = match[2] ?? "";
    const tMatch = attrs.match(/\bt="(\d+)"/);
    const dMatch = attrs.match(/\bd="(\d+)"/);
    const stripped = decodeXmlEntities(innerHtml.replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();
    if (!stripped) continue;
    const startMs = tMatch?.[1] ? parseInt(tMatch[1], 10) : 0;
    const durationMs = dMatch?.[1] ? parseInt(dMatch[1], 10) : 0;
    segments.push({
      startMs,
      durationMs,
      endMs: startMs + durationMs,
      timestamp: formatTimestampMs(startMs),
      text: stripped
    });
  }
  if (segments.length > 0) {
    return segments;
  }
  const textTagRegex = /<text\b([^>]*)>([\s\S]*?)<\/text>/gi;
  while ((match = textTagRegex.exec(trimmed)) !== null) {
    const attrs = match[1] ?? "";
    const inner = match[2] ?? "";
    const startSec = parseFloat(attrs.match(/\bstart="([\d.]+)"/)?.[1] ?? "0");
    const durSec = parseFloat(attrs.match(/\bdur="([\d.]+)"/)?.[1] ?? "0");
    const stripped = decodeXmlEntities(inner.replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();
    if (!stripped) continue;
    const startMs = Math.max(0, Math.round(startSec * 1e3));
    const durationMs = Math.max(0, Math.round(durSec * 1e3));
    segments.push({
      startMs,
      durationMs,
      endMs: startMs + durationMs,
      timestamp: formatTimestampMs(startMs),
      text: stripped
    });
  }
  return segments;
}
function buildMergedFullText(segments) {
  const fullText = segments.map((s) => s.text).join(" ").replace(/\s+/g, " ").trim();
  if (!fullText) {
    return { fullText: "", wordCount: 0, charCount: 0 };
  }
  const cjkChars = (fullText.match(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g) ?? []).length;
  const nonCjkText = fullText.replace(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g, " ").trim();
  const latinWords = nonCjkText ? nonCjkText.split(/\s+/).filter(Boolean).length : 0;
  return {
    fullText,
    wordCount: cjkChars + latinWords,
    charCount: fullText.length
  };
}
async function extractYoutubeTranscriptForInput(rawInput, options) {
  const { videoId, isShorts } = extractYoutubeVideoId(rawInput);
  if (!videoId) {
    return {
      ok: false,
      inputUrlOrId: rawInput,
      videoId: null,
      code: "INVALID_VIDEO_ID",
      reason: `Could not parse a valid 11-character YouTube video ID from "${rawInput}"`,
      bytesFetchedForVideo: 0
    };
  }
  let bytesForVideo = 0;
  let playerData;
  let winningUserAgent = INNERTUBE_CLIENTS[0].userAgent;
  let winningProxyTier;
  let lastPlayabilityReason = "Video unavailable";
  let sawBotCheck = false;
  for (const client of INNERTUBE_CLIENTS) {
    try {
      const res = await options.http.postJson(
        YOUTUBE_PLAYER_ENDPOINT,
        {
          context: {
            client: {
              ...client.clientContext,
              hl: "en",
              gl: "US"
            }
          },
          videoId,
          contentCheckOk: true,
          racyCheckOk: true
        },
        {
          useBrowserHeaders: false,
          headers: {
            "user-agent": client.userAgent,
            "x-goog-fieldmask": PLAYER_FIELD_MASK
          },
          ...sawBotCheck ? { proxyTier: "datacenter" } : {}
        }
      );
      bytesForVideo += res.bytes;
      if (res.statusCode !== 200 || !res.data) {
        continue;
      }
      const status = res.data?.playabilityStatus?.status;
      if (res.data?.playabilityStatus?.reason) {
        lastPlayabilityReason = String(res.data.playabilityStatus.reason);
        if (/not a bot/i.test(lastPlayabilityReason)) {
          sawBotCheck = true;
        }
      }
      const tracks = res.data?.captions?.playerCaptionsTracklistRenderer?.captionTracks ?? [];
      if (status === "OK" && Array.isArray(tracks) && tracks.length > 0) {
        playerData = res.data;
        winningUserAgent = client.userAgent;
        winningProxyTier = res.proxyTierUsed;
        break;
      }
      if (status === "OK" && !playerData) {
        playerData = res.data;
        winningUserAgent = client.userAgent;
        winningProxyTier = res.proxyTierUsed;
      }
    } catch {
    }
  }
  if (!playerData || playerData?.playabilityStatus?.status !== "OK" || playerData?.videoDetails?.isPrivate) {
    return {
      ok: false,
      inputUrlOrId: rawInput,
      videoId,
      code: sawBotCheck ? "BOT_CHECK_IP_BLOCKED" : "PRIVATE_OR_UNAVAILABLE",
      reason: lastPlayabilityReason,
      bytesFetchedForVideo: bytesForVideo
    };
  }
  const upstreamTracks = playerData?.captions?.playerCaptionsTracklistRenderer?.captionTracks;
  const rawTracks = Array.isArray(upstreamTracks) ? upstreamTracks.filter((t) => typeof t?.baseUrl === "string" && typeof t?.languageCode === "string") : [];
  if (!Array.isArray(rawTracks) || rawTracks.length === 0) {
    return {
      ok: false,
      inputUrlOrId: rawInput,
      videoId,
      code: "NO_CAPTIONS_AVAILABLE",
      reason: "Video has no manual or auto-generated subtitle tracks enabled",
      bytesFetchedForVideo: bytesForVideo
    };
  }
  const availableLanguages = rawTracks.map((t) => ({
    languageCode: t.languageCode,
    languageName: getTrackDisplayName(t),
    isAutoGenerated: t.kind === "asr",
    isTranslatable: Boolean(t.isTranslatable)
  }));
  const selectedTrack = selectBestCaptionTrack(
    rawTracks,
    options.preferredLanguage ?? "en",
    options.fallbackToAnyLanguage ?? true
  );
  if (!selectedTrack?.baseUrl) {
    return {
      ok: false,
      inputUrlOrId: rawInput,
      videoId,
      code: "NO_CAPTIONS_AVAILABLE",
      reason: `No subtitle track matched preferredLanguage="${options.preferredLanguage}"`,
      bytesFetchedForVideo: bytesForVideo
    };
  }
  let trackUrl = selectedTrack.baseUrl;
  let outputLangCode = selectedTrack.languageCode;
  let outputLangName = getTrackDisplayName(selectedTrack);
  const translateTo = options.translateToLanguage?.trim();
  if (translateTo && selectedTrack.isTranslatable && selectedTrack.languageCode.toLowerCase() !== translateTo.toLowerCase()) {
    const sep = trackUrl.includes("?") ? "&" : "?";
    trackUrl = `${trackUrl}${sep}tlang=${encodeURIComponent(translateTo)}`;
    outputLangCode = translateTo;
    outputLangName = `${outputLangName} -> ${translateTo}`;
  }
  let parsedTrackUrl;
  try {
    parsedTrackUrl = new URL(trackUrl);
    if (parsedTrackUrl.protocol !== "https:" || !/(?:^|\.)(?:youtube\.com|googlevideo\.com)$/i.test(parsedTrackUrl.hostname)) {
      return {
        ok: false,
        inputUrlOrId: rawInput,
        videoId,
        code: "UPSTREAM_ERROR",
        reason: "Unexpected caption host returned by upstream",
        bytesFetchedForVideo: bytesForVideo
      };
    }
  } catch {
    return {
      ok: false,
      inputUrlOrId: rawInput,
      videoId,
      code: "UPSTREAM_ERROR",
      reason: "Invalid caption track URL",
      bytesFetchedForVideo: bytesForVideo
    };
  }
  let trackRes;
  try {
    trackRes = await options.http.request({
      url: parsedTrackUrl.toString(),
      method: "GET",
      http2: false,
      useBrowserHeaders: false,
      headers: { "user-agent": winningUserAgent },
      ...winningProxyTier ? { proxyTier: winningProxyTier } : {}
    });
  } catch {
    return {
      ok: false,
      inputUrlOrId: rawInput,
      videoId,
      code: "UPSTREAM_ERROR",
      reason: "Caption download failed",
      bytesFetchedForVideo: bytesForVideo
    };
  }
  bytesForVideo += trackRes.bytes;
  if (trackRes.statusCode !== 200 || !trackRes.text.trim()) {
    return {
      ok: false,
      inputUrlOrId: rawInput,
      videoId,
      code: "UPSTREAM_ERROR",
      reason: `Timedtext endpoint returned HTTP ${trackRes.statusCode}`,
      bytesFetchedForVideo: bytesForVideo
    };
  }
  const segments = parseTimedTextPayload(trackRes.text);
  const { fullText, wordCount, charCount } = buildMergedFullText(segments);
  if (!fullText || segments.length === 0) {
    return {
      ok: false,
      inputUrlOrId: rawInput,
      videoId,
      code: "EMPTY_TRANSCRIPT",
      reason: "Parsed subtitle track contained zero spoken text segments",
      bytesFetchedForVideo: bytesForVideo
    };
  }
  const vd = playerData.videoDetails ?? {};
  const durationSeconds = Number(vd.lengthSeconds ?? 0);
  const viewCountRaw = vd.viewCount !== void 0 ? Number(vd.viewCount) : null;
  return {
    ok: true,
    record: {
      inputUrlOrId: rawInput,
      videoId,
      videoUrl: isShorts ? `https://www.youtube.com/shorts/${videoId}` : `https://www.youtube.com/watch?v=${videoId}`,
      isShortsInput: isShorts,
      title: String(vd.title ?? ""),
      channelName: String(vd.author ?? ""),
      channelId: typeof vd.channelId === "string" ? vd.channelId : null,
      durationSeconds: Number.isFinite(durationSeconds) ? durationSeconds : 0,
      viewCount: viewCountRaw !== null && Number.isFinite(viewCountRaw) ? viewCountRaw : null,
      languageCode: outputLangCode,
      languageName: outputLangName,
      isAutoGenerated: selectedTrack.kind === "asr",
      availableLanguages,
      segmentCount: segments.length,
      wordCount,
      charCount,
      fullText,
      segments: options.includeSegments !== false ? segments : [],
      bytesFetchedForVideo: bytesForVideo,
      scrapedAt: (/* @__PURE__ */ new Date()).toISOString()
    }
  };
}

// src/actor-definition.ts
function uniqueVideos(urls) {
  const seen = /* @__PURE__ */ new Set();
  return urls.filter((raw) => {
    const key = extractYoutubeVideoId(raw).videoId ?? raw.trim();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
var YoutubeTranscriptInputSchema = z.object({
  videoUrls: z.array(z.string().min(1)).min(1).default(["https://www.youtube.com/watch?v=dQw4w9WgXcQ"]).describe("YouTube watch URLs, Shorts links, youtu.be links, or 11-character video IDs"),
  preferredLanguage: z.string().default("en").describe('Preferred ISO language code (e.g., "en", "es", "zh-Hans", "ja", "de", "fr", or "auto")'),
  fallbackToAnyLanguage: z.boolean().default(true).describe("If preferred language is unavailable, automatically fall back to the video primary subtitle track"),
  translateToLanguage: z.string().optional().describe("Optional target language code to auto-translate translatable subtitle tracks into"),
  includeSegments: z.boolean().default(true).describe("Include millisecond-level timestamped segments array alongside merged fullText"),
  maxTotalChargeUsd: z.number().positive().optional().describe("Optional hard USD spend ceiling for this run"),
  proxyConfiguration: z.object({
    useApifyProxy: z.boolean().optional(),
    apifyProxyGroups: z.array(z.string()).optional(),
    proxyUrls: z.array(z.string()).optional()
  }).optional()
});
function validateTranscriptRecord(item) {
  if (!item.videoId || !/^[A-Za-z0-9_-]{11}$/.test(item.videoId)) {
    return { valid: false, reason: "Invalid YouTube videoId" };
  }
  if (!item.title || item.title.trim().length === 0) {
    return { valid: false, reason: "Missing video title metadata" };
  }
  if (!item.fullText || item.fullText.trim().length === 0 || item.segmentCount <= 0) {
    return { valid: false, reason: "Transcript text is empty \u2014 never bill for empty transcripts" };
  }
  return { valid: true };
}
var youtubeTranscriptActorDefinition = {
  name: "youtube-transcript-extractor",
  version: "1.0.0",
  description: "Ultra-fast (<15KB/video) pure-HTTP YouTube & Shorts multilingual transcript, millisecond timeline, and metadata extractor + Standby MCP Server for LLMs & RAG.",
  inputSchema: YoutubeTranscriptInputSchema,
  events: {
    "video-transcribed": {
      priceUsd: 25e-4,
      // $2.50 / 1,000 transcribed videos on FREE tier
      title: "Video Transcribed",
      description: "Charged once per video returning a verified non-empty transcript. Private or captionless videos are NEVER charged.",
      requiredFields: ["videoId", "title", "fullText", "languageCode"],
      validator: validateTranscriptRecord
    }
  },
  httpOptions: {
    maxConcurrency: 10,
    maxRetries: 3,
    timeoutMs: 15e3,
    rejectMediaStreams: true
  },
  extractProxyConfig: (input) => input.proxyConfiguration,
  extractMaxChargeUsd: (input) => input.maxTotalChargeUsd,
  runBatch: async ({ input, http: http2, billing, log, isAborting }) => {
    let transcribedCount = 0;
    const skippedVideos = [];
    const targets = uniqueVideos(input.videoUrls);
    const waveSize = 5;
    for (let i = 0; i < targets.length; i += waveSize) {
      if (isAborting()) break;
      const batch = targets.slice(i, i + waveSize);
      const outcomes = await Promise.all(
        batch.map(
          (rawUrl) => extractYoutubeTranscriptForInput(rawUrl, {
            http: http2,
            preferredLanguage: input.preferredLanguage,
            fallbackToAnyLanguage: input.fallbackToAnyLanguage,
            translateToLanguage: input.translateToLanguage,
            includeSegments: input.includeSegments
          })
        )
      );
      for (const outcome of outcomes) {
        if (isAborting()) break;
        if (!outcome.ok) {
          skippedVideos.push({
            input: outcome.inputUrlOrId,
            code: outcome.code,
            reason: outcome.reason
          });
          log.warning(
            `[YouTubeTranscript] Skipped "${outcome.inputUrlOrId}" (${outcome.code}: ${outcome.reason}) \u2014 $0.00 charged.`
          );
          continue;
        }
        const { pushed } = await billing.chargeAndPush(outcome.record, {
          eventName: "video-transcribed"
        });
        if (pushed) {
          transcribedCount += 1;
          log.info(
            `[YouTubeTranscript] #${transcribedCount} "${outcome.record.title}" [${outcome.record.languageCode}${outcome.record.isAutoGenerated ? "/auto" : "/manual"}] \u2014 ${outcome.record.wordCount} words (${(outcome.record.bytesFetchedForVideo / 1024).toFixed(1)} KB wire traffic)`
          );
        }
      }
    }
    return {
      requestedVideos: targets.length,
      transcribedVideos: transcribedCount,
      skippedFreeCount: skippedVideos.length,
      skippedVideos
    };
  },
  mcpTools: [
    defineMcpTool({
      requiresBudget: true,
      name: "extract_youtube_transcript",
      description: "Extract clean merged full-text transcript, millisecond-level timestamped segments, language metadata, and video details from one or more YouTube / YouTube Shorts URLs or video IDs.",
      inputShape: {
        videoUrls: z.array(z.string().min(1)).min(1).max(25).describe("One or more YouTube video URLs, Shorts URLs, or 11-char video IDs"),
        preferredLanguage: z.string().default("en").describe('Preferred subtitle language code (e.g., "en", "zh-Hans", "es", "ja")'),
        fallbackToAnyLanguage: z.boolean().default(true),
        translateToLanguage: z.string().optional(),
        includeSegments: z.boolean().default(true).describe("Set false to omit segment-by-segment timestamps and save LLM context tokens")
      },
      handler: async ({ args, http: http2, billing }) => {
        const items = [];
        const errors = [];
        const targets = uniqueVideos(args.videoUrls);
        for (const rawUrl of targets) {
          if (billing.isBudgetExhausted()) break;
          const outcome = await extractYoutubeTranscriptForInput(rawUrl, {
            http: http2,
            preferredLanguage: args.preferredLanguage,
            fallbackToAnyLanguage: args.fallbackToAnyLanguage,
            translateToLanguage: args.translateToLanguage,
            includeSegments: args.includeSegments
          });
          if (outcome.ok) {
            items.push(outcome.record);
          } else {
            errors.push(`${rawUrl}: ${outcome.code} (${outcome.reason})`);
          }
        }
        const summaryLines = [
          `Transcribed ${items.length}/${targets.length} YouTube video(s).`
        ];
        if (errors.length > 0) {
          summaryLines.push(`Unbilled skips: ${errors.join("; ")}`);
        }
        return {
          items,
          chargeEventName: "video-transcribed",
          summaryText: summaryLines.join(" ")
        };
      }
    })
  ]
};

// src/main.ts
await runDualModeActor(youtubeTranscriptActorDefinition);
//# sourceMappingURL=main.js.map