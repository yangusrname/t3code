import { assert, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import { afterEach, vi } from "vite-plus/test";

import { makeCloudCliOAuthConfig } from "./publicConfig.ts";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

const provideEnv = (env: Readonly<Record<string, string>>) =>
  Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env })));

it.effect("derives direct Clerk OAuth endpoints from statically injected public config", () =>
  Effect.gen(function* () {
    const config = yield* makeCloudCliOAuthConfig({
      clerkPublishableKeyFallback: "pk_test_Y2xlcmsuZXhhbXBsZS50ZXN0JA==",
      clerkCliOAuthClientIdFallback: "oauth_client_embedded",
    }).pipe(provideEnv({}));

    assert.deepEqual(config, {
      tokenEndpoint: "https://clerk.example.test/oauth/token",
      deviceAuthorizationEndpoint: "https://clerk.example.test/oauth/device_authorization",
      clientId: "oauth_client_embedded",
      loopbackPort: 34338,
      redirectUri: "http://127.0.0.1:34338/callback",
      scopes: ["openid", "profile", "email", "offline_access"],
    });
  }),
);

it("requires explicit T3CODE_ENABLE_OFFICIAL_CLOUD=true for hasCloudPublicConfig", async () => {
  vi.stubEnv("T3CODE_RELAY_URL", "https://relay.example.test");
  vi.stubEnv("T3CODE_CLERK_PUBLISHABLE_KEY", "pk_test_Y2xlcmsuZXhhbXBsZS50ZXN0JA==");
  vi.stubEnv("T3CODE_CLERK_CLI_OAUTH_CLIENT_ID", "oauth_client_embedded");

  vi.resetModules();
  const disabled = await import("./hasCloudPublicConfig.ts");
  assert.equal(disabled.hasCloudPublicConfig, false);

  vi.stubEnv("T3CODE_ENABLE_OFFICIAL_CLOUD", "true");
  vi.resetModules();
  const enabled = await import("./hasCloudPublicConfig.ts");
  assert.equal(enabled.hasCloudPublicConfig, true);
});
