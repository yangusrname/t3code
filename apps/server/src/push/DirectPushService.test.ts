import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpRouter from "effect/http/HttpRouter";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ServerHttp from "../http.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as DirectPushService from "./DirectPushService.ts";

interface RecordedRequest {
  readonly url: string;
  readonly authorization: string | undefined;
  readonly body: unknown;
}

const makeInMemorySecretStore = () => {
  const store = new Map<string, Uint8Array>();
  return {
    store,
    layer: Layer.succeed(
      ServerSecretStore.ServerSecretStore,
      ServerSecretStore.ServerSecretStore.of({
        get: (name) => Effect.succeed(Option.fromUndefinedOr(store.get(name))),
        set: (name, value) =>
          Effect.sync(() => {
            store.set(name, Uint8Array.from(value));
          }),
        create: (name, value) =>
          Effect.sync(() => {
            store.set(name, Uint8Array.from(value));
          }),
        getOrCreateRandom: () => Effect.die("unused"),
        remove: (name) =>
          Effect.sync(() => {
            store.delete(name);
          }),
      }),
    ),
  };
};

const makeTestLayer = (
  handler: (request: RecordedRequest) => { readonly status?: number; readonly json: unknown },
  options?: { readonly quietPushWhileActive?: boolean },
) => {
  const requests: RecordedRequest[] = [];
  const secretStore = makeInMemorySecretStore();
  const httpClient = HttpClient.make((request, url) =>
    Effect.sync(() => {
      const body =
        request.body._tag === "Uint8Array"
          ? JSON.parse(new TextDecoder().decode(request.body.body))
          : null;
      const recorded: RecordedRequest = {
        url: url.href,
        authorization: request.headers.authorization,
        body,
      };
      requests.push(recorded);
      const reply = handler(recorded);
      return HttpClientResponse.fromWeb(
        request,
        new Response(JSON.stringify(reply.json), {
          status: reply.status ?? 200,
          headers: { "content-type": "application/json" },
        }),
      );
    }),
  );

  const serverConfigLayer = ServerConfig.layerTest(process.cwd(), {
    prefix: "direct-push-test-",
  });

  const envLayer = Layer.succeed(ServerEnvironment.ServerEnvironment, {
    getEnvironmentId: Effect.succeed(EnvironmentId.make("env-1")),
  } as unknown as ServerEnvironment.ServerEnvironment["Service"]);

  const settingsLayer = Layer.succeed(ServerSettings.ServerSettingsService, {
    getSettings: Effect.succeed({
      personalAgent: {
        quietPushWhileActive: options?.quietPushWhileActive ?? false,
        threadId: null,
        projectId: null,
        displayName: "Hermes",
      },
    }),
  } as unknown as ServerSettings.ServerSettingsService["Service"]);

  const threadsLayer = Layer.succeed(ThreadManagement.ThreadManagementService, {
    getThreadSnapshot: () => Effect.fail("unused"),
    streamDomainEvents: Stream.empty,
  } as unknown as ThreadManagement.ThreadManagementService["Service"]);

  const deps = Layer.mergeAll(
    NodeCrypto.layerSecureRandom,
    serverConfigLayer,
    secretStore.layer,
    envLayer,
    settingsLayer,
    threadsLayer,
    Layer.succeed(HttpClient.HttpClient, httpClient),
    Layer.succeed(HostProcess.Environment, {}),
  ).pipe(Layer.provideMerge(NodeServices.layer));

  return {
    requests,
    secretStore,
    layer: DirectPushService.layer.pipe(Layer.provide(deps)),
  };
};

describe("DirectPushService Feishu integration", () => {
  it.effect(
    "persists Feishu config without leaking appSecret, preserves secret on same appId update, clears on disable, and rejects invalid URLs",
    () =>
      Effect.gen(function* () {
        const harness = makeTestLayer(() => ({ json: { code: 0 } }));
        yield* Effect.gen(function* () {
          const push = yield* DirectPushService.DirectPushService;

          const initial = yield* push.setFeishuConfig({
            enabled: true,
            appId: "cli_app_1",
            appSecret: "super-secret-value",
            receiveIdType: "chat_id",
            receiveId: "oc_chat_1",
            baseUrl: "https://open.feishu.cn/",
            externalBaseUrl: "https://t3.example.com/",
            deliveryMode: "offline_only",
          });
          expect(initial.feishu).toEqual({
            configured: true,
            appId: "cli_app_1",
            hasAppSecret: true,
            receiveIdType: "chat_id",
            receiveId: "oc_chat_1",
            baseUrl: "https://open.feishu.cn",
            externalBaseUrl: "https://t3.example.com",
            deliveryMode: "offline_only",
          });
          expect(JSON.stringify(initial)).not.toContain("super-secret-value");

          // Update without appSecret for same appId preserves stored secret.
          const updated = yield* push.setFeishuConfig({
            enabled: true,
            appId: "cli_app_1",
            receiveIdType: "open_id",
            receiveId: "ou_user_2",
            deliveryMode: "always",
          });
          expect(updated.feishu.configured).toBe(true);
          expect(updated.feishu.hasAppSecret).toBe(true);
          expect(updated.feishu.receiveId).toBe("ou_user_2");
          expect(updated.feishu.deliveryMode).toBe("always");
          const storedRaw = harness.secretStore.store.get("direct-push-feishu-config.json");
          expect(storedRaw).toBeDefined();
          expect(new TextDecoder().decode(storedRaw)).toContain("super-secret-value");

          // Changing appId without providing a new secret fails.
          const missingSecretExit = yield* push
            .setFeishuConfig({
              enabled: true,
              appId: "cli_app_2",
              receiveId: "ou_user_2",
            })
            .pipe(Effect.exit);
          expect(missingSecretExit._tag).toBe("Failure");

          // Reject invalid baseUrl and externalBaseUrl.
          const badBaseUrlExit = yield* push
            .setFeishuConfig({
              enabled: true,
              appId: "cli_app_1",
              receiveId: "ou_user_2",
              baseUrl: "ftp://invalid.example.com",
            })
            .pipe(Effect.exit);
          expect(badBaseUrlExit._tag).toBe("Failure");

          const badExternalUrlExit = yield* push
            .setFeishuConfig({
              enabled: true,
              appId: "cli_app_1",
              receiveId: "ou_user_2",
              externalBaseUrl: "javascript:alert(1)",
            })
            .pipe(Effect.exit);
          expect(badExternalUrlExit._tag).toBe("Failure");

          // Disable removes stored secret and resets status.
          const disabled = yield* push.setFeishuConfig({ enabled: false });
          expect(disabled.feishu.configured).toBe(false);
          expect(disabled.feishu.hasAppSecret).toBe(false);
          expect(harness.secretStore.store.has("direct-push-feishu-config.json")).toBe(false);
        }).pipe(Effect.provide(harness.layer));
      }),
  );

  it.effect(
    "skips Feishu in offline_only mode while mobile is online and delivers after last stream closes",
    () =>
      Effect.gen(function* () {
        const harness = makeTestLayer((request) => {
          if (request.url.includes("/tenant_access_token/")) {
            return { json: { code: 0, tenant_access_token: "tok-1", expire: 7200 } };
          }
          return { json: { code: 0 } };
        });

        yield* Effect.gen(function* () {
          const push = yield* DirectPushService.DirectPushService;
          yield* push.setFeishuConfig({
            enabled: true,
            appId: "cli_app",
            appSecret: "sec_1",
            receiveIdType: "open_id",
            receiveId: "ou_123",
            externalBaseUrl: "https://t3.example.com",
            deliveryMode: "offline_only",
          });

          yield* push.registerOnlineMobile("phone-1");
          yield* push.registerOnlineMobile("phone-1");
          expect((yield* push.getStatus()).onlineMobileCount).toBe(1);

          const skipped = yield* push.sendAlert({
            title: "Build Done",
            message: "All green.",
            threadId: ThreadId.make("thread-1"),
            tone: "green",
          });
          expect(skipped).toEqual({ sent: 0, pruned: 0 });
          expect(harness.requests).toHaveLength(0);

          // First unregister leaves refcount at 1.
          yield* push.unregisterOnlineMobile("phone-1");
          expect((yield* push.getStatus()).onlineMobileCount).toBe(1);
          const stillSkipped = yield* push.sendAlert({
            title: "Build Done",
            message: "Still online.",
            tone: "green",
          });
          expect(stillSkipped).toEqual({ sent: 0, pruned: 0 });

          // Second unregister drops device offline.
          yield* push.unregisterOnlineMobile("phone-1");
          expect((yield* push.getStatus()).onlineMobileCount).toBe(0);

          const delivered = yield* push.sendAlert({
            title: "Build Done",
            message: "Now offline.",
            threadId: ThreadId.make("thread-1"),
            tone: "green",
          });
          expect(delivered).toEqual({ sent: 1, pruned: 0 });
          expect(harness.requests).toHaveLength(2);
          const sendReq = harness.requests[1]!;
          expect(sendReq.url).toContain("/open-apis/im/v1/messages?receive_id_type=open_id");
          expect(sendReq.authorization).toBe("Bearer tok-1");
          const body = sendReq.body as { content: string };
          expect(body.content).toContain("https://t3.example.com/open/app?path=");
          expect(body.content).toContain("green");
        }).pipe(Effect.provide(harness.layer));
      }),
  );

  it.effect("delivers Feishu alerts while mobile is online when deliveryMode is always", () =>
    Effect.gen(function* () {
      const harness = makeTestLayer((request) => {
        if (request.url.includes("/tenant_access_token/")) {
          return { json: { code: 0, tenant_access_token: "tok-always", expire: 7200 } };
        }
        return { json: { code: 0 } };
      });

      yield* Effect.gen(function* () {
        const push = yield* DirectPushService.DirectPushService;
        yield* push.setFeishuConfig({
          enabled: true,
          appId: "cli_app",
          appSecret: "sec_always",
          receiveIdType: "chat_id",
          receiveId: "oc_always",
          deliveryMode: "always",
        });
        yield* push.registerOnlineMobile("phone-online");
        expect((yield* push.getStatus()).onlineMobileCount).toBe(1);

        const result = yield* push.sendAlert({
          title: "Urgent",
          message: "Approval required.",
          priority: "urgent",
          tone: "orange",
        });
        expect(result).toEqual({ sent: 1, pruned: 0 });
        expect(harness.requests).toHaveLength(2);
      }).pipe(Effect.provide(harness.layer));
    }),
  );

  it.effect(
    "sendFeishuTest bypasses offline_only and desktop quiet mode and retries once after token-expired error code",
    () =>
      Effect.gen(function* () {
        let tokenCount = 0;
        let sendCount = 0;
        const harness = makeTestLayer(
          (request) => {
            if (request.url.includes("/tenant_access_token/")) {
              tokenCount += 1;
              return {
                json: { code: 0, tenant_access_token: `tok-${tokenCount}`, expire: 7200 },
              };
            }
            sendCount += 1;
            if (sendCount === 1) {
              return { json: { code: 99991663, msg: "token expired" } };
            }
            return { json: { code: 0 } };
          },
          { quietPushWhileActive: true },
        );

        yield* Effect.gen(function* () {
          const push = yield* DirectPushService.DirectPushService;
          yield* push.setFeishuConfig({
            enabled: true,
            appId: "cli_app",
            appSecret: "sec_retry",
            receiveIdType: "open_id",
            receiveId: "ou_test",
            deliveryMode: "offline_only",
          });
          yield* push.registerOnlineMobile("phone-online");
          yield* push.recordDesktopActivity();

          const result = yield* push.sendFeishuTest();
          expect(result).toEqual({ sent: 1, pruned: 0 });
          expect(tokenCount).toBe(2);
          expect(sendCount).toBe(2);
          const sendReqs = harness.requests.filter((r) => r.url.includes("/im/v1/messages"));
          expect(sendReqs[0]?.authorization).toBe("Bearer tok-1");
          expect(sendReqs[1]?.authorization).toBe("Bearer tok-2");
          const body = sendReqs[1]?.body as { content: string };
          expect(body.content).toContain("飞书机器人应用推送已连接成功。");
        }).pipe(Effect.provide(harness.layer));
      }),
  );
});

describe("layerOpenAppRoute", () => {
  const serveOpenApp = () =>
    Effect.acquireRelease(
      Effect.sync(() =>
        HttpRouter.toWebHandler(
          ServerHttp.layerOpenAppRoute.pipe(Layer.provide(NodeServices.layer)),
          { disableLogger: true },
        ),
      ),
      ({ dispose }) => Effect.promise(() => dispose()),
    ).pipe(
      Effect.map(
        ({ handler }) =>
          (query: string) =>
            Effect.promise(() => handler(new Request(`http://127.0.0.1:3773/open/app${query}`))),
      ),
    );

  it.effect("returns 200 HTML with safe t3nitro:// launch link for valid thread paths", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const request = yield* serveOpenApp();
        const response = yield* request("?path=%2Fthreads%2Fenv-1%2Fthread-42");
        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toContain("text/html");
        expect(response.headers.get("content-security-policy")).toBe("frame-ancestors 'none'");
        expect(response.headers.get("x-frame-options")).toBe("DENY");
        expect(response.headers.get("x-content-type-options")).toBe("nosniff");
        expect(response.headers.get("cache-control")).toBe("no-store");

        const html = yield* Effect.promise(() => response.text());
        expect(html).toContain('href="t3nitro://threads/env-1/thread-42"');
        expect(html).toContain('href="/threads/env-1/thread-42"');
        expect(html).toContain('window.location.replace("t3nitro://threads/env-1/thread-42")');
        expect(html).toContain("打开 T3 App");
        expect(html).toContain("在浏览器打开");
      }),
    ),
  );

  it.effect("rejects missing, non-thread, and malicious paths with 400", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const request = yield* serveOpenApp();
        for (const badQuery of [
          "",
          "?path=//evil.com",
          "?path=/settings",
          "?path=javascript:alert(1)",
          "?path=%2Fthreads%2Fonly-env",
        ]) {
          const response = yield* request(badQuery);
          expect(response.status).toBe(400);
        }
      }),
    ),
  );
});
