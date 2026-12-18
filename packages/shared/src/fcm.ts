import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

const FCM_HTTP_STAGE_TIMEOUT = "10 seconds";

export const FcmServiceAccount = Schema.Struct({
  project_id: Schema.NonEmptyString,
  client_email: Schema.NonEmptyString,
  private_key: Schema.NonEmptyString,
});
export type FcmServiceAccount = typeof FcmServiceAccount.Type;

export const decodeFcmServiceAccountJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(FcmServiceAccount),
);

const decodeAccessToken = Schema.decodeUnknownEffect(
  Schema.Struct({ access_token: Schema.NonEmptyString }),
);
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeFcmError = Schema.decodeUnknownOption(
  Schema.Struct({
    error: Schema.Struct({
      status: Schema.optional(Schema.String),
      details: Schema.optional(
        Schema.Array(
          Schema.Struct({
            "@type": Schema.optional(Schema.String),
            errorCode: Schema.optional(Schema.String),
          }),
        ),
      ),
    }),
  }),
);

export class FcmTransportError extends Schema.TaggedError<FcmTransportError>()(
  "FcmTransportError",
  {
    operation: Schema.Literals(["configuration", "sign", "authorize", "send"]),
    status: Schema.NullOr(Schema.Number),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message() {
    return `FCM ${this.operation} failed${this.status === null ? "" : ` (${this.status})`}.`;
  }
}

function base64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

/** Keep Unicode and escaping within FCM's 4 KB data payload budget. */
export function fitFcmData(input: Readonly<Record<string, string>>): Record<string, string> {
  const data = { ...input };
  const encoder = new TextEncoder();
  const textKeys = Object.keys(data).filter(
    (key) =>
      key === "message" ||
      key === "title" ||
      key.endsWith("_body") ||
      key.endsWith("_title") ||
      key.startsWith("activity_line_"),
  );
  while (encoder.encode(JSON.stringify(data)).length > 3800) {
    const key = textKeys.sort(
      (a, b) => encoder.encode(data[b]!).length - encoder.encode(data[a]!).length,
    )[0];
    if (!key) break;
    const characters = Array.from(data[key]!);
    if (characters.length <= 16) {
      textKeys.splice(textKeys.indexOf(key), 1);
      continue;
    }
    data[key] = `${characters
      .slice(0, Math.floor(characters.length * 0.8))
      .join("")
      .trimEnd()}…`;
  }
  return data;
}

export const signFcmAssertion = Effect.fn("fcm.signAssertion")(function* (input: {
  readonly privateKey: string;
  readonly clientEmail: string;
  readonly issuedAt: number;
}) {
  return yield* Effect.tryPromise({
    try: async () => {
      const encoder = new TextEncoder();
      const header = base64Url(encoder.encode(encodeJson({ alg: "RS256", typ: "JWT" })));
      const claims = base64Url(
        encoder.encode(
          encodeJson({
            iss: input.clientEmail,
            scope: "https://www.googleapis.com/auth/firebase.messaging",
            aud: "https://oauth2.googleapis.com/token",
            iat: input.issuedAt,
            exp: input.issuedAt + 3600,
          }),
        ),
      );
      const pem = input.privateKey.replace(/-----[^-]+-----|\s/g, "");
      const key = await globalThis.crypto.subtle.importKey(
        "pkcs8",
        Uint8Array.from(atob(pem), (c) => c.charCodeAt(0)),
        { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
        false,
        ["sign"],
      );
      const signature = await globalThis.crypto.subtle.sign(
        "RSASSA-PKCS1-v1_5",
        key,
        encoder.encode(`${header}.${claims}`),
      );
      return `${header}.${claims}.${base64Url(new Uint8Array(signature))}`;
    },
    catch: (cause) => new FcmTransportError({ operation: "sign", status: null, cause }),
  });
});

export const fetchFcmAccessToken = Effect.fn("fcm.fetchAccessToken")(function* (
  account: FcmServiceAccount,
  client: HttpClient.HttpClient,
) {
  const now = yield* DateTime.now;
  const assertion = yield* signFcmAssertion({
    privateKey: account.private_key,
    clientEmail: account.client_email,
    issuedAt: Math.floor(now.epochMilliseconds / 1000),
  });
  const response = yield* client
    .execute(
      HttpClientRequest.post("https://oauth2.googleapis.com/token").pipe(
        HttpClientRequest.bodyUrlParams({
          grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
          assertion,
        }),
      ),
    )
    .pipe(
      Effect.timeout(FCM_HTTP_STAGE_TIMEOUT),
      Effect.mapError(
        (cause) => new FcmTransportError({ operation: "authorize", status: null, cause }),
      ),
    );
  if (response.status !== 200) {
    return yield* new FcmTransportError({ operation: "authorize", status: response.status });
  }
  return yield* response.json.pipe(
    Effect.timeout(FCM_HTTP_STAGE_TIMEOUT),
    Effect.flatMap(decodeAccessToken),
    Effect.map((body) => body.access_token),
    Effect.mapError(
      (cause) => new FcmTransportError({ operation: "authorize", status: response.status, cause }),
    ),
  );
});

export const sendFcmMessage = Effect.fn("fcm.sendMessage")(function* (input: {
  readonly account: FcmServiceAccount;
  readonly accessToken: string;
  readonly client: HttpClient.HttpClient;
  readonly token: string;
  readonly packageName: string | null;
  readonly data: Readonly<Record<string, string>>;
  readonly collapseKey?: string | null;
  readonly ttlSeconds?: number;
}) {
  const fittedData = fitFcmData(input.data);
  if (new TextEncoder().encode(encodeJson(fittedData)).length > 4096) {
    return yield* new FcmTransportError({ operation: "send", status: null });
  }
  const response = yield* HttpClientRequest.post(
    `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(input.account.project_id)}/messages:send`,
  ).pipe(
    HttpClientRequest.bearerToken(input.accessToken),
    HttpClientRequest.bodyJson({
      message: {
        token: input.token,
        data: fittedData,
        android: {
          priority: "HIGH",
          ttl: `${input.ttlSeconds ?? 300}s`,
          ...(input.collapseKey ? { collapse_key: input.collapseKey } : {}),
          ...(input.packageName ? { restricted_package_name: input.packageName } : {}),
        },
      },
    }),
    Effect.flatMap(input.client.execute),
    Effect.timeout(FCM_HTTP_STAGE_TIMEOUT),
    Effect.mapError((cause) => new FcmTransportError({ operation: "send", status: null, cause })),
  );
  if (response.status >= 200 && response.status < 300) {
    return { unregistered: false, unauthorized: false } as const;
  }
  if (response.status === 401) {
    return { unregistered: false, unauthorized: true } as const;
  }
  const body = yield* response.json.pipe(
    Effect.timeout(FCM_HTTP_STAGE_TIMEOUT),
    Effect.mapError(
      (cause) => new FcmTransportError({ operation: "send", status: response.status, cause }),
    ),
  );
  const decoded = decodeFcmError(body);
  const unregistered =
    Option.isSome(decoded) &&
    decoded.value.error.details?.some(
      (detail) =>
        detail["@type"] === "type.googleapis.com/google.firebase.fcm.v1.FcmError" &&
        detail.errorCode === "UNREGISTERED",
    ) === true;
  if (unregistered) {
    return { unregistered: true, unauthorized: false } as const;
  }
  return yield* new FcmTransportError({ operation: "send", status: response.status });
});
