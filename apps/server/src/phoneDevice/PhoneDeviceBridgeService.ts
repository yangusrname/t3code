import {
  type PhoneDeviceAction,
  type PhoneDeviceCalendar,
  type PhoneDeviceCapability,
  PhoneDeviceError,
  type PhoneDeviceInvokeOutcome,
  type PhoneDeviceRegisterInput,
  type PhoneDeviceRequestEnvelope,
  type PhoneDeviceSubmitResultInput,
  type PhoneDeviceSummary,
} from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SecureRandom from "effect/crypto/SecureRandom";

import * as ServerConfig from "../config.ts";
import * as DirectPushService from "../push/DirectPushService.ts";

const DEVICES_FILENAME = "phone-devices.json";
const REQUEST_EXPIRY_MS = 5 * 60 * 1000;
const DEFAULT_WAIT_MS = 20_000;
const RESULT_RETENTION_MS = 30 * 60 * 1000;

const REQUIRED_CAPABILITY_BY_ACTION: Record<PhoneDeviceAction, PhoneDeviceCapability> = {
  "calendar.list": "calendar.read",
  "calendar.events": "calendar.read",
  "calendar.create": "calendar.write",
  "contacts.search": "contacts.read",
  "location.current": "location.read",
  "alarm.create": "alarms.manage",
  "timer.start": "alarms.manage",
};

const StoredPhoneDevice = Schema.Struct({
  deviceId: Schema.String,
  label: Schema.String,
  platform: Schema.Literals(["android", "ios"]),
  capabilities: Schema.Array(
    Schema.Literals([
      "calendar.read",
      "calendar.write",
      "contacts.read",
      "location.read",
      "alarms.manage",
    ]),
  ),
  calendars: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      accountName: Schema.optionalKey(Schema.String),
      readOnly: Schema.optionalKey(Schema.Boolean),
    }),
  ),
  lastSeenAt: Schema.String,
});
type StoredPhoneDevice = typeof StoredPhoneDevice.Type;

const StoredPhoneDevicesFile = Schema.Struct({
  devices: Schema.Array(StoredPhoneDevice),
});
const decodeStoredDevices = Schema.decodeUnknownOption(
  Schema.fromJsonString(StoredPhoneDevicesFile),
);
const encodeStoredDevices = Schema.encodeSync(Schema.fromJsonString(StoredPhoneDevicesFile));
const encodeUnknownJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

interface PendingRequestRecord {
  readonly envelope: PhoneDeviceRequestEnvelope;
  readonly expiresAtMs: number;
  readonly createdAtMs: number;
  readonly waiter: Deferred.Deferred<PhoneDeviceInvokeOutcome>;
  outcome: PhoneDeviceInvokeOutcome | null;
}

export class PhoneDeviceBridgeService extends Context.Service<
  PhoneDeviceBridgeService,
  {
    readonly register: (
      input: PhoneDeviceRegisterInput,
    ) => Effect.Effect<PhoneDeviceSummary, PhoneDeviceError>;
    readonly subscribeRequests: (
      deviceId: string,
    ) => Stream.Stream<PhoneDeviceRequestEnvelope, PhoneDeviceError>;
    readonly submitResult: (
      input: PhoneDeviceSubmitResultInput,
    ) => Effect.Effect<{ readonly accepted: boolean }, PhoneDeviceError>;
    readonly listDevices: () => Effect.Effect<ReadonlyArray<PhoneDeviceSummary>>;
    readonly invoke: (input: {
      readonly deviceId?: string | undefined;
      readonly action: PhoneDeviceAction;
      readonly args: Record<string, unknown>;
      readonly waitMs?: number | undefined;
    }) => Effect.Effect<PhoneDeviceInvokeOutcome, PhoneDeviceError>;
    readonly getRequestResult: (
      requestId: string,
    ) => Effect.Effect<PhoneDeviceInvokeOutcome, PhoneDeviceError>;
  }
>()("t3/phoneDevice/PhoneDeviceBridgeService") {}

function parseResultJson(raw: string | undefined): unknown {
  if (raw === undefined || raw.length === 0) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const directPush = yield* DirectPushService.DirectPushService;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;

  const devicesPath = path.join(config.stateDir, DEVICES_FILENAME);
  const devicesLock = Semaphore.makeUnsafe(1);
  const activeStreams = new Map<string, Set<Queue.Queue<PhoneDeviceRequestEnvelope>>>();
  const requests = new Map<string, PendingRequestRecord>();

  const pruneOldRequests = (nowMs: number) => {
    for (const [id, record] of requests.entries()) {
      if (record.outcome === null && record.expiresAtMs <= nowMs) {
        record.outcome = {
          status: "expired",
          requestId: record.envelope.requestId,
          deviceId: record.envelope.deviceId,
          error: "Timed out waiting for phone device response.",
        };
      }
      if (nowMs - record.createdAtMs > RESULT_RETENTION_MS) {
        requests.delete(id);
      }
    }
  };

  const readDevicesUnlocked = Effect.fnUntraced(function* () {
    const exists = yield* fs.exists(devicesPath).pipe(Effect.orElseSucceed(() => false));
    if (!exists) return [] as ReadonlyArray<StoredPhoneDevice>;
    const raw = yield* fs.readFileString(devicesPath).pipe(Effect.orElseSucceed(() => ""));
    const decoded = decodeStoredDevices(raw);
    return Option.isSome(decoded)
      ? decoded.value.devices
      : ([] as ReadonlyArray<StoredPhoneDevice>);
  });

  const writeDevicesUnlocked = Effect.fnUntraced(function* (
    devices: ReadonlyArray<StoredPhoneDevice>,
  ) {
    yield* fs.makeDirectory(config.stateDir, { recursive: true }).pipe(
      Effect.mapError(
        (cause) =>
          new PhoneDeviceError({
            code: "storage",
            detail: "Failed to create phone device storage directory.",
            cause,
          }),
      ),
    );
    yield* writeFileStringAtomically({
      filePath: devicesPath,
      contents: encodeStoredDevices({ devices }),
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.mapError(
        (cause) =>
          new PhoneDeviceError({
            code: "storage",
            detail: "Failed to persist paired phone devices.",
            cause,
          }),
      ),
    );
  });

  const toSummary = (device: StoredPhoneDevice): PhoneDeviceSummary => ({
    deviceId: device.deviceId,
    label: device.label,
    platform: device.platform,
    online: (activeStreams.get(device.deviceId)?.size ?? 0) > 0,
    capabilities: device.capabilities,
    calendars: device.calendars as ReadonlyArray<PhoneDeviceCalendar>,
    lastSeenAt: device.lastSeenAt,
  });

  const register: PhoneDeviceBridgeService["Service"]["register"] = Effect.fn(
    "PhoneDeviceBridgeService.register",
  )(function* (input) {
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    const entry: StoredPhoneDevice = {
      deviceId: input.deviceId,
      label: input.label,
      platform: input.platform,
      capabilities: [...new Set(input.capabilities)],
      calendars: [...(input.calendars ?? [])],
      lastSeenAt: nowIso,
    };
    yield* devicesLock.withPermits(1)(
      Effect.gen(function* () {
        const current = yield* readDevicesUnlocked();
        const next = [...current.filter((device) => device.deviceId !== input.deviceId), entry];
        yield* writeDevicesUnlocked(next);
      }),
    );

    // Revoking a grant immediately fails queued requests for capabilities no longer granted.
    const grantedSet = new Set(entry.capabilities);
    for (const record of requests.values()) {
      if (record.envelope.deviceId !== input.deviceId || record.outcome !== null) continue;
      const required = REQUIRED_CAPABILITY_BY_ACTION[record.envelope.action];
      if (!grantedSet.has(required)) {
        const outcome: PhoneDeviceInvokeOutcome = {
          status: "failed",
          requestId: record.envelope.requestId,
          deviceId: input.deviceId,
          error: `Device revoked '${required}' capability.`,
        };
        record.outcome = outcome;
        yield* Deferred.succeed(record.waiter, outcome).pipe(Effect.ignore);
      }
    }

    return toSummary(entry);
  });

  const subscribeRequests: PhoneDeviceBridgeService["Service"]["subscribeRequests"] = (deviceId) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const queue = yield* Queue.unbounded<PhoneDeviceRequestEnvelope>();
        const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
        pruneOldRequests(nowMs);

        let listeners = activeStreams.get(deviceId);
        if (!listeners) {
          listeners = new Set();
          activeStreams.set(deviceId, listeners);
        }
        listeners.add(queue);

        for (const record of requests.values()) {
          if (
            record.envelope.deviceId === deviceId &&
            record.outcome === null &&
            record.expiresAtMs > nowMs
          ) {
            yield* Queue.offer(queue, record.envelope);
          }
        }

        return Stream.fromQueue(queue).pipe(
          Stream.ensuring(
            Effect.sync(() => {
              const current = activeStreams.get(deviceId);
              if (current) {
                current.delete(queue);
                if (current.size === 0) activeStreams.delete(deviceId);
              }
            }).pipe(Effect.andThen(Queue.shutdown(queue))),
          ),
        );
      }),
    );

  const submitResult: PhoneDeviceBridgeService["Service"]["submitResult"] = Effect.fn(
    "PhoneDeviceBridgeService.submitResult",
  )(function* (input) {
    const record = requests.get(input.requestId);
    if (!record || record.envelope.deviceId !== input.deviceId || record.outcome !== null) {
      return { accepted: false };
    }
    const outcome: PhoneDeviceInvokeOutcome = input.ok
      ? {
          status: "completed",
          requestId: input.requestId,
          deviceId: input.deviceId,
          result: parseResultJson(input.resultJson),
        }
      : {
          status: "failed",
          requestId: input.requestId,
          deviceId: input.deviceId,
          error: input.error ?? "Phone device failed to execute request.",
        };
    record.outcome = outcome;
    yield* Deferred.succeed(record.waiter, outcome).pipe(Effect.ignore);
    return { accepted: true };
  });

  const listDevices: PhoneDeviceBridgeService["Service"]["listDevices"] = Effect.fn(
    "PhoneDeviceBridgeService.listDevices",
  )(function* () {
    const devices = yield* devicesLock.withPermits(1)(readDevicesUnlocked());
    return devices.map(toSummary);
  });

  const invoke: PhoneDeviceBridgeService["Service"]["invoke"] = Effect.fn(
    "PhoneDeviceBridgeService.invoke",
  )(function* (input) {
    const now = yield* DateTime.now;
    const nowMs = DateTime.toEpochMillis(now);
    pruneOldRequests(nowMs);

    const devices = yield* devicesLock.withPermits(1)(readDevicesUnlocked());
    const requiredCapability = REQUIRED_CAPABILITY_BY_ACTION[input.action];
    const matching =
      input.deviceId !== undefined
        ? devices.filter((device) => device.deviceId === input.deviceId)
        : devices.filter((device) => device.capabilities.includes(requiredCapability));

    if (matching.length === 0) {
      return yield* new PhoneDeviceError({
        code: devices.length === 0 ? "no_device" : "capability_denied",
        detail:
          devices.length === 0
            ? "No paired phone device is registered with this T3 Server."
            : `No paired phone device grants '${requiredCapability}'. Enable it in the T3 Mobile app settings.`,
      });
    }
    if (matching.length > 1) {
      return yield* new PhoneDeviceError({
        code: "ambiguous_device",
        detail: `Multiple phone devices grant '${requiredCapability}'. Specify deviceId from phone_devices.`,
      });
    }

    const target = matching[0]!;
    if (!target.capabilities.includes(requiredCapability)) {
      return yield* new PhoneDeviceError({
        code: "capability_denied",
        detail: `Device '${target.label || target.deviceId}' has not granted '${requiredCapability}'.`,
      });
    }

    const requestId = `phone-${yield* random.uuidV4()}`;
    const expiresAtMs = nowMs + REQUEST_EXPIRY_MS;
    const envelope: PhoneDeviceRequestEnvelope = {
      requestId,
      deviceId: target.deviceId,
      action: input.action,
      argsJson: encodeUnknownJson(input.args),
      createdAt: DateTime.formatIso(now),
      expiresAt: DateTime.formatIso(DateTime.makeUnsafe(expiresAtMs)),
    };
    const waiter = yield* Deferred.make<PhoneDeviceInvokeOutcome>();
    const record: PendingRequestRecord = {
      envelope,
      createdAtMs: nowMs,
      expiresAtMs,
      waiter,
      outcome: null,
    };
    requests.set(requestId, record);

    const listeners = activeStreams.get(target.deviceId);
    if (listeners && listeners.size > 0) {
      for (const queue of listeners) {
        yield* Queue.offer(queue, envelope);
      }
    } else {
      yield* directPush.wakeDevice({ deviceId: target.deviceId, requestId }).pipe(Effect.ignore);
    }

    const waitMs = Math.max(500, Math.min(input.waitMs ?? DEFAULT_WAIT_MS, 60_000));
    const settled = yield* Deferred.await(waiter).pipe(
      Effect.timeoutOption(Duration.millis(waitMs)),
    );
    if (Option.isSome(settled)) {
      return settled.value;
    }
    return {
      status: "pending",
      requestId,
      deviceId: target.deviceId,
    };
  });

  const getRequestResult: PhoneDeviceBridgeService["Service"]["getRequestResult"] = Effect.fn(
    "PhoneDeviceBridgeService.getRequestResult",
  )(function* (requestId) {
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    pruneOldRequests(nowMs);
    const record = requests.get(requestId);
    if (!record) {
      return yield* new PhoneDeviceError({
        code: "invalid_request",
        detail: `Unknown or expired phone device request '${requestId}'.`,
      });
    }
    if (record.outcome !== null) return record.outcome;
    return {
      status: "pending",
      requestId: record.envelope.requestId,
      deviceId: record.envelope.deviceId,
    };
  });

  return PhoneDeviceBridgeService.of({
    register,
    subscribeRequests,
    submitResult,
    listDevices,
    invoke,
    getRequestResult,
  });
});

export const layer = Layer.effect(PhoneDeviceBridgeService, make);
