import {
  type PhoneDeviceAction,
  type PhoneDeviceAuditEntry,
  type PhoneDeviceAuditStatus,
  type PhoneDeviceCalendar,
  PhoneDeviceCapability,
  PhoneDeviceError,
  type PhoneDeviceInvokeOutcome,
  type PhoneDeviceRegisterInput,
  type PhoneDeviceRequestEnvelope,
  type PhoneDeviceSubmitResultInput,
  type PhoneDeviceSummary,
  type PhoneDeviceUpdateGrantsInput,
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
const AUDIT_RETENTION_MS = 24 * 60 * 60 * 1000;
const MAX_AUDIT_ENTRIES = 200;

const REQUIRED_CAPABILITY_BY_ACTION: Record<PhoneDeviceAction, PhoneDeviceCapability> = {
  "calendar.list": "calendar.read",
  "calendar.events": "calendar.read",
  "calendar.create": "calendar.write",
  "contacts.search": "contacts.read",
  "location.current": "location.read",
  "alarm.create": "alarms.manage",
  "timer.start": "alarms.manage",
  "clipboard.read": "clipboard.read",
  "clipboard.write": "clipboard.write",
};

const StoredPhoneDevice = Schema.Struct({
  deviceId: Schema.String,
  label: Schema.String,
  platform: Schema.Literals(["android", "ios"]),
  capabilities: Schema.Array(PhoneDeviceCapability),
  disabledCapabilities: Schema.Array(PhoneDeviceCapability).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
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
  audited: boolean;
}

interface StoredAuditRecord {
  readonly createdAtMs: number;
  readonly entry: PhoneDeviceAuditEntry;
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
    readonly updateGrants: (
      input: PhoneDeviceUpdateGrantsInput,
    ) => Effect.Effect<PhoneDeviceSummary, PhoneDeviceError>;
    readonly listAuditLogs: () => Effect.Effect<ReadonlyArray<PhoneDeviceAuditEntry>>;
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
  const auditBuffer: StoredAuditRecord[] = [];
  let auditCounter = 0;

  const pruneOldAudits = (nowMs: number) => {
    for (let index = auditBuffer.length - 1; index >= 0; index -= 1) {
      if (nowMs - auditBuffer[index]!.createdAtMs > AUDIT_RETENTION_MS) {
        auditBuffer.splice(index, 1);
      }
    }
    if (auditBuffer.length > MAX_AUDIT_ENTRIES) {
      auditBuffer.length = MAX_AUDIT_ENTRIES;
    }
  };

  const appendAudit = (input: {
    readonly id?: string | undefined;
    readonly deviceId: string;
    readonly action: PhoneDeviceAction;
    readonly status: PhoneDeviceAuditStatus;
    readonly createdAtMs: number;
    readonly nowMs: number;
    readonly error: string | null;
  }) => {
    pruneOldAudits(input.nowMs);
    auditCounter += 1;
    auditBuffer.unshift({
      createdAtMs: input.nowMs,
      entry: {
        id: input.id ?? `audit-${input.nowMs}-${auditCounter}`,
        deviceId: input.deviceId,
        action: input.action,
        status: input.status,
        createdAt: DateTime.formatIso(DateTime.makeUnsafe(input.nowMs)),
        durationMs: Math.max(0, Math.round(input.nowMs - input.createdAtMs)),
        error: input.error,
      },
    });
    if (auditBuffer.length > MAX_AUDIT_ENTRIES) {
      auditBuffer.length = MAX_AUDIT_ENTRIES;
    }
  };

  const recordRequestAudit = (
    record: PendingRequestRecord,
    outcome: PhoneDeviceInvokeOutcome,
    nowMs: number,
  ) => {
    if (record.audited) return;
    record.audited = true;
    appendAudit({
      id: record.envelope.requestId,
      deviceId: record.envelope.deviceId,
      action: record.envelope.action,
      status: outcome.status,
      createdAtMs: record.createdAtMs,
      nowMs,
      error: outcome.error ?? null,
    });
  };

  const pruneOldRequests = (nowMs: number) => {
    for (const [id, record] of requests.entries()) {
      if (record.outcome === null && record.expiresAtMs <= nowMs) {
        const outcome: PhoneDeviceInvokeOutcome = {
          status: "expired",
          requestId: record.envelope.requestId,
          deviceId: record.envelope.deviceId,
          error: "Timed out waiting for phone device response.",
        };
        record.outcome = outcome;
        recordRequestAudit(record, outcome, nowMs);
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
    disabledCapabilities: device.disabledCapabilities,
    calendars: device.calendars as ReadonlyArray<PhoneDeviceCalendar>,
    lastSeenAt: device.lastSeenAt,
  });

  const isCapabilityAllowed = (
    device: StoredPhoneDevice,
    capability: PhoneDeviceCapability,
  ): boolean =>
    device.capabilities.includes(capability) && !device.disabledCapabilities.includes(capability);

  const failRevokedPendingRequests = Effect.fnUntraced(function* (
    device: StoredPhoneDevice,
    nowMs: number,
  ) {
    for (const record of requests.values()) {
      if (record.envelope.deviceId !== device.deviceId || record.outcome !== null) continue;
      const required = REQUIRED_CAPABILITY_BY_ACTION[record.envelope.action];
      if (!isCapabilityAllowed(device, required)) {
        const outcome: PhoneDeviceInvokeOutcome = {
          status: "failed",
          requestId: record.envelope.requestId,
          deviceId: device.deviceId,
          error: `Device disabled or revoked '${required}' capability.`,
        };
        record.outcome = outcome;
        recordRequestAudit(record, outcome, nowMs);
        yield* Deferred.succeed(record.waiter, outcome).pipe(Effect.ignore);
      }
    }
  });

  const register: PhoneDeviceBridgeService["Service"]["register"] = Effect.fn(
    "PhoneDeviceBridgeService.register",
  )(function* (input) {
    const now = yield* DateTime.now;
    const nowMs = DateTime.toEpochMillis(now);
    const nowIso = DateTime.formatIso(now);
    const entry = yield* devicesLock.withPermits(1)(
      Effect.gen(function* () {
        const current = yield* readDevicesUnlocked();
        const existing = current.find((device) => device.deviceId === input.deviceId);
        const nextEntry: StoredPhoneDevice = {
          deviceId: input.deviceId,
          label: input.label,
          platform: input.platform,
          capabilities: [...new Set(input.capabilities)],
          disabledCapabilities: existing ? [...existing.disabledCapabilities] : [],
          calendars: [...(input.calendars ?? [])],
          lastSeenAt: nowIso,
        };
        const next = [...current.filter((device) => device.deviceId !== input.deviceId), nextEntry];
        yield* writeDevicesUnlocked(next);
        return nextEntry;
      }),
    );

    yield* failRevokedPendingRequests(entry, nowMs);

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
        yield* directPush.registerOnlineMobile(deviceId);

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
            }).pipe(
              Effect.andThen(directPush.unregisterOnlineMobile(deviceId)),
              Effect.andThen(Queue.shutdown(queue)),
            ),
          ),
        );
      }),
    );

  const submitResult: PhoneDeviceBridgeService["Service"]["submitResult"] = Effect.fn(
    "PhoneDeviceBridgeService.submitResult",
  )(function* (input) {
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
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
    recordRequestAudit(record, outcome, nowMs);
    yield* Deferred.succeed(record.waiter, outcome).pipe(Effect.ignore);
    return { accepted: true };
  });

  const listDevices: PhoneDeviceBridgeService["Service"]["listDevices"] = Effect.fn(
    "PhoneDeviceBridgeService.listDevices",
  )(function* () {
    const devices = yield* devicesLock.withPermits(1)(readDevicesUnlocked());
    return devices.map(toSummary);
  });

  const updateGrants: PhoneDeviceBridgeService["Service"]["updateGrants"] = Effect.fn(
    "PhoneDeviceBridgeService.updateGrants",
  )(function* (input) {
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    const updated = yield* devicesLock.withPermits(1)(
      Effect.gen(function* () {
        const current = yield* readDevicesUnlocked();
        const existing = current.find((device) => device.deviceId === input.deviceId);
        if (!existing) {
          return yield* new PhoneDeviceError({
            code: "no_device",
            detail: `Phone device '${input.deviceId}' is not registered.`,
          });
        }
        const nextEntry: StoredPhoneDevice = {
          ...existing,
          disabledCapabilities: [...new Set(input.disabledCapabilities)],
        };
        const next = current.map((device) =>
          device.deviceId === input.deviceId ? nextEntry : device,
        );
        yield* writeDevicesUnlocked(next);
        return nextEntry;
      }),
    );

    yield* failRevokedPendingRequests(updated, nowMs);
    return toSummary(updated);
  });

  const listAuditLogs: PhoneDeviceBridgeService["Service"]["listAuditLogs"] = Effect.fn(
    "PhoneDeviceBridgeService.listAuditLogs",
  )(function* () {
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    pruneOldRequests(nowMs);
    pruneOldAudits(nowMs);
    return auditBuffer.map((record) => record.entry);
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
        : devices.filter((device) => isCapabilityAllowed(device, requiredCapability));

    if (matching.length === 0) {
      const detail =
        devices.length === 0
          ? "No paired phone device is registered with this T3 Server."
          : `No paired phone device allows '${requiredCapability}'. Check mobile app permissions and T3 Server device grants.`;
      if (input.deviceId !== undefined) {
        appendAudit({
          deviceId: input.deviceId,
          action: input.action,
          status: "denied",
          createdAtMs: nowMs,
          nowMs,
          error: detail,
        });
      }
      return yield* new PhoneDeviceError({
        code: devices.length === 0 ? "no_device" : "capability_denied",
        detail,
      });
    }
    if (matching.length > 1) {
      return yield* new PhoneDeviceError({
        code: "ambiguous_device",
        detail: `Multiple phone devices allow '${requiredCapability}'. Specify deviceId from phone_devices.`,
      });
    }

    const target = matching[0]!;
    if (!isCapabilityAllowed(target, requiredCapability)) {
      const detail = target.disabledCapabilities.includes(requiredCapability)
        ? `Capability '${requiredCapability}' is disabled for device '${target.label || target.deviceId}' in T3 Server grants.`
        : `Device '${target.label || target.deviceId}' has not granted '${requiredCapability}'.`;
      appendAudit({
        deviceId: target.deviceId,
        action: input.action,
        status: "denied",
        createdAtMs: nowMs,
        nowMs,
        error: detail,
      });
      return yield* new PhoneDeviceError({
        code: "capability_denied",
        detail,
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
      audited: false,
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
    updateGrants,
    listAuditLogs,
    invoke,
    getRequestResult,
  });
});

export const layer = Layer.effect(PhoneDeviceBridgeService, make);
