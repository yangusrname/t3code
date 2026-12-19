import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import {
  buildFeishuAlertCard,
  DEFAULT_FEISHU_BASE_URL,
  fetchFeishuTenantAccessToken,
  normalizeFeishuBaseUrl,
  normalizeHttpBaseUrl,
  sanitizeAppThreadPath,
  sendFeishuCardMessage,
} from "./feishu.ts";

describe("feishu helpers", () => {
  it("normalizes base URLs and validates thread paths strictly", () => {
    expect(normalizeFeishuBaseUrl(undefined)).toBe(DEFAULT_FEISHU_BASE_URL);
    expect(normalizeFeishuBaseUrl("https://open.larksuite.com///")).toBe(
      "https://open.larksuite.com",
    );
    expect(normalizeHttpBaseUrl("http://100.64.0.10:9999/")).toBe("http://100.64.0.10:9999");
    expect(normalizeHttpBaseUrl("javascript:alert(1)")).toBeNull();
    expect(normalizeHttpBaseUrl("https://example.com?x=1")).toBeNull();

    expect(sanitizeAppThreadPath("/threads/env-1/thr-2")).toBe("/threads/env-1/thr-2");
    expect(sanitizeAppThreadPath("/settings")).toBeNull();
    expect(sanitizeAppThreadPath("//evil.com/threads/a/b")).toBeNull();
    expect(sanitizeAppThreadPath("/threads/env-1/thr-2?foo=bar")).toBeNull();
  });

  it("builds interactive cards using strictly http(s) multi_url buttons", () => {
    const card = buildFeishuAlertCard({
      title: "Hermes",
      message: "Task finished.",
      tone: "green",
      externalBaseUrl: "http://100.64.0.10:9999/",
      appPath: "/threads/env-1/thr-2",
    });
    expect(card.header).toEqual({
      title: { tag: "plain_text", content: "Hermes" },
      template: "green",
    });
    const elements = card.elements as Array<Record<string, unknown>>;
    expect(elements).toHaveLength(2);
    const actions = elements[1]!.actions as Array<Record<string, unknown>>;
    const multiUrl = actions[0]!.multi_url as Record<string, string>;
    expect(multiUrl.android_url).toBe(
      "http://100.64.0.10:9999/open/app?path=%2Fthreads%2Fenv-1%2Fthr-2",
    );
    expect(multiUrl.pc_url).toBe("http://100.64.0.10:9999/threads/env-1/thr-2");
    expect(multiUrl.url?.startsWith("http://")).toBe(true);

    const cardWithoutUrl = buildFeishuAlertCard({
      title: "Approval",
      message: "Needs approval",
      tone: "orange",
      appPath: "/threads/env-1/thr-2",
    });
    expect(cardWithoutUrl.elements as Array<unknown>).toHaveLength(1);
  });

  it.effect("fetches tenant access token and detects expired token error codes", () =>
    Effect.gen(function* () {
      let calls = 0;
      const client = HttpClient.make((request) =>
        Effect.sync(() => {
          calls += 1;
          if (request.url.includes("/auth/v3/tenant_access_token/internal")) {
            return HttpClientResponse.fromWeb(
              request,
              new Response(
                JSON.stringify({ code: 0, tenant_access_token: "t-abc", expire: 7200 }),
                { status: 200, headers: { "content-type": "application/json" } },
              ),
            );
          }
          if (calls === 2) {
            return HttpClientResponse.fromWeb(
              request,
              new Response(JSON.stringify({ code: 99991663, msg: "token expired" }), {
                status: 200,
                headers: { "content-type": "application/json" },
              }),
            );
          }
          return HttpClientResponse.fromWeb(
            request,
            new Response(JSON.stringify({ code: 0, msg: "success" }), {
              status: 200,
              headers: { "content-type": "application/json" },
            }),
          );
        }),
      );

      const tokenResult = yield* fetchFeishuTenantAccessToken(
        { appId: "cli_1", appSecret: "sec_1", baseUrl: DEFAULT_FEISHU_BASE_URL },
        client,
      );
      expect(tokenResult.token).toBe("t-abc");
      expect(tokenResult.expiresInSeconds).toBe(7200);

      const expired = yield* sendFeishuCardMessage({
        config: {
          baseUrl: DEFAULT_FEISHU_BASE_URL,
          receiveIdType: "open_id",
          receiveId: "ou_123",
        },
        accessToken: "t-abc",
        client,
        card: buildFeishuAlertCard({ title: "Test", message: "Body" }),
      });
      expect(expired).toEqual({ ok: false, tokenExpired: true });

      const ok = yield* sendFeishuCardMessage({
        config: {
          baseUrl: DEFAULT_FEISHU_BASE_URL,
          receiveIdType: "open_id",
          receiveId: "ou_123",
        },
        accessToken: "t-new",
        client,
        card: buildFeishuAlertCard({ title: "Test", message: "Body" }),
      });
      expect(ok).toEqual({ ok: true, tokenExpired: false });

      const badUrlExit = yield* Effect.exit(
        fetchFeishuTenantAccessToken(
          { appId: "cli_1", appSecret: "sec_1", baseUrl: "ftp://bad" },
          client,
        ),
      );
      expect(Exit.isFailure(badUrlExit)).toBe(true);
    }),
  );
});
