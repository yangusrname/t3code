// oxlint-disable effecttsgo/global-timers-in-effect -- Loopback HTTP/WS request deadlines are owned by the Node client and cleared on every completion path.
// oxlint-disable effecttsgo/node-builtin-import -- Loopback HTTP requests must use node:http/node:https with agent: false to bypass HTTP(S)_PROXY and omit Origin.
import * as NodeHttp from "node:http";
import * as NodeHttps from "node:https";

import * as NodeWS from "@effect/platform-node/NodeWS";
import {
  type HermesGatewayConnectionStatus,
  HermesGatewayError,
  type HermesGatewayEvent,
  type HermesGatewayHttpMethod,
  type HermesGatewayIdentifyResponse,
  type HermesGatewayServedProfileEntry,
  type HermesGatewaySessionTicketResponse,
  type HermesGatewayTicketPurpose,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import { expandPersonalPath } from "../personalPathPolicy.ts";
import { queryControlVerb, resolveHermesControlSocketPath } from "./HermesControlSocket.ts";

const HERMES_WS_SUBPROTOCOL = "hermes-gateway-v1";
const HERMES_WS_TICKET_PREFIX = "hermes-gateway-ticket.";
const MAX_PAYLOAD_BYTES = 8 * 1024 * 1024;
const WS_RPC_TIMEOUT_MS = 30_000;
const HTTP_REQUEST_TIMEOUT_MS = 15_000;
const DRAIN_CLOSE_CODE = 4001;
const RECONNECT_DELAYS = [
  Duration.seconds(1),
  Duration.seconds(2),
  Duration.seconds(5),
  Duration.seconds(15),
] as const;
const LOOPBACK_HOSTNAMES = new Set(["127.0.0.1", "::1", "[::1]", "localhost"]);
const encodeJsonString = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
const isHermesGatewayError = Schema.is(HermesGatewayError);

export interface HermesGatewayBridgeOptions {
  readonly onEventSubscribed?: () => void;
}

export interface HermesGatewayHttpJsonInput {
  readonly method: HermesGatewayHttpMethod;
  readonly path: string;
  readonly body?: unknown;
  readonly purpose?: Exclude<HermesGatewayTicketPurpose, "interactive">;
  readonly profileId?: string;
}

export class HermesGatewayBridge extends Context.Service<
  HermesGatewayBridge,
  {
    readonly getStatus: () => Effect.Effect<HermesGatewayConnectionStatus>;
    readonly getServedProfiles?: () => Effect.Effect<ReadonlyArray<string>>;
    readonly rescanProfiles?: () => Effect.Effect<void, HermesGatewayError>;
    readonly wsRpc: <Res = unknown>(
      method: string,
      params?: Record<string, unknown>,
    ) => Effect.Effect<Res, HermesGatewayError>;
    readonly httpJson: <Res = unknown>(
      input: HermesGatewayHttpJsonInput,
    ) => Effect.Effect<Res, HermesGatewayError>;
    readonly events: Stream.Stream<HermesGatewayEvent>;
  }
>()("t3/personalAgent/gateway/HermesGatewayBridge") {}

interface PendingRpc {
  readonly settle: (effect: Effect.Effect<unknown, HermesGatewayError>) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

interface ActiveGatewaySession {
  readonly socketPath: string;
  readonly identity: HermesGatewayIdentifyResponse;
  readonly primaryProfileId: string;
  readonly ws: NodeWS.WebSocket;
  readonly pending: Map<number, PendingRpc>;
  readonly closedPromise: Promise<void>;
}

interface CachedIdentity {
  readonly socketPath: string;
  readonly identity: HermesGatewayIdentifyResponse;
  readonly primaryProfileId: string;
}

function parseLoopbackOrigin(apiOrigin: string): Effect.Effect<URL, HermesGatewayError> {
  let parsed: URL;
  try {
    parsed = new URL(apiOrigin);
  } catch (cause) {
    return Effect.fail(
      new HermesGatewayError({
        code: "protocol",
        detail: `Invalid Hermes gateway api_origin '${apiOrigin}'.`,
        cause,
      }),
    );
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return Effect.fail(
      new HermesGatewayError({
        code: "protocol",
        detail: `Unsupported Hermes gateway api_origin protocol '${parsed.protocol}'.`,
      }),
    );
  }
  if (!LOOPBACK_HOSTNAMES.has(parsed.hostname.toLowerCase())) {
    return Effect.fail(
      new HermesGatewayError({
        code: "protocol",
        detail: `Hermes gateway api_origin must be loopback, got '${parsed.hostname}'.`,
      }),
    );
  }
  return Effect.succeed(parsed);
}

function toWebSocketUrl(apiOrigin: string): Effect.Effect<string, HermesGatewayError> {
  return parseLoopbackOrigin(apiOrigin).pipe(
    Effect.map((parsed) => {
      parsed.protocol = parsed.protocol === "https:" ? "wss:" : "ws:";
      return `${parsed.origin}/api/ws`;
    }),
  );
}

function mintInteractiveTicket(
  socketPath: string,
  identity: HermesGatewayIdentifyResponse,
  profileId: string,
): Effect.Effect<HermesGatewaySessionTicketResponse, HermesGatewayError> {
  const baseParams = {
    profile_id: profileId,
    instance_id: identity.instance_id,
    purpose: "interactive",
    scope: "host",
  };
  return queryControlVerb<HermesGatewaySessionTicketResponse>(socketPath, "session-ticket", {
    ...baseParams,
    via: "dashboard-login",
  }).pipe(
    Effect.catchIf(
      (error) =>
        error.code === "protocol" &&
        error.detail.includes("PermissionError: invalid bootstrap parameters"),
      () =>
        queryControlVerb<HermesGatewaySessionTicketResponse>(
          socketPath,
          "session-ticket",
          baseParams,
        ),
    ),
  );
}

function sendLoopbackHttpJson<Res>(input: {
  readonly apiOrigin: string;
  readonly method: HermesGatewayHttpMethod;
  readonly path: string;
  readonly ticket: string;
  readonly body?: unknown;
}): Effect.Effect<Res, HermesGatewayError> {
  if (!input.path.startsWith("/")) {
    return Effect.fail(
      new HermesGatewayError({
        code: "http",
        detail: `Hermes gateway HTTP path must start with '/': '${input.path}'.`,
      }),
    );
  }
  return Effect.flatMap(parseLoopbackOrigin(input.apiOrigin), (baseUrl) => {
    let targetUrl: URL;
    try {
      targetUrl = new URL(input.path, baseUrl);
    } catch (cause) {
      return Effect.fail(
        new HermesGatewayError({
          code: "http",
          detail: `Invalid Hermes gateway HTTP URL '${input.path}'.`,
          cause,
        }),
      );
    }
    if (
      targetUrl.origin !== baseUrl.origin ||
      (targetUrl.protocol !== "http:" && targetUrl.protocol !== "https:")
    ) {
      return Effect.fail(
        new HermesGatewayError({
          code: "http",
          detail: `Hermes gateway HTTP path '${input.path}' escaped api_origin.`,
        }),
      );
    }
    return executeLoopbackHttpJson<Res>({
      targetUrl,
      method: input.method,
      ticket: input.ticket,
      body: input.body,
    });
  });
}

function executeLoopbackHttpJson<Res>(input: {
  readonly targetUrl: URL;
  readonly method: HermesGatewayHttpMethod;
  readonly ticket: string;
  readonly body?: unknown;
}): Effect.Effect<Res, HermesGatewayError> {
  const { targetUrl } = input;

  const encodedBody =
    input.body !== undefined ? Buffer.from(JSON.stringify(input.body), "utf8") : undefined;
  const headers: Record<string, string | number> = {
    accept: "application/json",
    "x-hermes-gateway-ticket": input.ticket,
  };
  if (encodedBody !== undefined) {
    headers["content-type"] = "application/json";
    headers["content-length"] = encodedBody.byteLength;
  }

  const transport = targetUrl.protocol === "https:" ? NodeHttps : NodeHttp;

  return Effect.callback<Res, HermesGatewayError>((resume) => {
    let settled = false;
    const finish = (effect: Effect.Effect<Res, HermesGatewayError>) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resume(effect);
    };

    const req = transport.request(
      targetUrl,
      {
        method: input.method,
        headers,
        agent: false,
      },
      (res) => {
        const chunks: Array<Buffer> = [];
        let totalBytes = 0;

        res.on("data", (chunk: Buffer) => {
          if (settled) return;
          totalBytes += chunk.byteLength;
          if (totalBytes > MAX_PAYLOAD_BYTES) {
            req.destroy();
            finish(
              Effect.fail(
                new HermesGatewayError({
                  code: "response_too_large",
                  detail: `Hermes gateway HTTP response exceeded ${MAX_PAYLOAD_BYTES} bytes.`,
                }),
              ),
            );
            return;
          }
          chunks.push(chunk);
        });

        res.on("end", () => {
          if (settled) return;
          const statusCode = res.statusCode ?? 0;
          const rawText = Buffer.concat(chunks).toString("utf8");
          if (statusCode < 200 || statusCode >= 300) {
            finish(
              Effect.fail(
                new HermesGatewayError({
                  code: "http",
                  status: statusCode,
                  detail:
                    rawText.trim().length > 0
                      ? `Hermes gateway HTTP ${statusCode}: ${rawText.slice(0, 512)}`
                      : `Hermes gateway HTTP request failed with status ${statusCode}.`,
                }),
              ),
            );
            return;
          }
          if (statusCode === 204 || rawText.trim().length === 0) {
            finish(Effect.succeed(undefined as Res));
            return;
          }
          try {
            finish(Effect.succeed(JSON.parse(rawText) as Res));
          } catch (cause) {
            finish(
              Effect.fail(
                new HermesGatewayError({
                  code: "protocol",
                  status: statusCode,
                  detail: "Hermes gateway HTTP endpoint returned invalid JSON.",
                  cause,
                }),
              ),
            );
          }
        });

        res.on("error", (cause) => {
          finish(
            Effect.fail(
              new HermesGatewayError({
                code: "http",
                detail: "Hermes gateway HTTP response stream failed.",
                cause,
              }),
            ),
          );
        });
      },
    );

    const timer = setTimeout(() => {
      req.destroy();
      finish(
        Effect.fail(
          new HermesGatewayError({
            code: "timeout",
            detail: `Hermes gateway HTTP request timed out after ${HTTP_REQUEST_TIMEOUT_MS}ms.`,
          }),
        ),
      );
    }, HTTP_REQUEST_TIMEOUT_MS);

    req.on("error", (cause) => {
      const code =
        typeof cause === "object" && cause !== null && "code" in cause ? cause.code : undefined;
      const offline = code === "ECONNREFUSED" || code === "ECONNRESET" || code === "ENOENT";
      finish(
        Effect.fail(
          new HermesGatewayError({
            code: offline ? "offline" : "http",
            detail: offline
              ? "Hermes gateway HTTP endpoint is unavailable."
              : "Hermes gateway HTTP request failed.",
            cause,
          }),
        ),
      );
    });

    if (encodedBody !== undefined) {
      req.write(encodedBody);
    }
    req.end();

    return Effect.sync(() => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        req.destroy();
      }
    });
  });
}

function rejectAllPending(pending: Map<number, PendingRpc>, error: HermesGatewayError): void {
  for (const [, entry] of pending) {
    clearTimeout(entry.timer);
    entry.settle(Effect.fail(error));
  }
  pending.clear();
}

export const reconnectDelayForAttempt = (attempt: number): Duration.Duration =>
  RECONNECT_DELAYS[Math.min(Math.max(0, attempt - 1), RECONNECT_DELAYS.length - 1)] ??
  Duration.seconds(15);

const reconnectSchedule = Schedule.spaced(Duration.seconds(1)).pipe(
  Schedule.modifyDelay(({ attempt }) => Effect.succeed(reconnectDelayForAttempt(attempt))),
);

const make = Effect.fn("HermesGatewayBridge.make")(function* (
  options?: HermesGatewayBridgeOptions,
) {
  const pathApi = yield* Path.Path;
  const homeDir = yield* HostProcess.HomeDirectory;
  const env = yield* HostProcess.Environment;
  const expectedUid = yield* HostProcess.UserId;

  const rawHermesHome = env.HERMES_HOME?.trim();
  const hermesHome = rawHermesHome
    ? pathApi.resolve(expandPersonalPath(rawHermesHome, homeDir))
    : pathApi.join(homeDir, ".hermes");

  const eventsPubSub = yield* PubSub.sliding<HermesGatewayEvent>(512);
  const connectSemaphore = yield* Semaphore.make(1);

  let closed = false;
  let nextRpcId = 1;
  let status: HermesGatewayConnectionStatus = "offline";
  let activeSession: ActiveGatewaySession | null = null;
  let cachedIdentity: CachedIdentity | null = null;

  const publishEvent = (event: HermesGatewayEvent) => {
    PubSub.publishUnsafe(eventsPubSub, event);
  };

  const setStatus = (next: HermesGatewayConnectionStatus) => {
    status = next;
  };

  const resolveIdentity = Effect.fn("HermesGatewayBridge.resolveIdentity")(function* () {
    if (expectedUid === undefined) {
      return yield* new HermesGatewayError({
        code: "offline",
        detail:
          "Current user ID is unavailable; Hermes gateway socket verification is unsupported.",
      });
    }
    const socketPathOpt = yield* resolveHermesControlSocketPath(hermesHome, expectedUid);
    if (Option.isNone(socketPathOpt)) {
      cachedIdentity = null;
      return yield* new HermesGatewayError({
        code: "offline",
        detail: `Hermes gateway control socket was not found under '${hermesHome}'.`,
      });
    }
    const socketPath = socketPathOpt.value;
    const identity = yield* queryControlVerb<HermesGatewayIdentifyResponse>(socketPath, "identify");
    if (
      typeof identity.instance_id !== "string" ||
      identity.instance_id.trim().length === 0 ||
      typeof identity.api_origin !== "string" ||
      identity.api_origin.trim().length === 0
    ) {
      return yield* new HermesGatewayError({
        code: "protocol",
        detail: "Hermes gateway identify response is missing instance_id or api_origin.",
      });
    }
    yield* parseLoopbackOrigin(identity.api_origin);
    const firstServedProfile = Array.isArray(identity.served_profiles)
      ? identity.served_profiles[0]
      : undefined;
    const rawPrimaryProfile =
      typeof firstServedProfile === "string"
        ? firstServedProfile
        : firstServedProfile !== null &&
            typeof firstServedProfile === "object" &&
            typeof firstServedProfile.profile_id === "string"
          ? firstServedProfile.profile_id
          : "";
    const primaryProfileId =
      rawPrimaryProfile.trim().length > 0 ? rawPrimaryProfile.trim() : "default";
    const resolved: CachedIdentity = { socketPath, identity, primaryProfileId };
    cachedIdentity = resolved;
    return resolved;
  });

  const openSession = Effect.fn("HermesGatewayBridge.openSession")(function* () {
    if (closed) {
      return yield* new HermesGatewayError({
        code: "offline",
        detail: "Hermes gateway bridge is closed.",
      });
    }
    const resolved = yield* resolveIdentity();
    const ticketResponse = yield* mintInteractiveTicket(
      resolved.socketPath,
      resolved.identity,
      resolved.primaryProfileId,
    );
    if (typeof ticketResponse.ticket !== "string" || ticketResponse.ticket.trim().length === 0) {
      return yield* new HermesGatewayError({
        code: "auth",
        detail: "Hermes gateway did not return a session ticket.",
      });
    }
    const wsUrl = yield* toWebSocketUrl(resolved.identity.api_origin);

    const session = yield* Effect.callback<ActiveGatewaySession, HermesGatewayError>((resume) => {
      const ws = new NodeWS.WebSocket(
        wsUrl,
        [HERMES_WS_SUBPROTOCOL, `${HERMES_WS_TICKET_PREFIX}${ticketResponse.ticket}`],
        {
          maxPayload: MAX_PAYLOAD_BYTES,
          agent: false,
        },
      );
      const pending = new Map<number, PendingRpc>();
      let opened = false;
      let settled = false;
      let resolveClosed: (() => void) | undefined;
      const closedPromise = new Promise<void>((resolve) => {
        resolveClosed = resolve;
      });

      const handleClose = (code: number, reason: Buffer) => {
        const reasonText = reason.toString("utf8");
        const isDraining = code === DRAIN_CLOSE_CODE;
        if (activeSession?.ws === ws) {
          activeSession = null;
          if (isDraining) {
            setStatus("draining");
            publishEvent({
              method: "gateway.draining",
              params: { code, reason: reasonText },
              receivedAt: DateTime.formatIso(DateTime.nowUnsafe()),
            });
          } else if (!closed) {
            setStatus("offline");
          }
        }
        rejectAllPending(
          pending,
          new HermesGatewayError({
            code: "offline",
            detail: isDraining
              ? "Hermes gateway is draining (close code 4001)."
              : `Hermes gateway WebSocket closed (code ${code}).`,
          }),
        );
        resolveClosed?.();
        if (!opened && !settled) {
          settled = true;
          resume(
            Effect.fail(
              new HermesGatewayError({
                code: "offline",
                detail: `Hermes gateway WebSocket closed before open (code ${code}).`,
              }),
            ),
          );
        }
      };

      ws.once("open", () => {
        if (closed) {
          ws.close();
          if (!settled) {
            settled = true;
            resume(
              Effect.fail(
                new HermesGatewayError({
                  code: "offline",
                  detail: "Hermes gateway bridge closed during WebSocket open.",
                }),
              ),
            );
          }
          return;
        }
        if (ws.protocol !== HERMES_WS_SUBPROTOCOL) {
          settled = true;
          ws.terminate();
          resume(
            Effect.fail(
              new HermesGatewayError({
                code: "protocol",
                detail: `Expected WebSocket subprotocol '${HERMES_WS_SUBPROTOCOL}', got '${ws.protocol || "(none)"}'.`,
              }),
            ),
          );
          return;
        }
        opened = true;
        settled = true;
        const created: ActiveGatewaySession = {
          socketPath: resolved.socketPath,
          identity: resolved.identity,
          primaryProfileId: resolved.primaryProfileId,
          ws,
          pending,
          closedPromise,
        };
        activeSession = created;
        setStatus("connected");
        resume(Effect.succeed(created));
      });

      ws.on("message", (rawData) => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(rawData.toString());
        } catch {
          return;
        }
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
          return;
        }
        const record = parsed as Record<string, unknown>;
        const id = record.id;
        if (typeof id === "number") {
          const entry = pending.get(id);
          if (!entry) return;
          pending.delete(id);
          clearTimeout(entry.timer);
          if (record.error !== undefined && record.error !== null) {
            const errObj =
              typeof record.error === "object" ? (record.error as Record<string, unknown>) : null;
            const detail =
              errObj && typeof errObj.message === "string"
                ? errObj.message
                : JSON.stringify(record.error);
            const rpcCode = errObj && typeof errObj.code === "number" ? errObj.code : undefined;
            entry.settle(
              Effect.fail(
                new HermesGatewayError({
                  code: "rpc",
                  ...(rpcCode !== undefined ? { rpcCode } : {}),
                  detail,
                }),
              ),
            );
            return;
          }
          entry.settle(Effect.succeed(record.result));
          return;
        }
        if (typeof record.method === "string") {
          publishEvent({
            method: record.method,
            params: record.params,
            receivedAt: DateTime.formatIso(DateTime.nowUnsafe()),
          });
        }
      });

      ws.on("error", (cause) => {
        if (!opened && !settled) {
          settled = true;
          ws.terminate();
          resume(
            Effect.fail(
              new HermesGatewayError({
                code: "offline",
                detail: "Failed to open Hermes gateway WebSocket.",
                cause,
              }),
            ),
          );
        }
      });

      ws.on("close", handleClose);

      return Effect.sync(() => {
        if (!opened && !settled) {
          settled = true;
          ws.terminate();
          resolveClosed?.();
        }
      });
    });

    return session;
  });

  const ensureConnected = Effect.fn("HermesGatewayBridge.ensureConnected")(function* () {
    if (activeSession && activeSession.ws.readyState === NodeWS.WebSocket.OPEN) {
      return activeSession;
    }
    return yield* connectSemaphore.withPermits(1)(
      Effect.suspend(() => {
        if (activeSession && activeSession.ws.readyState === NodeWS.WebSocket.OPEN) {
          return Effect.succeed(activeSession);
        }
        return openSession();
      }),
    );
  });

  const reconnectFiber = yield* Effect.gen(function* () {
    while (!closed) {
      const session = yield* ensureConnected().pipe(
        Effect.tapError(() =>
          Effect.sync(() => {
            if (status !== "draining") {
              status = "offline";
            }
          }),
        ),
        // oxlint-disable-next-line t3code/no-unbounded-retry -- Daemon reconnect loop lives for the bridge scope and is interrupted on finalizer.
        Effect.retry(reconnectSchedule),
      );
      yield* Effect.promise(() => session.closedPromise);
      if (closed) break;
      yield* Effect.sleep(RECONNECT_DELAYS[0]);
    }
  }).pipe(Effect.forkScoped);

  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      closed = true;
      const session = activeSession;
      activeSession = null;
      if (session) {
        rejectAllPending(
          session.pending,
          new HermesGatewayError({
            code: "offline",
            detail: "Hermes gateway bridge closed.",
          }),
        );
        session.ws.terminate();
      }
      yield* Fiber.interrupt(reconnectFiber);
      status = "offline";
      yield* PubSub.shutdown(eventsPubSub);
    }),
  );

  const mapServedProfileEntryToName = (entry: HermesGatewayServedProfileEntry): string | null => {
    const raw = typeof entry === "string" ? entry.trim() : (entry.home ?? entry.profile_id).trim();
    if (!raw) return null;
    const resolved = pathApi.resolve(raw);
    const resolvedHome = pathApi.resolve(hermesHome);
    if (resolved === resolvedHome) return "default";
    const profilesRoot = pathApi.join(resolvedHome, "profiles");
    if (resolved.startsWith(`${profilesRoot}${pathApi.sep}`)) {
      const slug = pathApi.relative(profilesRoot, resolved).split(pathApi.sep)[0]?.trim();
      if (slug && slug !== "." && slug !== "..") return slug;
    }
    if (!raw.includes("/") && !raw.includes("\\")) return raw;
    return null;
  };

  const getServedProfiles: NonNullable<HermesGatewayBridge["Service"]["getServedProfiles"]> = () =>
    Effect.sync(() => {
      const entries = activeSession?.identity.served_profiles;
      if (!Array.isArray(entries) || entries.length === 0) return [];
      const seen = new Set<string>();
      const names: Array<string> = [];
      for (const entry of entries) {
        const name = mapServedProfileEntryToName(entry);
        if (!name || seen.has(name)) continue;
        seen.add(name);
        names.push(name);
      }
      return names;
    });

  const getStatus: HermesGatewayBridge["Service"]["getStatus"] = () => Effect.sync(() => status);

  const wsRpcUntyped = Effect.fn("HermesGatewayBridge.wsRpc")(function* (
    method: string,
    params?: Record<string, unknown>,
  ) {
    const session = yield* ensureConnected();
    if (session.ws.readyState !== NodeWS.WebSocket.OPEN) {
      return yield* new HermesGatewayError({
        code: "offline",
        detail: "Hermes gateway WebSocket is not open.",
      });
    }
    const id = nextRpcId;
    nextRpcId += 1;
    const frame = yield* encodeJsonString({
      jsonrpc: "2.0",
      id,
      method,
      ...(params !== undefined ? { params } : {}),
    }).pipe(
      Effect.mapError(
        (cause) =>
          new HermesGatewayError({
            code: "protocol",
            detail: `Failed to serialize Hermes gateway WS RPC '${method}'.`,
            cause,
          }),
      ),
    );

    return yield* Effect.callback<unknown, HermesGatewayError>((resume) => {
      const timer = setTimeout(() => {
        session.pending.delete(id);
        resume(
          Effect.fail(
            new HermesGatewayError({
              code: "timeout",
              detail: `Hermes gateway WS RPC '${method}' timed out after ${WS_RPC_TIMEOUT_MS}ms.`,
            }),
          ),
        );
      }, WS_RPC_TIMEOUT_MS);

      session.pending.set(id, {
        settle: resume,
        timer,
      });

      session.ws.send(frame, (err) => {
        if (err) {
          const entry = session.pending.get(id);
          if (entry) {
            session.pending.delete(id);
            clearTimeout(entry.timer);
          }
          resume(
            Effect.fail(
              new HermesGatewayError({
                code: "offline",
                detail: `Failed to send Hermes gateway WS RPC '${method}'.`,
                cause: err,
              }),
            ),
          );
        }
      });

      return Effect.sync(() => {
        const entry = session.pending.get(id);
        if (entry) {
          session.pending.delete(id);
          clearTimeout(entry.timer);
        }
      });
    });
  });

  const wsRpc: HermesGatewayBridge["Service"]["wsRpc"] = <Res = unknown>(
    method: string,
    params?: Record<string, unknown>,
  ) => wsRpcUntyped(method, params) as Effect.Effect<Res, HermesGatewayError>;

  const matchServedProfileId = (
    entries: ReadonlyArray<HermesGatewayServedProfileEntry>,
    requestedProfileId: string,
  ): string | null => {
    const targetHome = pathApi.resolve(pathApi.join(hermesHome, "profiles", requestedProfileId));
    const unixSuffix = `/profiles/${requestedProfileId}`;
    const winSuffix = `\\profiles\\${requestedProfileId}`;
    for (const entry of entries) {
      const candidate = typeof entry === "string" ? entry.trim() : entry.profile_id.trim();
      const candidateHome =
        typeof entry === "object" && entry !== null && typeof entry.home === "string"
          ? entry.home.trim()
          : "";
      if (candidate === requestedProfileId) return candidate;
      if (candidate && pathApi.resolve(candidate) === targetHome) return candidate;
      if (candidateHome && pathApi.resolve(candidateHome) === targetHome) return candidate;
      if (candidate && (candidate.endsWith(unixSuffix) || candidate.endsWith(winSuffix))) {
        return candidate;
      }
    }
    return null;
  };

  const resolveTicketProfileId = Effect.fn("HermesGatewayBridge.resolveTicketProfileId")(function* (
    resolved: CachedIdentity,
    requestedProfileId?: string,
  ) {
    const trimmed = requestedProfileId?.trim();
    if (!trimmed || trimmed === "default" || trimmed === resolved.primaryProfileId) {
      return { resolved, ticketProfileId: resolved.primaryProfileId };
    }
    const existingEntries = Array.isArray(resolved.identity.served_profiles)
      ? resolved.identity.served_profiles
      : [];
    const existingMatch = matchServedProfileId(existingEntries, trimmed);
    if (existingMatch !== null) {
      return { resolved, ticketProfileId: existingMatch };
    }
    yield* queryControlVerb(resolved.socketPath, "serve-profile", { name: trimmed }).pipe(
      Effect.ignore,
    );
    const fresh = yield* resolveIdentity();
    const freshEntries = Array.isArray(fresh.identity.served_profiles)
      ? fresh.identity.served_profiles
      : [];
    const freshMatch = matchServedProfileId(freshEntries, trimmed);
    if (freshMatch !== null) {
      return { resolved: fresh, ticketProfileId: freshMatch };
    }
    const fallback = pathApi.isAbsolute(fresh.primaryProfileId)
      ? pathApi.resolve(pathApi.join(hermesHome, "profiles", trimmed))
      : trimmed;
    return { resolved: fresh, ticketProfileId: fallback };
  });

  const rescanProfiles: NonNullable<HermesGatewayBridge["Service"]["rescanProfiles"]> = Effect.fn(
    "HermesGatewayBridge.rescanProfiles",
  )(function* () {
    const resolved = cachedIdentity ?? (yield* resolveIdentity());
    yield* queryControlVerb(resolved.socketPath, "rescan-profiles");
    cachedIdentity = null;
    yield* resolveIdentity().pipe(Effect.ignore);
  });

  const attemptHttpJson = Effect.fn("HermesGatewayBridge.attemptHttpJson")(function* (
    resolved: CachedIdentity,
    input: HermesGatewayHttpJsonInput,
  ) {
    const { resolved: activeResolved, ticketProfileId } = yield* resolveTicketProfileId(
      resolved,
      input.profileId,
    ).pipe(Effect.mapError((error) => ({ stage: "ticket" as const, error })));
    const purpose = input.purpose ?? "native-http";

    const ticketResponse = yield* queryControlVerb<HermesGatewaySessionTicketResponse>(
      activeResolved.socketPath,
      "session-ticket",
      {
        profile_id: ticketProfileId,
        instance_id: activeResolved.identity.instance_id,
        purpose,
      },
    ).pipe(
      Effect.tapError(() =>
        Effect.sync(() => {
          cachedIdentity = null;
        }),
      ),
      Effect.mapError((error) => ({ stage: "ticket" as const, error })),
    );

    if (typeof ticketResponse.ticket !== "string" || ticketResponse.ticket.trim().length === 0) {
      cachedIdentity = null;
      return yield* Effect.fail({
        stage: "ticket" as const,
        error: new HermesGatewayError({
          code: "auth",
          detail: "Hermes gateway did not return a single-use HTTP ticket.",
        }),
      });
    }

    return yield* sendLoopbackHttpJson({
      apiOrigin: activeResolved.identity.api_origin,
      method: input.method,
      path: input.path,
      ticket: ticketResponse.ticket,
      body: input.body,
    }).pipe(
      Effect.tapError((err) =>
        Effect.sync(() => {
          if (err.code === "offline" || err.status === 401 || err.status === 403) {
            cachedIdentity = null;
          }
        }),
      ),
      Effect.mapError((error) => ({ stage: "http" as const, error })),
    );
  });

  const httpJsonUntyped = Effect.fn("HermesGatewayBridge.httpJson")(function* (
    input: HermesGatewayHttpJsonInput,
  ) {
    const usedCached = cachedIdentity !== null;
    const resolved = cachedIdentity ?? (yield* resolveIdentity());

    return yield* attemptHttpJson(resolved, input).pipe(
      Effect.catchIf(
        (failure) =>
          usedCached &&
          (failure.stage === "ticket" ||
            failure.error.status === 401 ||
            failure.error.status === 403),
        () =>
          resolveIdentity().pipe(
            Effect.flatMap((fresh) =>
              attemptHttpJson(fresh, input).pipe(Effect.mapError((retry) => retry.error)),
            ),
          ),
      ),
      Effect.mapError((failure) => (isHermesGatewayError(failure) ? failure : failure.error)),
    );
  });

  const httpJson: HermesGatewayBridge["Service"]["httpJson"] = <Res = unknown>(
    input: HermesGatewayHttpJsonInput,
  ) => httpJsonUntyped(input) as Effect.Effect<Res, HermesGatewayError>;

  const events: Stream.Stream<HermesGatewayEvent> =
    options?.onEventSubscribed === undefined
      ? Stream.fromPubSub(eventsPubSub)
      : Stream.unwrap(
          Effect.map(PubSub.subscribe(eventsPubSub), (subscription) => {
            options.onEventSubscribed?.();
            return Stream.fromSubscription(subscription);
          }),
        );

  return HermesGatewayBridge.of({
    getStatus,
    getServedProfiles,
    rescanProfiles,
    wsRpc,
    httpJson,
    events,
  });
});

export const makeLayer = (options?: HermesGatewayBridgeOptions) =>
  Layer.effect(HermesGatewayBridge, make(options));

export const layer = makeLayer();
