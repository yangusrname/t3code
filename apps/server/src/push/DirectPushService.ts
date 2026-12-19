import {
  DEFAULT_DIRECT_PUSH_FEISHU_STATUS,
  type DirectPushDeviceRegistrationInput,
  type DirectPushDeviceUnregisterInput,
  DirectPushError,
  type DirectPushFeishuStatus,
  type DirectPushSendTestResult,
  type DirectPushSetFeishuConfigInput,
  type DirectPushSetServiceAccountInput,
  type DirectPushStatus,
  type OrchestrationV2DomainEvent,
  type ThreadId,
} from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import {
  decodeFcmServiceAccountJson,
  type FcmServiceAccount,
  fetchFcmAccessToken,
  sendFcmMessage,
} from "@t3tools/shared/fcm";
import {
  buildFeishuAlertCard,
  FeishuBotConfig,
  type FeishuCardTone,
  FeishuTransportError,
  fetchFeishuTenantAccessToken,
  normalizeFeishuBaseUrl,
  normalizeHttpBaseUrl,
  sanitizeAppThreadPath,
  sendFeishuCardMessage,
} from "@t3tools/shared/feishu";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";

const SERVICE_ACCOUNT_SECRET_NAME = "direct-push-fcm-service-account.json";
const FEISHU_CONFIG_SECRET_NAME = "direct-push-feishu-config.json";
const DEVICES_FILENAME = "direct-push-devices.json";
const TOKEN_CACHE_TTL_MS = 50 * 60 * 1000;
const DESKTOP_ACTIVE_WINDOW_MS = 60_000;

const StoredPushDevice = Schema.Struct({
  deviceId: Schema.String,
  platform: Schema.Literals(["android", "ios"]),
  pushToken: Schema.String,
  packageName: Schema.NullOr(Schema.String),
  appVersion: Schema.NullOr(Schema.String),
  label: Schema.NullOr(Schema.String),
  ongoingEnabled: Schema.Boolean,
  updatedAt: Schema.String,
});
type StoredPushDevice = typeof StoredPushDevice.Type;

const StoredPushDevicesFile = Schema.Struct({
  devices: Schema.Array(StoredPushDevice),
});
const decodeDevicesFile = Schema.decodeUnknownOption(Schema.fromJsonString(StoredPushDevicesFile));
const encodeDevicesFile = Schema.encodeSync(Schema.fromJsonString(StoredPushDevicesFile));
const decodeFeishuConfig = Schema.decodeUnknownOption(Schema.fromJsonString(FeishuBotConfig));
const encodeFeishuConfig = Schema.encodeSync(Schema.fromJsonString(FeishuBotConfig));

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export interface DirectPushAlertInput {
  readonly title: string;
  readonly message: string;
  readonly threadId?: ThreadId | null;
  readonly deepLink?: string | null;
  readonly collapseKey?: string | null;
  readonly priority?: "routine" | "urgent" | undefined;
  readonly tone?: FeishuCardTone | undefined;
}

export class DirectPushService extends Context.Service<
  DirectPushService,
  {
    readonly registerDevice: (
      input: DirectPushDeviceRegistrationInput,
    ) => Effect.Effect<DirectPushStatus, DirectPushError>;
    readonly unregisterDevice: (
      input: DirectPushDeviceUnregisterInput,
    ) => Effect.Effect<DirectPushStatus, DirectPushError>;
    readonly getStatus: () => Effect.Effect<DirectPushStatus, DirectPushError>;
    readonly setServiceAccount: (
      input: DirectPushSetServiceAccountInput,
    ) => Effect.Effect<DirectPushStatus, DirectPushError>;
    readonly setFeishuConfig: (
      input: DirectPushSetFeishuConfigInput,
    ) => Effect.Effect<DirectPushStatus, DirectPushError>;
    readonly sendTest: () => Effect.Effect<DirectPushSendTestResult, DirectPushError>;
    readonly sendFeishuTest: () => Effect.Effect<DirectPushSendTestResult, DirectPushError>;
    readonly sendAlert: (
      input: DirectPushAlertInput,
    ) => Effect.Effect<{ readonly sent: number; readonly pruned: number }>;
    readonly wakeDevice: (input: {
      readonly deviceId: string;
      readonly requestId: string;
    }) => Effect.Effect<boolean>;
    readonly registerOnlineMobile: (deviceId: string) => Effect.Effect<void>;
    readonly unregisterOnlineMobile: (deviceId: string) => Effect.Effect<void>;
    readonly recordDesktopActivity: () => Effect.Effect<void>;
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
  }
>()("t3/push/DirectPushService") {}

interface CachedAccessToken {
  readonly clientEmail: string;
  readonly token: string;
  readonly expiresAtMs: number;
}

interface CachedFeishuToken {
  readonly key: string;
  readonly token: string;
  readonly expiresAtMs: number;
}

function feishuTokenCacheKey(
  config: Pick<FeishuBotConfig, "baseUrl" | "appId" | "appSecret">,
): string {
  return JSON.stringify([config.baseUrl, config.appId, config.appSecret]);
}

function summarizeText(raw: string, maxChars = 180): string {
  const collapsed = raw.replace(/\s+/g, " ").trim();
  if (collapsed.length <= maxChars) return collapsed;
  return `${collapsed.slice(0, maxChars - 1).trimEnd()}…`;
}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const serverEnvironment = yield* ServerEnvironment.ServerEnvironment;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const httpClient = yield* HttpClient.HttpClient;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const env = yield* HostProcess.Environment;

  const devicesPath = path.join(config.stateDir, DEVICES_FILENAME);
  const devicesLock = Semaphore.makeUnsafe(1);
  const tokenCacheRef = yield* Ref.make<CachedAccessToken | null>(null);
  const feishuTokenCacheRef = yield* Ref.make<CachedFeishuToken | null>(null);
  const lastDesktopActiveAtRef = yield* Ref.make<number | null>(null);
  const onlineMobiles = new Map<string, number>();
  const notifiedTerminalRuns = new Set<string>();
  const notifiedPendingRequests = new Set<string>();

  const isDesktopActiveRecently = Effect.fnUntraced(function* () {
    const lastActiveMs = yield* Ref.get(lastDesktopActiveAtRef);
    if (lastActiveMs === null) return false;
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    return nowMs - lastActiveMs <= DESKTOP_ACTIVE_WINDOW_MS;
  });

  const readDevicesUnlocked = Effect.fnUntraced(function* () {
    const exists = yield* fs.exists(devicesPath).pipe(Effect.orElseSucceed(() => false));
    if (!exists) return [] as ReadonlyArray<StoredPushDevice>;
    const raw = yield* fs.readFileString(devicesPath).pipe(Effect.orElseSucceed(() => ""));
    const decoded = decodeDevicesFile(raw);
    return Option.isSome(decoded) ? decoded.value.devices : ([] as ReadonlyArray<StoredPushDevice>);
  });

  const writeDevicesUnlocked = Effect.fnUntraced(function* (
    devices: ReadonlyArray<StoredPushDevice>,
  ) {
    yield* fs.makeDirectory(config.stateDir, { recursive: true }).pipe(
      Effect.mapError(
        (cause) =>
          new DirectPushError({
            operation: "storage",
            detail: "Failed to prepare direct push storage directory.",
            cause,
          }),
      ),
    );
    yield* writeFileStringAtomically({
      filePath: devicesPath,
      contents: encodeDevicesFile({ devices }),
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.mapError(
        (cause) =>
          new DirectPushError({
            operation: "storage",
            detail: "Failed to persist registered push devices.",
            cause,
          }),
      ),
    );
  });

  const loadServiceAccount = Effect.fn("DirectPushService.loadServiceAccount")(function* () {
    const stored = yield* secrets
      .get(SERVICE_ACCOUNT_SECRET_NAME)
      .pipe(Effect.orElseSucceed(Option.none));
    if (Option.isSome(stored)) {
      const decoded = decodeFcmServiceAccountJson(textDecoder.decode(stored.value));
      if (Option.isSome(decoded)) return decoded;
    }

    const envJson = env.T3_DIRECT_FCM_SERVICE_ACCOUNT_JSON?.trim();
    if (envJson) {
      const decoded = decodeFcmServiceAccountJson(envJson);
      if (Option.isSome(decoded)) return decoded;
    }

    const envPath = env.T3_DIRECT_FCM_SERVICE_ACCOUNT_PATH?.trim();
    if (envPath) {
      const fileContent = yield* fs.readFileString(envPath).pipe(Effect.orElseSucceed(() => ""));
      if (fileContent) {
        const decoded = decodeFcmServiceAccountJson(fileContent);
        if (Option.isSome(decoded)) return decoded;
      }
    }

    return Option.none<FcmServiceAccount>();
  });

  const loadFeishuConfig = Effect.fn("DirectPushService.loadFeishuConfig")(function* () {
    const stored = yield* secrets
      .get(FEISHU_CONFIG_SECRET_NAME)
      .pipe(Effect.orElseSucceed(Option.none));
    if (Option.isNone(stored)) return Option.none<FeishuBotConfig>();
    return decodeFeishuConfig(textDecoder.decode(stored.value));
  });

  const getFeishuAccessToken = Effect.fn("DirectPushService.getFeishuAccessToken")(function* (
    feishuConfig: FeishuBotConfig,
  ) {
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    const cacheKey = feishuTokenCacheKey(feishuConfig);
    const cached = yield* Ref.get(feishuTokenCacheRef);
    if (cached !== null && cached.key === cacheKey && cached.expiresAtMs > nowMs) {
      return cached.token;
    }
    const fetched = yield* fetchFeishuTenantAccessToken(feishuConfig, httpClient);
    yield* Ref.set(feishuTokenCacheRef, {
      key: cacheKey,
      token: fetched.token,
      expiresAtMs: nowMs + Math.max(60, fetched.expiresInSeconds - 300) * 1000,
    });
    return fetched.token;
  });

  const deliverFeishuCard = Effect.fn("DirectPushService.deliverFeishuCard")(function* (input: {
    readonly config: FeishuBotConfig;
    readonly title: string;
    readonly message: string;
    readonly tone?: FeishuCardTone | undefined;
    readonly appPath?: string | null | undefined;
  }) {
    const card = buildFeishuAlertCard({
      title: input.title,
      message: input.message,
      tone: input.tone,
      externalBaseUrl: input.config.externalBaseUrl,
      appPath: input.appPath,
    });
    let token = yield* getFeishuAccessToken(input.config);
    let outcome = yield* sendFeishuCardMessage({
      config: input.config,
      accessToken: token,
      client: httpClient,
      card,
    });
    if (outcome.tokenExpired) {
      yield* Ref.set(feishuTokenCacheRef, null);
      token = yield* getFeishuAccessToken(input.config);
      outcome = yield* sendFeishuCardMessage({
        config: input.config,
        accessToken: token,
        client: httpClient,
        card,
      });
    }
    if (!outcome.ok) {
      return yield* new FeishuTransportError({
        operation: "send",
        status: null,
        code: null,
        detail: "Feishu rejected the message after refreshing tenant_access_token.",
      });
    }
  });

  const getAccessToken = Effect.fn("DirectPushService.getAccessToken")(function* (
    account: FcmServiceAccount,
  ) {
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    const cached = yield* Ref.get(tokenCacheRef);
    if (
      cached !== null &&
      cached.clientEmail === account.client_email &&
      cached.expiresAtMs > nowMs
    ) {
      return cached.token;
    }
    const token = yield* fetchFcmAccessToken(account, httpClient);
    yield* Ref.set(tokenCacheRef, {
      clientEmail: account.client_email,
      token,
      expiresAtMs: nowMs + TOKEN_CACHE_TTL_MS,
    });
    return token;
  });

  const sendToDevices = Effect.fn("DirectPushService.sendToDevices")(function* (input: {
    readonly devices: ReadonlyArray<StoredPushDevice>;
    readonly data: Readonly<Record<string, string>>;
    readonly collapseKey?: string | null;
  }) {
    const accountOption = yield* loadServiceAccount();
    if (Option.isNone(accountOption)) {
      return { sent: 0, pruned: 0 };
    }
    const account = accountOption.value;
    const androidDevices = input.devices.filter((device) => device.platform === "android");
    if (androidDevices.length === 0) {
      return { sent: 0, pruned: 0 };
    }

    let sent = 0;
    const unregisteredIds = new Set<string>();

    for (const device of androidDevices) {
      const attempt = yield* Effect.gen(function* () {
        let token = yield* getAccessToken(account);
        let outcome = yield* sendFcmMessage({
          account,
          accessToken: token,
          client: httpClient,
          token: device.pushToken,
          packageName: device.packageName,
          data: input.data,
          ...(input.collapseKey !== undefined ? { collapseKey: input.collapseKey } : {}),
        });
        if (outcome.unauthorized) {
          yield* Ref.set(tokenCacheRef, null);
          token = yield* getAccessToken(account);
          outcome = yield* sendFcmMessage({
            account,
            accessToken: token,
            client: httpClient,
            token: device.pushToken,
            packageName: device.packageName,
            data: input.data,
            ...(input.collapseKey !== undefined ? { collapseKey: input.collapseKey } : {}),
          });
        }
        return outcome;
      }).pipe(
        Effect.catch((error) =>
          Effect.logWarning("direct FCM push delivery failed", {
            deviceId: device.deviceId,
            error: error.message,
          }).pipe(Effect.as({ unregistered: false, unauthorized: true } as const)),
        ),
      );
      if (attempt.unregistered) {
        unregisteredIds.add(device.deviceId);
      } else if (!attempt.unauthorized) {
        sent += 1;
      }
    }

    if (unregisteredIds.size > 0) {
      yield* devicesLock.withPermits(1)(
        Effect.gen(function* () {
          const current = yield* readDevicesUnlocked();
          const remaining = current.filter((device) => !unregisteredIds.has(device.deviceId));
          if (remaining.length !== current.length) {
            yield* writeDevicesUnlocked(remaining).pipe(Effect.ignore);
          }
        }),
      );
    }

    return { sent, pruned: unregisteredIds.size };
  });

  const buildStatus = Effect.fnUntraced(function* () {
    const [accountOption, feishuOption, devices, settings, desktopActiveRecently] =
      yield* Effect.all([
        loadServiceAccount(),
        loadFeishuConfig(),
        devicesLock.withPermits(1)(readDevicesUnlocked()),
        serverSettings.getSettings.pipe(Effect.orElseSucceed(() => null)),
        isDesktopActiveRecently(),
      ]);
    const feishu: DirectPushFeishuStatus = Option.isSome(feishuOption)
      ? {
          configured: true,
          appId: feishuOption.value.appId,
          hasAppSecret: true,
          receiveIdType: feishuOption.value.receiveIdType,
          receiveId: feishuOption.value.receiveId,
          baseUrl: feishuOption.value.baseUrl,
          externalBaseUrl: feishuOption.value.externalBaseUrl,
          deliveryMode: feishuOption.value.deliveryMode,
        }
      : DEFAULT_DIRECT_PUSH_FEISHU_STATUS;
    return {
      configured: Option.isSome(accountOption),
      projectId: Option.isSome(accountOption) ? accountOption.value.project_id : null,
      deviceCount: devices.length,
      onlineMobileCount: onlineMobiles.size,
      quietWhileActive: settings?.personalAgent.quietPushWhileActive ?? true,
      desktopActiveRecently,
      devices: devices.map((device) => ({
        deviceId: device.deviceId,
        platform: device.platform,
        label: device.label,
        appVersion: device.appVersion,
        updatedAt: device.updatedAt,
      })),
      feishu,
    } satisfies DirectPushStatus;
  });

  const registerDevice: DirectPushService["Service"]["registerDevice"] = Effect.fn(
    "DirectPushService.registerDevice",
  )(function* (input) {
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    yield* devicesLock.withPermits(1)(
      Effect.gen(function* () {
        const current = yield* readDevicesUnlocked();
        const nextEntry: StoredPushDevice = {
          deviceId: input.deviceId,
          platform: input.platform,
          pushToken: input.pushToken,
          packageName: input.packageName ?? null,
          appVersion: input.appVersion ?? null,
          label: input.label ?? null,
          ongoingEnabled: input.ongoingEnabled ?? true,
          updatedAt: nowIso,
        };
        const next = [...current.filter((device) => device.deviceId !== input.deviceId), nextEntry];
        yield* writeDevicesUnlocked(next);
      }),
    );
    return yield* buildStatus();
  });

  const unregisterDevice: DirectPushService["Service"]["unregisterDevice"] = Effect.fn(
    "DirectPushService.unregisterDevice",
  )(function* (input) {
    yield* devicesLock.withPermits(1)(
      Effect.gen(function* () {
        const current = yield* readDevicesUnlocked();
        const next = current.filter((device) => device.deviceId !== input.deviceId);
        if (next.length !== current.length) {
          yield* writeDevicesUnlocked(next);
        }
      }),
    );
    return yield* buildStatus();
  });

  const getStatus: DirectPushService["Service"]["getStatus"] = Effect.fn(
    "DirectPushService.getStatus",
  )(function* () {
    return yield* buildStatus();
  });

  const setServiceAccount: DirectPushService["Service"]["setServiceAccount"] = Effect.fn(
    "DirectPushService.setServiceAccount",
  )(function* (input) {
    yield* Ref.set(tokenCacheRef, null);
    if (input.serviceAccountJson === null || input.serviceAccountJson.trim().length === 0) {
      yield* secrets.remove(SERVICE_ACCOUNT_SECRET_NAME).pipe(
        Effect.mapError(
          (cause) =>
            new DirectPushError({
              operation: "config",
              detail: "Failed to remove Firebase service account secret.",
              cause,
            }),
        ),
      );
      return yield* buildStatus();
    }
    const decoded = decodeFcmServiceAccountJson(input.serviceAccountJson);
    if (Option.isNone(decoded)) {
      return yield* new DirectPushError({
        operation: "config",
        detail:
          "Invalid Firebase service account JSON. Expected project_id, client_email, and private_key.",
      });
    }
    yield* secrets
      .set(SERVICE_ACCOUNT_SECRET_NAME, textEncoder.encode(input.serviceAccountJson))
      .pipe(
        Effect.mapError(
          (cause) =>
            new DirectPushError({
              operation: "config",
              detail: "Failed to persist Firebase service account secret.",
              cause,
            }),
        ),
      );
    return yield* buildStatus();
  });

  const setFeishuConfig: DirectPushService["Service"]["setFeishuConfig"] = Effect.fn(
    "DirectPushService.setFeishuConfig",
  )(function* (input) {
    yield* Ref.set(feishuTokenCacheRef, null);
    if (!input.enabled) {
      yield* secrets.remove(FEISHU_CONFIG_SECRET_NAME).pipe(
        Effect.mapError(
          (cause) =>
            new DirectPushError({
              operation: "config",
              detail: "Failed to remove Feishu bot configuration.",
              cause,
            }),
        ),
      );
      return yield* buildStatus();
    }

    const existing = yield* loadFeishuConfig();
    const appId = input.appId?.trim() ?? "";
    if (appId.length === 0) {
      return yield* new DirectPushError({
        operation: "config",
        detail: "Feishu App ID is required.",
      });
    }
    const receiveId = input.receiveId?.trim() ?? "";
    if (receiveId.length === 0) {
      return yield* new DirectPushError({
        operation: "config",
        detail: "Feishu receive ID is required.",
      });
    }
    const baseUrl = normalizeFeishuBaseUrl(input.baseUrl);
    if (baseUrl === null) {
      return yield* new DirectPushError({
        operation: "config",
        detail:
          "Invalid Feishu API base URL. Expected an http:// or https:// URL without query or hash.",
      });
    }
    const rawExternalBaseUrl = input.externalBaseUrl?.trim() ?? "";
    const externalBaseUrl =
      rawExternalBaseUrl.length === 0 ? null : normalizeHttpBaseUrl(rawExternalBaseUrl);
    if (rawExternalBaseUrl.length > 0 && externalBaseUrl === null) {
      return yield* new DirectPushError({
        operation: "config",
        detail:
          "Invalid external base URL. Expected an http:// or https:// URL without query or hash.",
      });
    }

    const providedSecret = input.appSecret?.trim() ?? "";
    const preservedSecret =
      Option.isSome(existing) && existing.value.appId === appId ? existing.value.appSecret : null;
    const appSecret = providedSecret.length > 0 ? providedSecret : (preservedSecret ?? "");
    if (appSecret.length === 0) {
      return yield* new DirectPushError({
        operation: "config",
        detail: "Feishu App Secret is required.",
      });
    }

    const nextConfig: FeishuBotConfig = {
      appId,
      appSecret,
      receiveIdType:
        input.receiveIdType ?? (Option.isSome(existing) ? existing.value.receiveIdType : "open_id"),
      receiveId,
      baseUrl,
      externalBaseUrl,
      deliveryMode:
        input.deliveryMode ??
        (Option.isSome(existing) ? existing.value.deliveryMode : "offline_only"),
    };
    yield* secrets
      .set(FEISHU_CONFIG_SECRET_NAME, textEncoder.encode(encodeFeishuConfig(nextConfig)))
      .pipe(
        Effect.mapError(
          (cause) =>
            new DirectPushError({
              operation: "config",
              detail: "Failed to persist Feishu bot configuration.",
              cause,
            }),
        ),
      );
    return yield* buildStatus();
  });

  const sendAlert: DirectPushService["Service"]["sendAlert"] = Effect.fn(
    "DirectPushService.sendAlert",
  )(function* (input) {
    if ((input.priority ?? "routine") === "routine") {
      const [settings, activeRecently] = yield* Effect.all([
        serverSettings.getSettings.pipe(Effect.orElseSucceed(() => null)),
        isDesktopActiveRecently(),
      ]);
      if (settings?.personalAgent.quietPushWhileActive === true && activeRecently) {
        return { sent: 0, pruned: 0 };
      }
    }
    const [devices, feishuOption] = yield* Effect.all([
      devicesLock.withPermits(1)(readDevicesUnlocked()),
      loadFeishuConfig(),
    ]);
    const shouldSendFeishu =
      Option.isSome(feishuOption) &&
      (feishuOption.value.deliveryMode === "always" || onlineMobiles.size === 0);
    if (devices.length === 0 && !shouldSendFeishu) {
      return { sent: 0, pruned: 0 };
    }

    const environmentId = yield* serverEnvironment.getEnvironmentId;
    const appPath = input.threadId
      ? sanitizeAppThreadPath(
          `/threads/${encodeURIComponent(environmentId)}/${encodeURIComponent(input.threadId)}`,
        )
      : null;
    const deepLink = input.deepLink ?? (appPath ? `t3nitro://${appPath.slice(1)}` : null);

    let fcmOutcome = { sent: 0, pruned: 0 };
    if (devices.length > 0) {
      const data: Record<string, string> = {
        title: input.title,
        message: input.message,
        environmentId,
        ...(input.threadId ? { threadId: input.threadId } : {}),
        ...(deepLink ? { deepLink } : {}),
      };
      fcmOutcome = yield* sendToDevices({
        devices,
        data,
        ...(input.collapseKey !== undefined ? { collapseKey: input.collapseKey } : {}),
      });
    }

    let feishuSent = 0;
    if (shouldSendFeishu && Option.isSome(feishuOption)) {
      feishuSent = yield* deliverFeishuCard({
        config: feishuOption.value,
        title: input.title,
        message: input.message,
        tone: input.tone,
        appPath,
      }).pipe(
        Effect.as(1),
        Effect.catch((error) =>
          Effect.logWarning("direct Feishu push delivery failed", {
            error: error.message,
          }).pipe(Effect.as(0)),
        ),
      );
    }

    return { sent: fcmOutcome.sent + feishuSent, pruned: fcmOutcome.pruned };
  });

  const sendTest: DirectPushService["Service"]["sendTest"] = Effect.fn(
    "DirectPushService.sendTest",
  )(function* () {
    const accountOption = yield* loadServiceAccount();
    if (Option.isNone(accountOption)) {
      return yield* new DirectPushError({
        operation: "config",
        detail: "Direct FCM push is not configured with a Firebase service account yet.",
      });
    }
    return yield* sendAlert({
      title: "T3 Code",
      message: "Direct FCM push notifications are connected.",
      priority: "urgent",
    });
  });

  const sendFeishuTest: DirectPushService["Service"]["sendFeishuTest"] = Effect.fn(
    "DirectPushService.sendFeishuTest",
  )(function* () {
    const feishuOption = yield* loadFeishuConfig();
    if (Option.isNone(feishuOption)) {
      return yield* new DirectPushError({
        operation: "config",
        detail: "Feishu bot push is not configured yet.",
      });
    }
    yield* deliverFeishuCard({
      config: feishuOption.value,
      title: "T3 Code",
      message: "飞书机器人应用推送已连接成功。",
      tone: "blue",
    }).pipe(
      Effect.mapError(
        (cause) =>
          new DirectPushError({
            operation: "send",
            detail: cause.message,
            cause,
          }),
      ),
    );
    return { sent: 1, pruned: 0 };
  });

  const registerOnlineMobile: DirectPushService["Service"]["registerOnlineMobile"] = (deviceId) =>
    Effect.sync(() => {
      onlineMobiles.set(deviceId, (onlineMobiles.get(deviceId) ?? 0) + 1);
    }).pipe(Effect.withSpan("DirectPushService.registerOnlineMobile"));

  const unregisterOnlineMobile: DirectPushService["Service"]["unregisterOnlineMobile"] = (
    deviceId,
  ) =>
    Effect.sync(() => {
      const current = onlineMobiles.get(deviceId) ?? 0;
      if (current <= 1) {
        onlineMobiles.delete(deviceId);
      } else {
        onlineMobiles.set(deviceId, current - 1);
      }
    }).pipe(Effect.withSpan("DirectPushService.unregisterOnlineMobile"));

  const recordDesktopActivity: DirectPushService["Service"]["recordDesktopActivity"] = Effect.fn(
    "DirectPushService.recordDesktopActivity",
  )(function* () {
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    yield* Ref.set(lastDesktopActiveAtRef, nowMs);
  });

  const wakeDevice: DirectPushService["Service"]["wakeDevice"] = Effect.fn(
    "DirectPushService.wakeDevice",
  )(function* (input) {
    const devices = yield* devicesLock.withPermits(1)(readDevicesUnlocked());
    const target = devices.filter((device) => device.deviceId === input.deviceId);
    if (target.length === 0) return false;
    const environmentId = yield* serverEnvironment.getEnvironmentId;
    const outcome = yield* sendToDevices({
      devices: target,
      data: {
        t3_kind: "device_wake",
        device_id: input.deviceId,
        request_id: input.requestId,
        environmentId,
      },
      collapseKey: `t3-device-wake:${input.deviceId}`,
    });
    return outcome.sent > 0;
  });

  const handleDomainEvent = Effect.fnUntraced(function* (event: OrchestrationV2DomainEvent) {
    if (event.type === "run.updated") {
      const run = event.payload;
      if (run.status !== "completed" && run.status !== "failed") return;
      if (notifiedTerminalRuns.has(run.id)) return;
      notifiedTerminalRuns.add(run.id);
      if (notifiedTerminalRuns.size > 500) {
        const oldest = notifiedTerminalRuns.values().next().value;
        if (oldest !== undefined) notifiedTerminalRuns.delete(oldest);
      }

      const settings = yield* serverSettings.getSettings.pipe(Effect.orElseSucceed(() => null));
      const snapshot = yield* threads.getThreadSnapshot(event.threadId).pipe(Effect.option);
      const thread = Option.isSome(snapshot) ? snapshot.value.projection.thread : null;
      const isPrimaryPersonal = settings?.personalAgent.threadId === event.threadId;
      const isPersonal =
        isPrimaryPersonal ||
        (settings?.personalAgent.projectId !== null &&
          settings?.personalAgent.projectId !== undefined &&
          thread?.projectId === settings.personalAgent.projectId);
      const displayName = settings?.personalAgent.displayName.trim() || "Hermes";
      const threadTitle = thread?.title?.trim() || null;
      const title = isPrimaryPersonal
        ? threadTitle && threadTitle !== displayName
          ? `${displayName} · ${threadTitle}`
          : displayName
        : threadTitle || "T3 Code";
      const message =
        run.status === "failed"
          ? summarizeText(
              threadTitle
                ? `Agent run failed in ${threadTitle}. Tap to inspect details.`
                : "Agent run failed. Tap to inspect details.",
            )
          : isPersonal
            ? threadTitle && !isPrimaryPersonal
              ? `New reply in ${threadTitle}.`
              : "New reply from your personal agent."
            : threadTitle
              ? `Finished turn in ${threadTitle}.`
              : "Agent finished its turn.";
      yield* sendAlert({
        title,
        message,
        threadId: event.threadId,
        priority: "routine",
        tone: run.status === "failed" ? "red" : "green",
      });
      return;
    }

    if (event.type === "runtime-request.updated") {
      const request = event.payload;
      if (request.status !== "pending") return;
      if (notifiedPendingRequests.has(request.id)) return;
      notifiedPendingRequests.add(request.id);
      if (notifiedPendingRequests.size > 500) {
        const oldest = notifiedPendingRequests.values().next().value;
        if (oldest !== undefined) notifiedPendingRequests.delete(oldest);
      }
      const snapshot = yield* threads.getThreadSnapshot(event.threadId).pipe(Effect.option);
      const threadTitle = Option.isSome(snapshot)
        ? snapshot.value.projection.thread.title
        : "T3 Code";
      const isApproval = request.kind !== "user_input";
      yield* sendAlert({
        title: `${threadTitle} · ${isApproval ? "Approval needed" : "Input needed"}`,
        message: isApproval
          ? `An agent in ${threadTitle} is waiting for your approval to continue.`
          : `An agent in ${threadTitle} asked a question and is waiting for your reply.`,
        threadId: event.threadId,
        priority: "urgent",
        tone: "orange",
      });
    }
  });

  const start: DirectPushService["Service"]["start"] = () =>
    forkParked(
      Stream.runForEach(threads.streamDomainEvents, (event) =>
        handleDomainEvent(event).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("direct push event handler skipped", {
              eventType: event.type,
              cause: String(cause),
            }),
          ),
        ),
      ),
    ).pipe(Effect.asVoid);

  return DirectPushService.of({
    registerDevice,
    unregisterDevice,
    getStatus,
    setServiceAccount,
    setFeishuConfig,
    sendTest,
    sendFeishuTest,
    sendAlert,
    wakeDevice,
    registerOnlineMobile,
    unregisterOnlineMobile,
    recordDesktopActivity,
    start,
  });
});

export const layer = Layer.effect(DirectPushService, make);
