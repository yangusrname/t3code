// oxlint-disable effecttsgo/node-builtin-import -- Tests need real AF_UNIX sockets, lstat/chmod permissions, and loopback HTTP servers.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeWS from "@effect/platform-node/NodeWS";
import { describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import * as HermesControlSocket from "./HermesControlSocket.ts";
import * as HermesGatewayBridge from "./HermesGatewayBridge.ts";

interface RecordedControlRequest {
  readonly protocol?: number;
  readonly verb: string;
  readonly params?: Record<string, unknown>;
}

interface MockGatewayHarness {
  readonly rootDir: string;
  readonly hermesHome: string;
  readonly socketPath: string;
  readonly apiOrigin: string;
  readonly instanceId: string;
  readonly controlRequests: Array<RecordedControlRequest>;
  readonly httpRequests: Array<{
    readonly method: string;
    readonly url: string;
    readonly headers: NodeHttp.IncomingHttpHeaders;
    readonly body: string;
  }>;
  readonly wsUpgrades: Array<{
    readonly subprotocolHeader: string | undefined;
    readonly selectedProtocol: string;
    readonly hasOrigin: boolean;
    readonly url: string | undefined;
  }>;
  readonly sendServerNotification: (method: string, params: unknown) => Effect.Effect<void>;
  readonly closeClientWs: (code: number, reason?: string) => Effect.Effect<void>;
  readonly awaitWsConnected: Effect.Effect<void>;
  readonly simulateRestart: (nextInstanceId: string) => void;
  readonly rejectNextHttpStatus: (status: number) => void;
}

const makeTempShortDir = Effect.acquireRelease(
  Effect.promise(() => NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-hgw-"))),
  (dir) =>
    Effect.promise(() => NodeFSP.rm(dir, { recursive: true, force: true }).catch(() => undefined)),
);

const startMockGateway = (options?: {
  readonly rejectViaOnce?: boolean;
  readonly viaErrorMessage?: string;
  readonly overrideApiOrigin?: string;
  readonly rejectStaleTicketInstance?: boolean;
  readonly rejectHttpStatusOnce?: number;
  readonly servedProfiles?: ReadonlyArray<
    string | { readonly profile_id: string; readonly home?: string }
  >;
  readonly usePointerSocket?: boolean;
  readonly largeResponseBytes?: number;
  readonly oversidedControlBytes?: number;
  readonly overrideSelectedSubprotocol?: (protocols: Set<string>) => string | false;
}) =>
  Effect.gen(function* () {
    const rootDir = yield* makeTempShortDir;
    const hermesHome = NodePath.join(rootDir, "hermes");
    yield* Effect.promise(() => NodeFSP.mkdir(hermesHome, { recursive: true, mode: 0o700 }));
    const resolvedHermesHome = yield* Effect.promise(() => NodeFSP.realpath(hermesHome));

    let socketPath = NodePath.join(resolvedHermesHome, "gateway.sock");
    if (options?.usePointerSocket) {
      const hashPrefix = NodeCrypto.createHash("sha256")
        .update(resolvedHermesHome)
        .digest("hex")
        .slice(0, 16);
      const pointerDir = NodePath.join(rootDir, `hermes-gw-${hashPrefix}`);
      yield* Effect.promise(() => NodeFSP.mkdir(pointerDir, { recursive: true, mode: 0o700 }));
      socketPath = NodePath.join(pointerDir, "control.sock");
      const pointerFile = NodePath.join(resolvedHermesHome, "gateway.sock.path");
      yield* Effect.promise(() =>
        NodeFSP.writeFile(pointerFile, `${socketPath}\n`, { mode: 0o600 }),
      );
    }

    const controlRequests: Array<RecordedControlRequest> = [];
    const httpRequests: MockGatewayHarness["httpRequests"] = [];
    const wsUpgrades: MockGatewayHarness["wsUpgrades"] = [];
    let instanceId = "gw-test-instance-1";
    let rejectViaRemaining = options?.rejectViaOnce ? 1 : 0;
    let rejectHttpStatusRemaining = options?.rejectHttpStatusOnce !== undefined ? 1 : 0;
    let rejectHttpStatusCode = options?.rejectHttpStatusOnce ?? 401;
    let ticketCounter = 0;

    const activeWsSockets = new Set<NodeWS.WebSocket>();
    const wsConnectedDeferred = yield* Deferred.make<void>();

    const httpServer = yield* Effect.acquireRelease(
      Effect.promise(
        () =>
          new Promise<NodeHttp.Server>((resolve, reject) => {
            const server = NodeHttp.createServer((req, res) => {
              const chunks: Array<Buffer> = [];
              req.on("data", (chunk: Buffer) => chunks.push(chunk));
              req.on("end", () => {
                const body = Buffer.concat(chunks).toString("utf8");
                httpRequests.push({
                  method: req.method ?? "GET",
                  url: req.url ?? "/",
                  headers: req.headers,
                  body,
                });
                const ticket = req.headers["x-hermes-gateway-ticket"];
                if (typeof ticket !== "string" || !ticket.startsWith("tkt-")) {
                  res.writeHead(401, { "content-type": "application/json" });
                  res.end(JSON.stringify({ error: "missing ticket" }));
                  return;
                }
                if (rejectHttpStatusRemaining > 0) {
                  rejectHttpStatusRemaining -= 1;
                  res.writeHead(rejectHttpStatusCode, {
                    "content-type": "application/json",
                  });
                  res.end(JSON.stringify({ error: "stale instance" }));
                  return;
                }
                res.writeHead(200, { "content-type": "application/json" });
                res.end(
                  JSON.stringify({
                    ok: true,
                    ticket,
                    method: req.method,
                    path: req.url,
                    echoBody: body.length > 0 ? JSON.parse(body) : null,
                  }),
                );
              });
            });
            server.once("error", reject);
            server.listen(0, "127.0.0.1", () => resolve(server));
          }),
      ),
      (server) =>
        Effect.promise(
          () =>
            new Promise<void>((resolve) => {
              server.close(() => resolve());
            }),
        ),
    );

    const address = httpServer.address();
    if (!address || typeof address === "string") {
      return yield* Effect.die("Expected loopback TCP server address");
    }
    const apiOrigin = `http://127.0.0.1:${address.port}`;

    const wss = yield* Effect.acquireRelease(
      Effect.sync(
        () =>
          new NodeWS.WebSocketServer({
            server: httpServer,
            path: "/api/ws",
            maxPayload: 8 * 1024 * 1024,
            handleProtocols: (protocols) => {
              if (options?.overrideSelectedSubprotocol !== undefined) {
                return options.overrideSelectedSubprotocol(protocols);
              }
              if (protocols.has("hermes-gateway-v1")) {
                return "hermes-gateway-v1";
              }
              return false;
            },
          }),
      ),
      (server) =>
        Effect.promise(
          () =>
            new Promise<void>((resolve) => {
              for (const client of server.clients) {
                client.terminate();
              }
              server.close(() => resolve());
            }),
        ),
    );

    wss.on("connection", (ws, req) => {
      activeWsSockets.add(ws);
      wsUpgrades.push({
        subprotocolHeader:
          typeof req.headers["sec-websocket-protocol"] === "string"
            ? req.headers["sec-websocket-protocol"]
            : undefined,
        selectedProtocol: ws.protocol,
        hasOrigin: "origin" in req.headers,
        url: req.url,
      });
      Deferred.doneUnsafe(wsConnectedDeferred, Exit.void);

      ws.on("message", (rawData) => {
        const text = rawData.toString();
        const message = JSON.parse(text) as {
          readonly id?: number;
          readonly method?: string;
          readonly params?: Record<string, unknown>;
        };
        if (message.method === "test.large") {
          const payloadSize = options?.largeResponseBytes ?? 2_500_000;
          ws.send(
            JSON.stringify({
              jsonrpc: "2.0",
              id: message.id,
              result: { data: "x".repeat(payloadSize), bytes: payloadSize },
            }),
          );
          return;
        }
        if (message.method === "test.error") {
          ws.send(
            JSON.stringify({
              jsonrpc: "2.0",
              id: message.id,
              error: { code: -32001, message: "boom" },
            }),
          );
          return;
        }
        ws.send(
          JSON.stringify({
            jsonrpc: "2.0",
            id: message.id,
            result: { method: message.method, params: message.params ?? null },
          }),
        );
      });
      ws.on("close", () => {
        activeWsSockets.delete(ws);
      });
    });

    const unixServer = yield* Effect.acquireRelease(
      Effect.promise(
        () =>
          new Promise<NodeNet.Server>((resolve, reject) => {
            const server = NodeNet.createServer((conn) => {
              let buffer = "";
              conn.setEncoding("utf8");
              conn.on("error", () => undefined);
              conn.on("data", (chunk: string) => {
                buffer += chunk;
                const newlineIndex = buffer.indexOf("\n");
                if (newlineIndex === -1) return;
                const line = buffer.slice(0, newlineIndex);
                buffer = buffer.slice(newlineIndex + 1);
                const request = JSON.parse(line) as RecordedControlRequest;
                controlRequests.push(request);

                if (options?.oversidedControlBytes !== undefined) {
                  conn.write(
                    `${JSON.stringify({ ok: true, protocol: 1, result: { blob: "a".repeat(options.oversidedControlBytes) } })}\n`,
                  );
                  conn.end();
                  return;
                }

                if (request.protocol !== 1) {
                  conn.write(
                    `${JSON.stringify({
                      ok: false,
                      protocol: 1,
                      error: "PermissionError: invalid bootstrap envelope",
                    })}\n`,
                  );
                  conn.end();
                  return;
                }

                const params = request.params ?? {};

                if (request.verb === "identify") {
                  conn.write(
                    `${JSON.stringify({
                      ok: true,
                      protocol: 1,
                      result: {
                        instance_id: instanceId,
                        api_origin: options?.overrideApiOrigin ?? apiOrigin,
                        state: "running",
                        served_profiles: options?.servedProfiles ?? ["primary", "secondary"],
                      },
                    })}\n`,
                  );
                  conn.end();
                  return;
                }

                if (request.verb === "rescan-profiles" || request.verb === "serve-profile") {
                  conn.write(
                    `${JSON.stringify({
                      ok: true,
                      protocol: 1,
                      result: { ok: true },
                    })}\n`,
                  );
                  conn.end();
                  return;
                }

                if (request.verb === "session-ticket") {
                  if (rejectViaRemaining > 0 && "via" in params) {
                    rejectViaRemaining -= 1;
                    conn.write(
                      `${JSON.stringify({
                        ok: false,
                        protocol: 1,
                        error:
                          options?.viaErrorMessage ??
                          "PermissionError: invalid bootstrap parameters",
                      })}\n`,
                    );
                    conn.end();
                    return;
                  }
                  if (options?.rejectStaleTicketInstance && params.instance_id !== instanceId) {
                    conn.write(
                      `${JSON.stringify({
                        ok: false,
                        protocol: 1,
                        error: `instance mismatch: expected ${instanceId}`,
                      })}\n`,
                    );
                    conn.end();
                    return;
                  }
                  ticketCounter += 1;
                  conn.write(
                    `${JSON.stringify({
                      ok: true,
                      protocol: 1,
                      result: {
                        ticket: `tkt-${ticketCounter}`,
                      },
                    })}\n`,
                  );
                  conn.end();
                  return;
                }

                conn.write(
                  `${JSON.stringify({ ok: false, protocol: 1, error: `unknown verb: ${request.verb}` })}\n`,
                );
                conn.end();
              });
            });
            server.once("error", reject);
            server.listen(socketPath, () => {
              NodeFSP.chmod(socketPath, 0o600).then(() => resolve(server), reject);
            });
          }),
      ),
      (server) =>
        Effect.promise(
          () =>
            new Promise<void>((resolve) => {
              server.close(() => resolve());
            }),
        ),
    );
    void unixServer;

    return {
      rootDir,
      hermesHome: resolvedHermesHome,
      socketPath,
      apiOrigin,
      instanceId,
      controlRequests,
      httpRequests,
      wsUpgrades,
      sendServerNotification: (method, params) =>
        Effect.sync(() => {
          const payload = JSON.stringify({ jsonrpc: "2.0", method, params });
          for (const ws of activeWsSockets) {
            ws.send(payload);
          }
        }),
      closeClientWs: (code, reason) =>
        Effect.sync(() => {
          for (const ws of activeWsSockets) {
            ws.close(code, reason);
          }
        }),
      awaitWsConnected: Deferred.await(wsConnectedDeferred),
      simulateRestart: (nextInstanceId) => {
        instanceId = nextInstanceId;
      },
      rejectNextHttpStatus: (status) => {
        rejectHttpStatusCode = status;
        rejectHttpStatusRemaining = 1;
      },
    } satisfies MockGatewayHarness;
  });

const makeBridgeLayer = (
  hermesHome: string,
  extraEnv?: Record<string, string>,
  bridgeOptions?: HermesGatewayBridge.HermesGatewayBridgeOptions,
) => {
  const uid = process.getuid?.();
  return HermesGatewayBridge.makeLayer(bridgeOptions).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        NodeServices.layer,
        Layer.succeed(HostProcess.HomeDirectory, hermesHome),
        Layer.succeed(HostProcess.Environment, {
          HERMES_HOME: hermesHome,
          ...extraEnv,
        }),
        Layer.succeed(HostProcess.UserId, uid),
      ),
    ),
  );
};

describe("HermesControlSocket", () => {
  it.effect("resolves direct gateway.sock (0600) and gateway.sock.path pointer socket", () =>
    Effect.gen(function* () {
      const uid = process.getuid?.();
      expect(uid).toBeDefined();
      const expectedUid = uid!;

      const direct = yield* startMockGateway({ usePointerSocket: false });
      const resolvedDirect = yield* HermesControlSocket.resolveHermesControlSocketPath(
        direct.hermesHome,
        expectedUid,
      );
      expect(resolvedDirect).toEqual(Option.some(direct.socketPath));

      const pointed = yield* startMockGateway({ usePointerSocket: true });
      const resolvedPointed = yield* HermesControlSocket.resolveHermesControlSocketPath(
        pointed.hermesHome,
        expectedUid,
      );
      expect(resolvedPointed).toEqual(Option.some(pointed.socketPath));
    }),
  );

  it.effect(
    "rejects world-writable direct sockets and invalid pointer directory permissions or hash",
    () =>
      Effect.gen(function* () {
        const uid = process.getuid?.();
        expect(uid).toBeDefined();
        const expectedUid = uid!;

        const direct = yield* startMockGateway({ usePointerSocket: false });
        yield* Effect.promise(() => NodeFSP.chmod(direct.socketPath, 0o666));
        const directExit = yield* Effect.exit(
          HermesControlSocket.resolveHermesControlSocketPath(direct.hermesHome, expectedUid),
        );
        expect(Exit.isFailure(directExit)).toBe(true);
        if (Exit.isFailure(directExit)) {
          const failure = Option.getOrUndefined(Exit.findErrorOption(directExit));
          expect(failure?.code).toBe("socket_security");
        }

        const pointed = yield* startMockGateway({ usePointerSocket: true });
        const pointerDir = NodePath.dirname(pointed.socketPath);
        yield* Effect.promise(() => NodeFSP.chmod(pointerDir, 0o755));
        const dirExit = yield* Effect.exit(
          HermesControlSocket.resolveHermesControlSocketPath(pointed.hermesHome, expectedUid),
        );
        expect(Exit.isFailure(dirExit)).toBe(true);
        if (Exit.isFailure(dirExit)) {
          const failure = Option.getOrUndefined(Exit.findErrorOption(dirExit));
          expect(failure?.code).toBe("socket_security");
        }

        const badHashRoot = yield* makeTempShortDir;
        const badHermesHome = NodePath.join(badHashRoot, "hermes");
        const badTargetDir = NodePath.join(badHashRoot, "hermes-gw-0000000000000000");
        yield* Effect.promise(() => NodeFSP.mkdir(badHermesHome, { recursive: true, mode: 0o700 }));
        yield* Effect.promise(() => NodeFSP.mkdir(badTargetDir, { recursive: true, mode: 0o700 }));
        yield* Effect.promise(() =>
          NodeFSP.writeFile(
            NodePath.join(badHermesHome, "gateway.sock.path"),
            `${NodePath.join(badTargetDir, "control.sock")}\n`,
            { mode: 0o600 },
          ),
        );
        const hashExit = yield* Effect.exit(
          HermesControlSocket.resolveHermesControlSocketPath(badHermesHome, expectedUid),
        );
        expect(Exit.isFailure(hashExit)).toBe(true);
        if (Exit.isFailure(hashExit)) {
          const failure = Option.getOrUndefined(Exit.findErrorOption(hashExit));
          expect(failure?.code).toBe("socket_security");
        }
      }),
  );

  it.effect("enforces the 512 KiB control socket response cap", () =>
    Effect.gen(function* () {
      const mock = yield* startMockGateway({ oversidedControlBytes: 600 * 1024 });
      const exit = yield* Effect.exit(
        HermesControlSocket.queryControlVerb(mock.socketPath, "identify"),
      );
      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) {
        const failure = Option.getOrUndefined(Exit.findErrorOption(exit));
        expect(failure?.code).toBe("response_too_large");
      }
    }),
  );
});

describe("HermesGatewayBridge", () => {
  it.effect(
    "performs identify -> session-ticket with via retry, omits Origin, accepts 2 MiB+ WS frames, and sends push events",
    () =>
      Effect.gen(function* () {
        const mock = yield* startMockGateway({
          rejectViaOnce: true,
          largeResponseBytes: 2_500_000,
        });

        const subscribed = yield* Deferred.make<void>();
        const result = yield* Effect.gen(function* () {
          const bridge = yield* HermesGatewayBridge.HermesGatewayBridge;
          const eventFiber = yield* bridge.events.pipe(
            Stream.take(1),
            Stream.runCollect,
            Effect.forkScoped,
          );
          yield* Deferred.await(subscribed);

          const large = yield* bridge.wsRpc<{ readonly data: string; readonly bytes: number }>(
            "test.large",
          );
          const status = yield* bridge.getStatus();

          yield* mock.sendServerNotification("session.updated", { id: "s1" });
          const events = yield* Fiber.join(eventFiber);

          const rpcErrorExit = yield* Effect.exit(bridge.wsRpc("test.error"));

          return { large, status, events, rpcErrorExit };
        }).pipe(
          Effect.provide(
            makeBridgeLayer(mock.hermesHome, undefined, {
              onEventSubscribed: () => {
                Deferred.doneUnsafe(subscribed, Exit.void);
              },
            }),
          ),
        );

        expect(result.status).toBe("connected");
        expect(result.large.bytes).toBe(2_500_000);
        expect(result.large.data.length).toBe(2_500_000);
        expect(result.events).toHaveLength(1);
        expect(result.events[0]?.method).toBe("session.updated");
        expect(result.events[0]?.params).toEqual({ id: "s1" });

        expect(Exit.isFailure(result.rpcErrorExit)).toBe(true);
        if (Exit.isFailure(result.rpcErrorExit)) {
          const err = Option.getOrUndefined(Exit.findErrorOption(result.rpcErrorExit));
          expect(err?.code).toBe("rpc");
          expect(err?.rpcCode).toBe(-32001);
        }

        const ticketRequests = mock.controlRequests.filter((req) => req.verb === "session-ticket");
        expect(ticketRequests).toHaveLength(2);
        expect(ticketRequests[0]).toMatchObject({
          protocol: 1,
          verb: "session-ticket",
          params: {
            profile_id: "primary",
            instance_id: mock.instanceId,
            purpose: "interactive",
            scope: "host",
            via: "dashboard-login",
          },
        });
        expect(ticketRequests[1]).toMatchObject({
          protocol: 1,
          verb: "session-ticket",
          params: {
            profile_id: "primary",
            instance_id: mock.instanceId,
            purpose: "interactive",
            scope: "host",
          },
        });
        expect("via" in (ticketRequests[1]!.params ?? {})).toBe(false);

        expect(mock.wsUpgrades).toHaveLength(1);
        expect(mock.wsUpgrades[0]?.hasOrigin).toBe(false);
        expect(mock.wsUpgrades[0]?.selectedProtocol).toBe("hermes-gateway-v1");
        expect(mock.wsUpgrades[0]?.subprotocolHeader).toBe(
          "hermes-gateway-v1,hermes-gateway-ticket.tkt-1",
        );
      }),
  );

  it.effect("transitions status to draining on close code 4001", () =>
    Effect.gen(function* () {
      const mock = yield* startMockGateway();

      const subscribed = yield* Deferred.make<void>();
      const drainedStatus = yield* Effect.gen(function* () {
        const bridge = yield* HermesGatewayBridge.HermesGatewayBridge;
        yield* bridge.wsRpc("ping");
        expect(yield* bridge.getStatus()).toBe("connected");

        const drainEventFiber = yield* bridge.events.pipe(
          Stream.filter((event) => event.method === "gateway.draining"),
          Stream.take(1),
          Stream.runCollect,
          Effect.forkScoped,
        );
        yield* Deferred.await(subscribed);

        yield* mock.closeClientWs(4001, "draining");
        const drainEvents = yield* Fiber.join(drainEventFiber);
        expect(drainEvents).toHaveLength(1);
        expect(drainEvents[0]?.method).toBe("gateway.draining");

        return yield* bridge.getStatus();
      }).pipe(
        Effect.provide(
          makeBridgeLayer(mock.hermesHome, undefined, {
            onEventSubscribed: () => {
              Deferred.doneUnsafe(subscribed, Exit.void);
            },
          }),
        ),
      );

      expect(drainedStatus).toBe("draining");
    }),
  );

  it.effect("mints single-use native-http tickets without Origin and bypasses HTTP_PROXY", () =>
    Effect.gen(function* () {
      const mock = yield* startMockGateway();

      const responses = yield* Effect.gen(function* () {
        const bridge = yield* HermesGatewayBridge.HermesGatewayBridge;
        const first = yield* bridge.httpJson<{
          readonly ok: boolean;
          readonly ticket: string;
          readonly echoBody: unknown;
        }>({
          method: "POST",
          path: "/api/profiles/list",
          body: { includeDisabled: true },
        });
        const second = yield* bridge.httpJson<{
          readonly ok: boolean;
          readonly ticket: string;
        }>({
          method: "GET",
          path: "/api/profiles/registry",
          purpose: "native-profile-registry",
          profileId: "secondary",
        });
        return { first, second };
      }).pipe(
        Effect.provide(
          makeBridgeLayer(mock.hermesHome, {
            HTTP_PROXY: "http://127.0.0.1:1",
            HTTPS_PROXY: "http://127.0.0.1:1",
          }),
        ),
      );

      expect(responses.first.ok).toBe(true);
      expect(responses.second.ok).toBe(true);
      expect(responses.first.ticket).not.toBe(responses.second.ticket);
      expect(responses.first.echoBody).toEqual({ includeDisabled: true });

      expect(mock.httpRequests).toHaveLength(2);
      expect("origin" in mock.httpRequests[0]!.headers).toBe(false);
      expect("origin" in mock.httpRequests[1]!.headers).toBe(false);
      expect(mock.httpRequests[0]?.headers["x-hermes-gateway-ticket"]).toBe(responses.first.ticket);
      expect(mock.httpRequests[1]?.headers["x-hermes-gateway-ticket"]).toBe(
        responses.second.ticket,
      );

      const httpTicketRequests = mock.controlRequests.filter(
        (req) => req.verb === "session-ticket" && req.params?.purpose !== "interactive",
      );
      expect(httpTicketRequests).toContainEqual({
        protocol: 1,
        verb: "session-ticket",
        params: {
          profile_id: "primary",
          instance_id: mock.instanceId,
          purpose: "native-http",
        },
      });
      expect(httpTicketRequests).toContainEqual({
        protocol: 1,
        verb: "session-ticket",
        params: {
          profile_id: "secondary",
          instance_id: mock.instanceId,
          purpose: "native-profile-registry",
        },
      });
    }),
  );

  it.effect("returns status offline cleanly when the control socket is missing", () =>
    Effect.gen(function* () {
      const missingDir = yield* makeTempShortDir;
      const missingHome = NodePath.join(missingDir, "no-hermes-here");

      const result = yield* Effect.gen(function* () {
        const bridge = yield* HermesGatewayBridge.HermesGatewayBridge;
        const status = yield* bridge.getStatus();
        const wsExit = yield* Effect.exit(bridge.wsRpc("ping"));
        const httpExit = yield* Effect.exit(
          bridge.httpJson({ method: "GET", path: "/api/health" }),
        );
        return { status, wsExit, httpExit };
      }).pipe(Effect.provide(makeBridgeLayer(missingHome)));

      expect(result.status).toBe("offline");
      expect(Exit.isFailure(result.wsExit)).toBe(true);
      if (Exit.isFailure(result.wsExit)) {
        expect(Option.getOrUndefined(Exit.findErrorOption(result.wsExit))?.code).toBe("offline");
      }
      expect(Exit.isFailure(result.httpExit)).toBe(true);
      if (Exit.isFailure(result.httpExit)) {
        expect(Option.getOrUndefined(Exit.findErrorOption(result.httpExit))?.code).toBe("offline");
      }
    }),
  );

  it("computes 1s -> 2s -> 5s -> 15s reconnect backoff without skipping 1s", () => {
    expect([1, 2, 3, 4, 5].map(HermesGatewayBridge.reconnectDelayForAttempt)).toEqual([
      Duration.seconds(1),
      Duration.seconds(2),
      Duration.seconds(5),
      Duration.seconds(15),
      Duration.seconds(15),
    ]);
  });

  it.effect("normalizes object-shaped identify.served_profiles entries", () =>
    Effect.gen(function* () {
      const mock = yield* startMockGateway({
        servedProfiles: [{ profile_id: "main-obj", home: "/home/user/.hermes" }],
      });

      const response = yield* Effect.gen(function* () {
        const bridge = yield* HermesGatewayBridge.HermesGatewayBridge;
        return yield* bridge.httpJson<{ readonly ok: boolean }>({
          method: "GET",
          path: "/api/status",
        });
      }).pipe(Effect.provide(makeBridgeLayer(mock.hermesHome)));

      expect(response.ok).toBe(true);
      const ticketRequests = mock.controlRequests.filter((r) => r.verb === "session-ticket");
      expect(ticketRequests[0]?.params?.profile_id).toBe("main-obj");
    }),
  );

  it.effect("rejects non-loopback api_origin values before connecting or minting tickets", () =>
    Effect.gen(function* () {
      const mock = yield* startMockGateway({ overrideApiOrigin: "http://example.com:8080" });
      const result = yield* Effect.gen(function* () {
        const bridge = yield* HermesGatewayBridge.HermesGatewayBridge;
        const wsExit = yield* Effect.exit(bridge.wsRpc("ping"));
        const httpExit = yield* Effect.exit(
          bridge.httpJson({ method: "GET", path: "/api/health" }),
        );
        return { wsExit, httpExit };
      }).pipe(Effect.provide(makeBridgeLayer(mock.hermesHome)));

      expect(Exit.isFailure(result.wsExit)).toBe(true);
      if (Exit.isFailure(result.wsExit)) {
        expect(Option.getOrUndefined(Exit.findErrorOption(result.wsExit))?.code).toBe("protocol");
      }
      expect(Exit.isFailure(result.httpExit)).toBe(true);
      if (Exit.isFailure(result.httpExit)) {
        expect(Option.getOrUndefined(Exit.findErrorOption(result.httpExit))?.code).toBe("protocol");
      }
      expect(mock.controlRequests.filter((r) => r.verb === "session-ticket")).toHaveLength(0);
    }),
  );

  it.effect("does not retry without via when session-ticket fails with an unrelated error", () =>
    Effect.gen(function* () {
      const mock = yield* startMockGateway({
        rejectViaOnce: true,
        viaErrorMessage: "PermissionError: invalid bootstrap parameters (custom)",
      });
      // Control check: exact prefix matches -> retry works; unrelated message -> no retry
      const unrelated = yield* startMockGateway({
        rejectViaOnce: true,
        viaErrorMessage: "PermissionError: denied",
      });

      const unrelatedExit = yield* Effect.gen(function* () {
        const bridge = yield* HermesGatewayBridge.HermesGatewayBridge;
        return yield* Effect.exit(bridge.wsRpc("ping"));
      }).pipe(Effect.provide(makeBridgeLayer(unrelated.hermesHome)));

      expect(Exit.isFailure(unrelatedExit)).toBe(true);
      expect(unrelated.controlRequests.filter((r) => r.verb === "session-ticket")).toHaveLength(1);

      const prefixed = yield* Effect.gen(function* () {
        const bridge = yield* HermesGatewayBridge.HermesGatewayBridge;
        return yield* bridge.wsRpc<{ readonly method: string }>("ping");
      }).pipe(Effect.provide(makeBridgeLayer(mock.hermesHome)));
      expect(prefixed.method).toBe("ping");
      expect(mock.controlRequests.filter((r) => r.verb === "session-ticket")).toHaveLength(2);
    }),
  );

  it.effect(
    "invalidates cachedIdentity and re-identifies once after gateway restart or HTTP 401",
    () =>
      Effect.gen(function* () {
        const restarted = yield* startMockGateway({ rejectStaleTicketInstance: true });
        yield* Effect.gen(function* () {
          const bridge = yield* HermesGatewayBridge.HermesGatewayBridge;
          const first = yield* bridge.httpJson<{ readonly ok: boolean }>({
            method: "GET",
            path: "/api/status",
          });
          expect(first.ok).toBe(true);

          restarted.simulateRestart("gw-test-instance-2");
          const second = yield* bridge.httpJson<{ readonly ok: boolean }>({
            method: "GET",
            path: "/api/status",
          });
          expect(second.ok).toBe(true);
        }).pipe(Effect.provide(makeBridgeLayer(restarted.hermesHome)));

        const identifyCount = restarted.controlRequests.filter((r) => r.verb === "identify").length;
        expect(identifyCount).toBeGreaterThanOrEqual(2);
        const ticketInstanceIds = restarted.controlRequests
          .filter((r) => r.verb === "session-ticket")
          .map((r) => r.params?.instance_id);
        expect(ticketInstanceIds).toContain("gw-test-instance-2");

        const unauthorized = yield* startMockGateway();
        yield* Effect.gen(function* () {
          const bridge = yield* HermesGatewayBridge.HermesGatewayBridge;
          const first = yield* bridge.httpJson<{ readonly ok: boolean }>({
            method: "GET",
            path: "/api/status",
          });
          expect(first.ok).toBe(true);

          unauthorized.rejectNextHttpStatus(401);
          const second = yield* bridge.httpJson<{ readonly ok: boolean }>({
            method: "GET",
            path: "/api/status",
          });
          expect(second.ok).toBe(true);
        }).pipe(Effect.provide(makeBridgeLayer(unauthorized.hermesHome)));
        expect(unauthorized.httpRequests).toHaveLength(3);
      }),
  );

  it.effect(
    "matches path-based served_profiles for secondary profile tickets and invokes serve-profile when missing",
    () =>
      Effect.gen(function* () {
        const mock = yield* startMockGateway({
          servedProfiles: [
            { profile_id: "/tmp/hermes", home: "/tmp/hermes" },
            {
              profile_id: "/tmp/hermes/profiles/researcher",
              home: "/tmp/hermes/profiles/researcher",
            },
          ],
        });

        yield* Effect.gen(function* () {
          const bridge = yield* HermesGatewayBridge.HermesGatewayBridge;
          yield* bridge.httpJson({
            method: "GET",
            path: "/api/delegation/routing",
            profileId: "researcher",
          });
          yield* bridge.httpJson({
            method: "GET",
            path: "/api/delegation/routing",
            profileId: "coder",
          });
        }).pipe(Effect.provide(makeBridgeLayer(mock.hermesHome)));

        const ticketProfiles = mock.controlRequests
          .filter((req) => req.verb === "session-ticket" && req.params?.purpose === "native-http")
          .map((req) => req.params?.profile_id);
        expect(ticketProfiles).toContain("/tmp/hermes/profiles/researcher");
        expect(ticketProfiles).toContain(NodePath.join(mock.hermesHome, "profiles", "coder"));
        expect(
          mock.controlRequests.some(
            (req) => req.verb === "serve-profile" && req.params?.name === "coder",
          ),
        ).toBe(true);
      }),
  );

  it.effect("fails with protocol error when WebSocket does not echo hermes-gateway-v1", () =>
    Effect.gen(function* () {
      const mock = yield* startMockGateway({
        overrideSelectedSubprotocol: (protocols) =>
          [...protocols].find((p) => p !== "hermes-gateway-v1") ?? false,
      });
      const exit = yield* Effect.gen(function* () {
        const bridge = yield* HermesGatewayBridge.HermesGatewayBridge;
        return yield* Effect.exit(bridge.wsRpc("ping"));
      }).pipe(Effect.provide(makeBridgeLayer(mock.hermesHome)));
      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) {
        expect(String(exit.cause)).toContain("Expected WebSocket subprotocol 'hermes-gateway-v1'");
      }
    }),
  );
});
