import type { IncomingMessage, Server } from 'node:http';
import { z, type ZodRawShape, type ZodTypeAny } from 'zod';
import type { BillingGuard } from './billing-guard.js';
import type { HttpEngine } from './http-engine.js';

export type SanityCheckResult = boolean | { valid: boolean; reason?: string };

export type ItemValidator<T = unknown> = (item: T) => SanityCheckResult;

export interface EventPricingSpec<T = unknown> {
  /** Price per single event in USD (typically the FREE or blended store tier price for margin telemetry) */
  priceUsd: number;
  /** Human-readable title matching Apify Console PPE event setup */
  title: string;
  /** Description of what triggers 1 event */
  description?: string;
  /** Required non-empty top-level keys on payload before charging is permitted */
  requiredFields?: string[];
  /** Custom validator returning false or { valid: false, reason } to block charging on empty/corrupt items */
  validator?: ItemValidator<T>;
}

export interface ChargeAdapterResult {
  chargedCount: number;
  eventChargeLimitReached?: boolean;
  chargeableWithinLimit?: Record<string, number>;
}

export type ChargeAdapter = (params: {
  eventName: string;
  count: number;
  requestId?: string;
}) => Promise<ChargeAdapterResult>;
export type PushDataAdapter = (items: unknown | unknown[]) => Promise<void>;

export interface BillingGuardOptions {
  actorName: string;
  events: Record<string, EventPricingSpec<any>>;
  /** Optional explicit USD cap (overrides env vars if lower) */
  maxTotalChargeUsd?: number;
  /** Optional explicit max paid items cap (overrides ACTOR_MAX_PAID_DATASET_ITEMS if lower) */
  maxPaidDatasetItems?: number;
  /** Optional Standby multi-tenant request ID from X-Actor-Request-ID header */
  requestId?: string;
  /** Force local simulation ledger without calling Apify Cloud charging API */
  simulationMode?: boolean;
  /** Proxy cost per GB in USD for telemetry calculation (0 for direct, ~0.10 for datacenter, ~8.0 for residential) */
  estimatedProxyCostPerGbUsd?: number;
  /** Live proxy traffic cost based on the tier used for each response. */
  getEstimatedProxyCostUsd?: () => number;
  /** Optional custom charge adapter (useful for unit tests) */
  chargeAdapter?: ChargeAdapter;
  /** Optional custom dataset push adapter (useful for unit tests & MCP mode) */
  pushDataAdapter?: PushDataAdapter;
  /** Optional dynamic byte-counter callback linked from HttpEngine */
  getBytesDownloaded?: () => number;
}

export interface ChargeAttemptResult {
  charged: boolean;
  chargedCount: number;
  simulated: boolean;
  budgetExhausted: boolean;
  reason?: 'OK' | 'SANITY_CHECK_FAILED' | 'BUDGET_LIMIT_REACHED' | 'UNKNOWN_EVENT' | 'ZERO_COUNT';
  detail?: string;
}

export interface MarginTelemetryReport {
  actorName: string;
  mode: 'cloud-ppe' | 'local-simulation';
  durationMs: number;
  peakMemoryMb: number;
  bytesDownloaded: number;
  kilobytesPerChargedEvent: number;
  eventsCharged: Record<string, number>;
  totalChargedEvents: number;
  skippedSanityFailures: number;
  sanityFailureReasons: Record<string, number>;
  budgetExhausted: boolean;
  grossRevenueUsd: number;
  /** True when charges are valued at configured list prices, including multi-tenant and simulation runs. */
  grossRevenueEstimated: boolean;
  developerRevenueShareUsd: number;
  estimatedComputeUnits: number;
  estimatedComputeCostUsd: number;
  estimatedProxyTrafficCostUsd: number;
  estimatedPlatformUsageCostUsd: number;
  estimatedNetProfitUsd: number;
  estimatedNetMarginPct: number;
}

export type ProxyTier = 'direct' | 'datacenter' | 'residential' | 'custom';

export interface ProxyConfigurationInput {
  useApifyProxy?: boolean;
  apifyProxyGroups?: string[];
  apifyProxyCountry?: string;
  proxyUrls?: string[];
}

export const ProxyConfigurationSchema = z
  .object({
    useApifyProxy: z.boolean().optional(),
    apifyProxyGroups: z.array(z.string()).optional(),
    apifyProxyCountry: z
      .string()
      .trim()
      .regex(/^[a-zA-Z]{2}$/, 'Must be a 2-letter ISO country code')
      .transform((s) => s.toUpperCase())
      .optional(),
    proxyUrls: z.array(z.string()).optional(),
  })
  .optional();

/**
 * Strips accidental blank/whitespace rows emitted by Apify Console's stringList editor
 * so trailing empty rows never fail Zod validation for the whole batch.
 */
export function cleanStringList(minItems = 0) {
  const base = minItems > 0 ? z.array(z.string().min(1)).min(minItems) : z.array(z.string().min(1)).default([]);
  return z.preprocess(
    (v) => (Array.isArray(v) ? v.map((x) => (typeof x === 'string' ? x.trim() : x)).filter((x) => x !== '') : v),
    base,
  );
}

export interface HttpEngineOptions {
  /** Stop requests when a Standby client disconnects. */
  signal?: AbortSignal;
  /** Max concurrent in-flight HTTP requests (default: 8) */
  maxConcurrency?: number;
  /** Max retry attempts on transient 429/5xx/network errors (default: 3) */
  maxRetries?: number;
  /** Initial backoff delay in ms (default: 600) */
  baseRetryDelayMs?: number;
  /** Per-request timeout in ms (default: 20000) */
  timeoutMs?: number;
  /** Maximum response size in bytes to prevent accidental media/stream downloads (default: 5MB) */
  maxResponseBytes?: number;
  /** Reject video/* and audio/* content types (default: true) */
  rejectMediaStreams?: boolean;
  /** Default proxy tier ('direct' costs $0/GB) */
  defaultProxyTier?: ProxyTier;
  /** Escalate from direct to datacenter proxy only on 403/429 responses */
  escalateToDatacenterOnBlock?: boolean;
  /** Optional explicit proxy configuration from Actor input */
  proxyConfiguration?: ProxyConfigurationInput;
  /** Optional custom datacenter proxy URL resolver */
  datacenterProxyUrlResolver?: () => Promise<string | undefined>;
}

export interface HttpRequestOptions {
  /** Resolve and pin user-supplied website targets to public addresses, including redirects. */
  publicTarget?: boolean;
  url: string;
  method?: 'GET' | 'POST' | 'HEAD';
  headers?: Record<string, string>;
  searchParams?: Record<string, string | number | boolean | undefined>;
  body?: string | Buffer;
  form?: Record<string, string>;
  json?: unknown;
  timeoutMs?: number;
  maxRetries?: number;
  /** Prefer HTTP/2 when supported (default: true on direct connections) */
  http2?: boolean;
  /** Use realistic desktop browser fingerprint headers (default: true unless custom mobile UA passed) */
  useBrowserHeaders?: boolean;
  proxyTier?: ProxyTier;
  /** Optional sticky proxy session ID to pin paired requests to the same exit IP. */
  proxySessionId?: string;
}

export interface HttpResponseResult<T = unknown> {
  statusCode: number;
  headers: Record<string, string | string[] | undefined>;
  text: string;
  data?: T;
  bytes: number;
  durationMs: number;
  attempts: number;
  proxyTierUsed: ProxyTier;
  url: string;
}

export interface ActorLogger {
  info: (message: string, data?: Record<string, unknown>) => void;
  warning: (message: string, data?: Record<string, unknown>) => void;
  error: (message: string, data?: Record<string, unknown>) => void;
  debug: (message: string, data?: Record<string, unknown>) => void;
}

export interface BatchExecutionContext<TInput> {
  input: TInput;
  http: HttpEngine;
  billing: BillingGuard;
  log: ActorLogger;
  isAborting: () => boolean;
}

export interface McpToolExecutionContext<TArgs> {
  args: TArgs;
  http: HttpEngine;
  billing: BillingGuard;
  log: ActorLogger;
  requestHeaders: IncomingMessage['headers'];
  isAborting?: () => boolean;
}

export interface McpToolResult<TItem = unknown> {
  /** Validated items produced by this MCP tool call */
  items: TItem[];
  /** Optional human/LLM readable markdown summary prepended before JSON */
  summaryText?: string;
  /** Primary event name to charge per valid item via BillingGuard */
  chargeEventName?: string;
  /** Select the event for a result containing multiple kinds of records. */
  getChargeEventName?: (item: TItem) => string;
  /** Apply optional enrichment charges only after accepting the primary record. */
  onItemCharged?: (item: TItem) => Promise<void>;
}

export interface McpToolSpec<TShape extends ZodRawShape = ZodRawShape, TItem = unknown> {
  /** Every returned item requires a billable event, so an exhausted budget can skip collection. */
  requiresBudget?: boolean;
  name: string;
  description: string;
  inputShape: TShape;
  handler(ctx: McpToolExecutionContext<z.infer<z.ZodObject<TShape>>>): Promise<McpToolResult<TItem>>;
}

/** Infer the handler arguments from this tool's input shape before storing unlike tools together. */
export function defineMcpTool<TShape extends ZodRawShape, TItem = any>(
  tool: McpToolSpec<TShape, TItem>,
): McpToolSpec<TShape, TItem> {
  return tool;
}

export interface DualModeActorDefinition<TSchema extends ZodTypeAny> {
  name: string;
  version: string;
  description: string;
  inputSchema: TSchema;
  events: Record<string, EventPricingSpec<any>>;
  httpOptions?: HttpEngineOptions;
  extractProxyConfig?: (input: z.infer<TSchema>) => ProxyConfigurationInput | undefined;
  extractMaxChargeUsd?: (input: z.infer<TSchema>) => number | undefined;
  runBatch: (ctx: BatchExecutionContext<z.infer<TSchema>>) => Promise<Record<string, unknown> | void>;
  mcpTools: McpToolSpec<any, any>[];
}

export interface StandbyServerHandle {
  server: Server;
  port: number;
  close: () => Promise<void>;
}
