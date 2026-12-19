// oxlint-disable-next-line effecttsgo/node-builtin-import -- Effect's Digest is effectful; this resolves the dev token synchronously at startup.
import * as NodeCrypto from "node:crypto";
import { AuthSessionId } from "@t3tools/contracts";
import * as Mac from "effect/crypto/Mac";
import * as DateTime from "effect/DateTime";
import * as Redacted from "effect/Redacted";

import type { ServerConfig } from "../config.ts";

export const REUSABLE_DEV_SESSION_PREFIX = "dev-auth-";
export const PERSONAL_AUTH_SESSION_PREFIX = "personal-auth-";
// The database schema requires an expiry for a configured token with no normal session TTL.
export const REUSABLE_DEV_SESSION_EXPIRES_AT = DateTime.makeUnsafe("9999-12-31T23:59:59.999Z");

export interface StaticEnvironmentAuth {
  readonly credential: string;
  readonly sessionId: AuthSessionId;
  readonly cookieName: string;
  readonly subject: "personal-static-token" | "reusable-dev-token";
  readonly label: "Personal auth token" | "Reusable dev token";
  readonly matches: (credential: string) => boolean;
}

function buildStaticAuth(
  token: Redacted.Redacted<string>,
  options: {
    readonly prefix: string;
    readonly cookiePrefix: string;
    readonly subject: StaticEnvironmentAuth["subject"];
    readonly label: StaticEnvironmentAuth["label"];
  },
): StaticEnvironmentAuth | undefined {
  const raw = Redacted.value(token);
  if (raw.length === 0) {
    return undefined;
  }
  const hash = NodeCrypto.createHash("sha256").update(raw).digest();
  const tokenId = hash.toString("hex");
  return {
    credential: raw,
    sessionId: AuthSessionId.make(`${options.prefix}${tokenId}`),
    cookieName: `${options.cookiePrefix}${tokenId}`,
    subject: options.subject,
    label: options.label,
    matches: (credential: string) =>
      Mac.timingSafeEqual(hash, NodeCrypto.createHash("sha256").update(credential).digest()),
  };
}

export function resolveReusableDevAuth(
  config: Pick<ServerConfig["Service"], "mode" | "devUrl" | "devAuthToken">,
): StaticEnvironmentAuth | undefined {
  if (config.mode !== "web" || config.devUrl === undefined || config.devAuthToken === undefined) {
    return undefined;
  }
  return buildStaticAuth(config.devAuthToken, {
    prefix: REUSABLE_DEV_SESSION_PREFIX,
    cookiePrefix: "t3_dev_session_",
    subject: "reusable-dev-token",
    label: "Reusable dev token",
  });
}

export function resolveStaticEnvironmentAuth(
  config: Pick<ServerConfig["Service"], "mode" | "devUrl" | "devAuthToken" | "personalAuthToken">,
): StaticEnvironmentAuth | undefined {
  if (config.personalAuthToken !== undefined) {
    const personal = buildStaticAuth(config.personalAuthToken, {
      prefix: PERSONAL_AUTH_SESSION_PREFIX,
      cookiePrefix: "t3_personal_session_",
      subject: "personal-static-token",
      label: "Personal auth token",
    });
    if (personal !== undefined) {
      return personal;
    }
  }
  return resolveReusableDevAuth(config);
}
