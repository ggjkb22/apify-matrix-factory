import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { Actor, log as crawleeLog } from 'apify';
import type { ZodTypeAny } from 'zod';
import { BillingGuard } from './billing-guard.js';
import { HttpEngine } from './http-engine.js';
import type {
  ActorLogger,
  ChargeAdapter,
  DualModeActorDefinition,
  McpToolSpec,
  StandbyServerHandle,
} from './types.js';

function createDefaultLogger(): ActorLogger {
  return {
    info: (msg, data) => (data ? crawleeLog.info(msg, data) : crawleeLog.info(msg)),
    warning: (msg, data) => (data ? crawleeLog.warning(msg, data) : crawleeLog.warning(msg)),
    error: (msg, data) => (data ? crawleeLog.error(msg, data) : crawleeLog.error(msg)),
    debug: (msg, data) => (data ? crawleeLog.debug(msg, data) : crawleeLog.debug(msg)),
  };
}

export function isStandbyExecution(argv: string[] = process.argv, env: NodeJS.ProcessEnv = process.env): boolean {
  return (
    env.APIFY_META_ORIGIN === 'STANDBY' ||
    env.ACTOR_META_ORIGIN === 'STANDBY' ||
    env.ACTOR_STANDBY_MODE === 'true' ||
    argv.includes('--standby')
  );
}

class InvalidMcpBody extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

async function readJsonBody(req: IncomingMessage, maxBytes = 2 * 1024 * 1024): Promise<unknown> {
  const chunks: Buffer[] = [];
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
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new InvalidMcpBody(400, 'Invalid JSON body');
  }
}

function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

class Capacity {
  private active = 0;
  constructor(private readonly maximum: number) {}

  take(): boolean {
    if (this.active >= this.maximum) return false;
    this.active++;
    return true;
  }

  release(): void {
    this.active = Math.max(0, this.active - 1);
  }
}

function parseMinimumHeaderBudget(raw: string | string[] | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const parts = (Array.isArray(raw) ? raw : [raw]).flatMap((entry) => entry.split(','));
  const valid: number[] = [];
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const num = Number(trimmed);
    if (Number.isFinite(num) && num >= 0) {
      valid.push(num);
    }
  }
  return valid.length > 0 ? Math.min(...valid) : undefined;
}

function parseHeaderRequestId(raw: string | string[] | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const parts = (Array.isArray(raw) ? raw : [raw])
    .flatMap((entry) => entry.split(','))
    .map((entry) => entry.trim())
    .filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : undefined;
}

function normalizeMcpAcceptHeader(req: IncomingMessage): void {
  const current = req.headers.accept;
  const acceptStr = Array.isArray(current) ? current.join(', ') : current;
  const lower = acceptStr?.toLowerCase();
  if (lower && lower.includes('application/json') && lower.includes('text/event-stream')) {
    return;
  }
  if (!lower || lower.includes('*/*') || lower.includes('application/*') || lower.includes('application/json')) {
    const upgraded = 'application/json, text/event-stream';
    req.headers.accept = upgraded;
    let replaced = false;
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      if (req.rawHeaders[i]?.toLowerCase() === 'accept') {
        req.rawHeaders[i + 1] = upgraded;
        replaced = true;
      }
    }
    if (!replaced) {
      req.rawHeaders.push('Accept', upgraded);
    }
  }
}

function buildMcpServerInstance<TSchema extends ZodTypeAny>(
  definition: DualModeActorDefinition<TSchema>,
  reqHeaders: IncomingMessage['headers'],
  toolCapacity: Capacity,
  signal: AbortSignal,
  options?: {
    chargeAdapter?: ChargeAdapter;
    simulationMode?: boolean;
  },
): McpServer {
  const mcpServer = new McpServer({
    name: definition.name,
    version: definition.version,
  });

  const log = createDefaultLogger();

  for (const tool of definition.mcpTools as McpToolSpec<any, any>[]) {
    mcpServer.tool(
      tool.name,
      tool.description,
      tool.inputShape,
      async (parsedArgs: Record<string, unknown>) => {
        if (!toolCapacity.take()) {
          return { isError: true, content: [{ type: 'text' as const, text: 'Standby tool capacity reached. Retry later.' }] };
        }
        try {
          const httpEngine = new HttpEngine({ ...definition.httpOptions, signal });
          const headerBudget = parseMinimumHeaderBudget(reqHeaders['x-apify-max-total-charge-usd']);
          const requestId = parseHeaderRequestId(reqHeaders['x-actor-request-id']);

          const billing = new BillingGuard({
            actorName: definition.name,
            events: definition.events,
            maxTotalChargeUsd: headerBudget,
            requestId,
            simulationMode: options?.simulationMode,
            chargeAdapter: options?.chargeAdapter,
            getEstimatedProxyCostUsd: () => httpEngine.getEstimatedProxyCostUsd(),
            getBytesDownloaded: () => httpEngine.getBytesDownloaded(),
          });

          const result = tool.requiresBudget && billing.isBudgetExhausted() ? { items: [] } : await tool.handler({
            args: parsedArgs,
            http: httpEngine,
            billing,
            log,
            requestHeaders: reqHeaders,
            isAborting: () => signal.aborted || billing.isBudgetExhausted(),
          });

          const billableItems: unknown[] = [];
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
                  eventName: result.getChargeEventName?.(item) ?? result.chargeEventName!,
                  payload: item,
                  countsAsDatasetItem: true,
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
            ...(partial ? { partial: true, warning: 'Billing interrupted while preparing the remaining items.' } : {}),
            billing: {
              mode: telemetry.mode,
              eventsCharged: telemetry.eventsCharged,
              grossRevenueUsd: telemetry.grossRevenueUsd,
              grossRevenueEstimated: telemetry.grossRevenueEstimated,
              bytesDownloaded: telemetry.bytesDownloaded,
            },
          };

          const textBlocks: Array<{ type: 'text'; text: string }> = [];
          if (result.summaryText) {
            textBlocks.push({ type: 'text', text: result.summaryText });
          }
          textBlocks.push({
            type: 'text',
            text: JSON.stringify(responsePayload, null, 2),
          });

          return { content: textBlocks };
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          log.error(`[MCP:${tool.name}] Tool execution failed: ${message}`);
          return {
            isError: true,
            content: [
              {
                type: 'text' as const,
                text: `Error executing ${tool.name}: ${message}`,
              },
            ],
          };
        } finally {
          toolCapacity.release();
        }
      },
    );
  }

  return mcpServer;
}

/**
 * Starts the Standby HTTP + Streamable MCP server.
 * Exported separately so automated tests can bind on port 0 and test readiness probes & MCP JSON-RPC directly.
 */
export async function startStandbyServer<TSchema extends ZodTypeAny>(
  definition: DualModeActorDefinition<TSchema>,
  options: {
    port?: number;
    host?: string;
    maxConcurrentRequests?: number;
    allowedOrigins?: string[];
    chargeAdapter?: ChargeAdapter;
    simulationMode?: boolean;
  } = {},
): Promise<StandbyServerHandle> {
  const desiredPort =
    options.port ??
    Number(process.env.ACTOR_STANDBY_PORT || process.env.ACTOR_WEB_SERVER_PORT || process.env.APIFY_CONTAINER_PORT || 8080);
  const cloud = Actor.isAtHome();
  const host = options.host ?? (cloud ? '0.0.0.0' : '127.0.0.1');
  const limit = options.maxConcurrentRequests ?? Number(process.env.ACTOR_STANDBY_MAX_CONCURRENT_REQUESTS || 8);
  if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('Standby concurrency must be a positive integer');
  const requestCapacity = new Capacity(limit);
  const toolCapacity = new Capacity(limit);
  const serverOrigins = [
    process.env.ACTOR_STANDBY_URL,
    process.env.ACTOR_WEB_SERVER_URL,
    process.env.APIFY_CONTAINER_URL,
  ]
    .map((value) => value?.trim())
    .filter((value): value is string => Boolean(value))
    .map((value) => new URL(value).origin);
  const configuredOrigins = options.allowedOrigins ?? (process.env.ACTOR_STANDBY_ALLOWED_ORIGINS ?? '')
    .split(',').map(value => value.trim()).filter(Boolean);
  const trustedOrigins = new Set([...serverOrigins, ...configuredOrigins.map(value => {
    const url = new URL(value);
    if (!['https:', 'http:'].includes(url.protocol) || url.origin !== value) {
      throw new Error('Standby allowed origins must be HTTP(S) origins without paths');
    }
    return url.origin;
  })]);
  const serverAuthorities = new Set(serverOrigins.map(origin => new URL(origin).host.toLowerCase()));
  const cleanHost = host.replace(/^\[|\]$/g, '').toLowerCase();
  const formattedHost = cleanHost.includes(':') ? `[${cleanHost}]` : cleanHost;
  const localNames = Array.from(new Set(['localhost', '127.0.0.1', '[::1]', formattedHost]));
  const server = http.createServer({
    headersTimeout: 15_000, requestTimeout: 30_000, connectionsCheckingInterval: 5_000,
  }, async (req, res) => {
    try {
      const urlObj = new URL(req.url ?? '/', 'http://localhost');
      const pathname = urlObj.pathname;
      const authority = req.headers.host?.trim().toLowerCase();
      const localPort = req.socket.localPort;
      const localHosts = localNames.flatMap((name) =>
        localPort === 80 ? [name, `${name}:80`] : [`${name}:${localPort}`],
      );
      if (!cloud && (!authority || (!localHosts.includes(authority) && !serverAuthorities.has(authority)))) {
        sendJson(res, 403, { error: 'Unrecognized Standby host' });
        return;
      }
      const rawOrigin = req.headers.origin;
      if (rawOrigin !== undefined) {
        let normalizedOrigin: string | undefined;
        try {
          const parsedOrigin = new URL(rawOrigin);
          if (['http:', 'https:'].includes(parsedOrigin.protocol) && parsedOrigin.origin.toLowerCase() === rawOrigin.trim().toLowerCase()) {
            normalizedOrigin = parsedOrigin.origin;
          }
        } catch {
          normalizedOrigin = undefined;
        }
        let sameOrigin = false;
        if (authority && normalizedOrigin) {
          try {
            const httpOrigin = new URL(`http://${authority}`).origin;
            const httpsOrigin = cloud ? new URL(`https://${authority}`).origin : undefined;
            sameOrigin = normalizedOrigin === httpOrigin || (httpsOrigin !== undefined && normalizedOrigin === httpsOrigin);
          } catch {
            sameOrigin = false;
          }
        }
        if (!normalizedOrigin || (!sameOrigin && !trustedOrigins.has(normalizedOrigin))) {
          sendJson(res, 403, { error: 'Unrecognized Standby origin' });
          return;
        }
      }

      // 1. Apify Standby Container Readiness Probe (MUST return 200 OK immediately!)
      if ('x-apify-container-server-readiness-probe' in req.headers) {
        sendJson(res, 200, {
          status: 'ready',
          actor: definition.name,
          version: definition.version,
          standby: true,
          mcpPath: '/mcp',
        });
        return;
      }

      // 2. Root & Health Informational Endpoints
      if ((pathname === '/' || pathname === '/health') && (req.method === 'GET' || req.method === 'HEAD')) {
        sendJson(res, 200, {
          status: 'ok',
          actor: definition.name,
          version: definition.version,
          description: definition.description,
          mode: 'standby',
          mcpEndpoint: '/mcp',
          tools: definition.mcpTools.map((t) => ({
            name: t.name,
            description: t.description,
          })),
        });
        return;
      }

      // 3. Streamable HTTP MCP Endpoint (/mcp)
      if (pathname === '/mcp' || pathname === '/mcp/') {
        if (req.method === 'POST') {
          if (req.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
            req.resume();
            sendJson(res, 415, { jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Expected application/json' } });
            return;
          }
          if (!requestCapacity.take()) {
            res.setHeader('Retry-After', '1');
            res.setHeader('Connection', 'close');
            sendJson(res, 503, { jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Standby capacity reached' } });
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
          res.once('finish', releaseRequestCapacity);
          res.once('close', () => {
            releaseRequestCapacity();
            if (!res.writableFinished) controller.abort();
          });
          try {
            const parsedBody = await readJsonBody(req);
            const originalHeaders = { ...req.headers };
            normalizeMcpAcceptHeader(req);
            const mcpServer = buildMcpServerInstance(definition, originalHeaders, toolCapacity, controller.signal, {
              chargeAdapter: options.chargeAdapter,
              simulationMode: options.simulationMode,
            });
            const transport = new StreamableHTTPServerTransport({
              sessionIdGenerator: undefined,
              enableJsonResponse: true,
            });

            let mcpClosed = false;
            const closeMcpResources = () => {
              if (mcpClosed) return;
              mcpClosed = true;
              void transport.close().catch(() => undefined);
              void mcpServer.close().catch(() => undefined);
            };
            res.once('close', closeMcpResources);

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

        res.setHeader('Allow', 'POST');
        // Per MCP Streamable HTTP stateless server spec, return 405 Method Not Allowed for standalone SSE/session delete
        sendJson(res, 405, {
          jsonrpc: '2.0',
          error: {
            code: -32000,
            message: 'Stateless Streamable HTTP MCP endpoint: send JSON-RPC requests via POST /mcp.',
          },
          id: null,
        });
        return;
      }

      sendJson(res, 404, {
        error: 'Not Found',
        hint: 'Use POST /mcp for Model Context Protocol requests or GET /health for status.',
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (err instanceof InvalidMcpBody) {
        if (err.status === 413) res.setHeader('Connection', 'close');
        req.resume();
        sendJson(res, err.status, { jsonrpc: '2.0', id: null, error: { code: -32700, message } });
        return;
      }
      crawleeLog.error(`[StandbyServer] Unhandled request error: ${message}`);
      if (!res.headersSent) {
        sendJson(res, 500, {
          jsonrpc: '2.0',
          error: { code: -32603, message },
          id: null,
        });
      }
    }
  });

  server.maxConnections = 4 * limit + 16;
  await new Promise<void>((resolve, reject) => {
    const onListenError = (err: Error) => reject(err);
    server.once('error', onListenError);
    server.listen(desiredPort, host, () => {
      server.off('error', onListenError);
      resolve();
    });
  });

  const addr = server.address();
  const boundPort = typeof addr === 'object' && addr ? addr.port : desiredPort;
  crawleeLog.info(
    `[DualModeRunner] Standby MCP server for "${definition.name}" listening on http://${host}:${boundPort}/mcp`,
  );

  let closePromise: Promise<void> | undefined;
  return {
    server,
    port: boundPort,
    close: () => {
      if (closePromise) return closePromise;
      if (!server.listening) return Promise.resolve();
      server.closeIdleConnections?.();
      closePromise = new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
      return closePromise;
    },
  };
}

/**
 * Unified DualModeRunner entrypoint:
 * - Batch Mode: Actor.init -> Zod input parse -> runBatch -> BillingGuard Margin Telemetry -> Actor.exit
 * - Standby Mode (`APIFY_META_ORIGIN=STANDBY` or `--standby`): HTTP Readiness Probe + `/mcp` Streamable HTTP MCP Server
 */
export async function runDualModeActor<TSchema extends ZodTypeAny>(
  definition: DualModeActorDefinition<TSchema>,
): Promise<void> {
  await Actor.init();
  const log = createDefaultLogger();

  if (isStandbyExecution()) {
    const handle = await startStandbyServer(definition);
    let shuttingDown = false;
    const shutdown = async () => {
      if (shuttingDown) return;
      shuttingDown = true;
      log.info(`[DualModeRunner] Shutting down Standby MCP server for ${definition.name}...`);
      await handle.close().catch(() => undefined);
      await Actor.exit();
    };
    Actor.on('aborting', () => void shutdown());
    process.once('SIGTERM', () => void shutdown());
    process.once('SIGINT', () => void shutdown());
    return;
  }

  // Standard Batch Execution Flow
  let aborting = false;
  const abortController = new AbortController();
  const onBatchAborting = () => {
    aborting = true;
    abortController.abort();
    log.warning(`[DualModeRunner] Received aborting signal — stopping in-flight requests cleanly.`);
  };
  Actor.on('aborting', onBatchAborting);

  let httpEngine: HttpEngine | undefined;
  let billing: BillingGuard | undefined;

  try {
    const rawInput = (await Actor.getInput()) ?? {};
    const parsedInput = definition.inputSchema.parse(rawInput);

    const proxyConfiguration = definition.extractProxyConfig?.(parsedInput);
    const maxTotalChargeUsd = definition.extractMaxChargeUsd?.(parsedInput);

    httpEngine = new HttpEngine({
      ...definition.httpOptions,
      proxyConfiguration,
      signal: abortController.signal,
    });

    billing = new BillingGuard({
      actorName: definition.name,
      events: definition.events,
      maxTotalChargeUsd,
      getEstimatedProxyCostUsd: () => httpEngine!.getEstimatedProxyCostUsd(),
      getBytesDownloaded: () => httpEngine!.getBytesDownloaded(),
    });

    log.info(`[DualModeRunner] Starting Batch run for "${definition.name}" v${definition.version}`);
    const customSummary = await definition.runBatch({
      input: parsedInput,
      http: httpEngine,
      billing,
      log,
      isAborting: () => aborting || billing!.isBudgetExhausted(),
    });

    const telemetry = billing.printMarginReport();
    await saveRunSummaryBounded(
      {
        ...telemetry,
        ...(aborting ? { aborted: true } : {}),
        httpStats: httpEngine.getStats(),
        ...(customSummary ?? {}),
      },
      log,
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
            httpStats: httpEngine.getStats(),
          },
          log,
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
          httpStats: httpEngine.getStats(),
        },
        log,
      );
    }
    abortController.abort();
    await failActorBounded(message);
  } finally {
    Actor.off('aborting', onBatchAborting);
  }
}

async function saveRunSummaryBounded(
  payload: Record<string, unknown>,
  log: ActorLogger,
  timeoutMs = 8_000,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Actor.setValue('RUN_SUMMARY', payload),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`RUN_SUMMARY write timed out after ${timeoutMs}ms`)), timeoutMs);
        timer.unref?.();
      }),
    ]);
  } catch (err) {
    log.warning(
      `[DualModeRunner] Skipping RUN_SUMMARY persistence: ${err instanceof Error ? err.message : String(err)}`,
    );
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function exitActorBounded(exitCode: number, timeoutMs = 10_000): Promise<void> {
  const watchdog = Actor.isAtHome()
    ? setTimeout(() => {
        process.exit(exitCode);
      }, timeoutMs)
    : undefined;
  watchdog?.unref?.();
  try {
    await Actor.exit();
  } finally {
    if (watchdog) clearTimeout(watchdog);
  }
}

async function failActorBounded(message: string, timeoutMs = 10_000): Promise<void> {
  const watchdog = Actor.isAtHome()
    ? setTimeout(() => {
        process.exit(1);
      }, timeoutMs)
    : undefined;
  watchdog?.unref?.();
  try {
    await Actor.fail(message);
  } finally {
    if (watchdog) clearTimeout(watchdog);
  }
}
