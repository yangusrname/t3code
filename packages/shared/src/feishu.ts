import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

const FEISHU_HTTP_STAGE_TIMEOUT = "10 seconds";
export const DEFAULT_FEISHU_BASE_URL = "https://open.feishu.cn";

const FEISHU_TOKEN_EXPIRED_CODES = new Set([99991661, 99991663, 99991664, 99991668, 99991671]);
const SAFE_APP_THREAD_PATH_RE = /^\/threads\/[A-Za-z0-9._~:%-]+\/[A-Za-z0-9._~:%-]+$/;

export const FeishuReceiveIdType = Schema.Literals(["open_id", "chat_id", "user_id"]);
export type FeishuReceiveIdType = typeof FeishuReceiveIdType.Type;

export const FeishuDeliveryMode = Schema.Literals(["offline_only", "always"]);
export type FeishuDeliveryMode = typeof FeishuDeliveryMode.Type;

export const FeishuBotConfig = Schema.Struct({
  appId: Schema.NonEmptyString,
  appSecret: Schema.NonEmptyString,
  receiveIdType: FeishuReceiveIdType,
  receiveId: Schema.NonEmptyString,
  baseUrl: Schema.String,
  externalBaseUrl: Schema.NullOr(Schema.String),
  deliveryMode: FeishuDeliveryMode,
});
export type FeishuBotConfig = typeof FeishuBotConfig.Type;

const encodeJson = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

const decodeTenantTokenResponse = Schema.decodeUnknownEffect(
  Schema.Struct({
    code: Schema.Number,
    msg: Schema.optional(Schema.String),
    tenant_access_token: Schema.optional(Schema.String),
    expire: Schema.optional(Schema.Number),
  }),
);

const decodeMessageResponse = Schema.decodeUnknownEffect(
  Schema.Struct({
    code: Schema.Number,
    msg: Schema.optional(Schema.String),
  }),
);

export type FeishuCardTone = "green" | "orange" | "red" | "blue";

export class FeishuTransportError extends Schema.TaggedError<FeishuTransportError>()(
  "FeishuTransportError",
  {
    operation: Schema.Literals(["configuration", "authorize", "send"]),
    status: Schema.NullOr(Schema.Number),
    code: Schema.NullOr(Schema.Number),
    detail: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message() {
    return this.detail;
  }
}

export function normalizeHttpBaseUrl(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (parsed.search || parsed.hash) return null;
  return parsed.toString().replace(/\/+$/, "");
}

export function normalizeFeishuBaseUrl(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined || raw.trim().length === 0) {
    return DEFAULT_FEISHU_BASE_URL;
  }
  return normalizeHttpBaseUrl(raw);
}

export function sanitizeAppThreadPath(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!SAFE_APP_THREAD_PATH_RE.test(trimmed)) return null;
  const [, , rawEnv, rawThread] = trimmed.split("/");
  if (!rawEnv || !rawThread) return null;
  try {
    const envId = decodeURIComponent(rawEnv);
    const threadId = decodeURIComponent(rawThread);
    if (!envId || !threadId) return null;
    return `/threads/${encodeURIComponent(envId)}/${encodeURIComponent(threadId)}`;
  } catch {
    return null;
  }
}

function truncateText(raw: string, maxChars: number): string {
  const chars = Array.from(raw.trim());
  if (chars.length <= maxChars) return chars.join("");
  return `${chars
    .slice(0, maxChars - 1)
    .join("")
    .trimEnd()}…`;
}

export interface FeishuAlertCardInput {
  readonly title: string;
  readonly message: string;
  readonly tone?: FeishuCardTone | undefined;
  readonly externalBaseUrl?: string | null | undefined;
  readonly appPath?: string | null | undefined;
  readonly buttonLabel?: string | undefined;
}

export function buildFeishuAlertCard(input: FeishuAlertCardInput): Record<string, unknown> {
  const title = truncateText(input.title || "T3 Code", 120);
  const message = truncateText(input.message || "", 1200);
  const template = input.tone ?? "blue";
  const safePath = sanitizeAppThreadPath(input.appPath);
  const safeBase = normalizeHttpBaseUrl(input.externalBaseUrl);

  const elements: Array<Record<string, unknown>> = [
    {
      tag: "div",
      text: {
        tag: "lark_md",
        content: message || " ",
      },
    },
  ];

  if (safeBase !== null && safePath !== null) {
    const appBridgeUrl = `${safeBase}/open/app?path=${encodeURIComponent(safePath)}`;
    const webUrl = `${safeBase}${safePath}`;
    elements.push({
      tag: "action",
      actions: [
        {
          tag: "button",
          text: {
            tag: "plain_text",
            content: input.buttonLabel ?? "打开会话",
          },
          type: "primary",
          multi_url: {
            url: appBridgeUrl,
            android_url: appBridgeUrl,
            ios_url: appBridgeUrl,
            pc_url: webUrl,
          },
        },
      ],
    });
  }

  return {
    config: { wide_screen_mode: true },
    header: {
      title: {
        tag: "plain_text",
        content: title,
      },
      template,
    },
    elements,
  };
}

export const fetchFeishuTenantAccessToken = Effect.fn("feishu.fetchTenantAccessToken")(function* (
  config: Pick<FeishuBotConfig, "appId" | "appSecret" | "baseUrl">,
  client: HttpClient.HttpClient,
) {
  const baseUrl = normalizeFeishuBaseUrl(config.baseUrl);
  if (baseUrl === null) {
    return yield* new FeishuTransportError({
      operation: "configuration",
      status: null,
      code: null,
      detail: "Invalid Feishu API base URL. Expected http:// or https:// URL.",
    });
  }
  const response = yield* HttpClientRequest.post(
    `${baseUrl}/open-apis/auth/v3/tenant_access_token/internal`,
  ).pipe(
    HttpClientRequest.bodyJson({
      app_id: config.appId,
      app_secret: config.appSecret,
    }),
    Effect.flatMap(client.execute),
    Effect.timeout(FEISHU_HTTP_STAGE_TIMEOUT),
    Effect.mapError(
      (cause) =>
        new FeishuTransportError({
          operation: "authorize",
          status: null,
          code: null,
          detail: "Failed to request Feishu tenant_access_token.",
          cause,
        }),
    ),
  );
  const body = yield* response.json.pipe(
    Effect.timeout(FEISHU_HTTP_STAGE_TIMEOUT),
    Effect.flatMap(decodeTenantTokenResponse),
    Effect.mapError(
      (cause) =>
        new FeishuTransportError({
          operation: "authorize",
          status: response.status,
          code: null,
          detail: `Invalid Feishu token response (HTTP ${response.status}).`,
          cause,
        }),
    ),
  );
  if (response.status !== 200 || body.code !== 0 || !body.tenant_access_token) {
    return yield* new FeishuTransportError({
      operation: "authorize",
      status: response.status,
      code: body.code,
      detail: `Feishu auth failed (code ${body.code}): ${body.msg ?? "unknown error"}`,
    });
  }
  return {
    token: body.tenant_access_token,
    expiresInSeconds:
      typeof body.expire === "number" && Number.isFinite(body.expire) && body.expire > 0
        ? body.expire
        : 7200,
  };
});

export const sendFeishuCardMessage = Effect.fn("feishu.sendCardMessage")(function* (input: {
  readonly config: Pick<FeishuBotConfig, "baseUrl" | "receiveIdType" | "receiveId">;
  readonly accessToken: string;
  readonly client: HttpClient.HttpClient;
  readonly card: Record<string, unknown>;
}) {
  const baseUrl = normalizeFeishuBaseUrl(input.config.baseUrl);
  if (baseUrl === null) {
    return yield* new FeishuTransportError({
      operation: "configuration",
      status: null,
      code: null,
      detail: "Invalid Feishu API base URL. Expected http:// or https:// URL.",
    });
  }
  const encodedCard = yield* encodeJson(input.card).pipe(
    Effect.mapError(
      (cause) =>
        new FeishuTransportError({
          operation: "send",
          status: null,
          code: null,
          detail: "Failed to serialize Feishu interactive card payload.",
          cause,
        }),
    ),
  );
  const url = `${baseUrl}/open-apis/im/v1/messages?receive_id_type=${encodeURIComponent(input.config.receiveIdType)}`;
  const response = yield* HttpClientRequest.post(url).pipe(
    HttpClientRequest.bearerToken(input.accessToken),
    HttpClientRequest.bodyJson({
      receive_id: input.config.receiveId,
      msg_type: "interactive",
      content: encodedCard,
    }),
    Effect.flatMap(input.client.execute),
    Effect.timeout(FEISHU_HTTP_STAGE_TIMEOUT),
    Effect.mapError(
      (cause) =>
        new FeishuTransportError({
          operation: "send",
          status: null,
          code: null,
          detail: "Failed to send Feishu interactive card message.",
          cause,
        }),
    ),
  );
  if (response.status === 401) {
    return { ok: false, tokenExpired: true } as const;
  }
  const body = yield* response.json.pipe(
    Effect.timeout(FEISHU_HTTP_STAGE_TIMEOUT),
    Effect.flatMap(decodeMessageResponse),
    Effect.mapError(
      (cause) =>
        new FeishuTransportError({
          operation: "send",
          status: response.status,
          code: null,
          detail: `Invalid Feishu message response (HTTP ${response.status}).`,
          cause,
        }),
    ),
  );
  if (response.status >= 200 && response.status < 300 && body.code === 0) {
    return { ok: true, tokenExpired: false } as const;
  }
  if (FEISHU_TOKEN_EXPIRED_CODES.has(body.code)) {
    return { ok: false, tokenExpired: true } as const;
  }
  return yield* new FeishuTransportError({
    operation: "send",
    status: response.status,
    code: body.code,
    detail: `Feishu send failed (code ${body.code}): ${body.msg ?? "unknown error"}`,
  });
});
