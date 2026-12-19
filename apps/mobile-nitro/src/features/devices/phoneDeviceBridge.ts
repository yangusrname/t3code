import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  PhoneDeviceCalendar,
  PhoneDeviceCapability,
  PhoneDeviceRequestEnvelope,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { Platform } from "nitro-ui-core";

import { loadOrCreateDeviceId } from "../../connection/backgroundActivity.ts";
import { t3Platform } from "../../platform/native.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";

interface NativeCapabilitiesSnapshot {
  readonly capabilities: ReadonlyArray<PhoneDeviceCapability>;
  readonly calendars: ReadonlyArray<PhoneDeviceCalendar>;
}

const VALID_CAPABILITIES = new Set<PhoneDeviceCapability>([
  "calendar.read",
  "calendar.write",
  "contacts.read",
  "location.read",
  "alarms.manage",
  "clipboard.read",
  "clipboard.write",
]);

function readNativeCapabilities(): NativeCapabilitiesSnapshot {
  try {
    const raw = JSON.parse(t3Platform().getPhoneDeviceCapabilitiesJson()) as {
      readonly capabilities?: unknown;
      readonly calendars?: unknown;
    };
    const capabilities = Array.isArray(raw.capabilities)
      ? raw.capabilities.filter(
          (entry): entry is PhoneDeviceCapability =>
            typeof entry === "string" && VALID_CAPABILITIES.has(entry as PhoneDeviceCapability),
        )
      : [];
    const calendars = Array.isArray(raw.calendars)
      ? raw.calendars.filter(
          (entry): entry is PhoneDeviceCalendar =>
            entry !== null &&
            typeof entry === "object" &&
            typeof (entry as { readonly id?: unknown }).id === "string" &&
            typeof (entry as { readonly name?: unknown }).name === "string",
        )
      : [];
    return { capabilities, calendars };
  } catch {
    return { capabilities: [], calendars: [] };
  }
}

const handledRequestIds = new Set<string>();
const activeSubscriptions = new Map<EnvironmentId, () => void>();
let wakeListenerInstalled = false;

async function handlePhoneDeviceRequest(
  environmentId: EnvironmentId,
  request: PhoneDeviceRequestEnvelope,
): Promise<void> {
  if (handledRequestIds.has(request.requestId)) return;
  handledRequestIds.add(request.requestId);
  if (handledRequestIds.size > 200) {
    const oldest = handledRequestIds.values().next().value;
    if (oldest !== undefined) handledRequestIds.delete(oldest);
  }

  try {
    const resultJson = await t3Platform().executePhoneDeviceRequest(
      request.action,
      request.argsJson,
    );
    await runAtomCommand(appAtomRegistry, serverEnvironment.submitPhoneDeviceResult, {
      environmentId,
      input: {
        requestId: request.requestId,
        deviceId: request.deviceId,
        ok: true,
        resultJson,
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await runAtomCommand(appAtomRegistry, serverEnvironment.submitPhoneDeviceResult, {
      environmentId,
      input: {
        requestId: request.requestId,
        deviceId: request.deviceId,
        ok: false,
        error: message,
      },
    });
  }
}

async function registerCapabilitiesForEnvironment(
  environmentId: EnvironmentId,
  deviceId: string,
): Promise<void> {
  const build = t3Platform().getAppBuild();
  const snapshot = readNativeCapabilities();
  await runAtomCommand(appAtomRegistry, serverEnvironment.registerPhoneDevice, {
    environmentId,
    input: {
      deviceId,
      // oxlint-disable-next-line t3code/no-untranslated-copy -- device identifier sent to self-hosted server
      label: build.deviceName.trim() || "Android phone",
      platform: Platform.OS === "ios" ? "ios" : "android",
      capabilities: [...snapshot.capabilities],
      calendars: [...snapshot.calendars],
    },
  });
}

function ensureSubscriptionForEnvironment(environmentId: EnvironmentId, deviceId: string): void {
  if (activeSubscriptions.has(environmentId)) return;
  const atom = serverEnvironment.phoneDeviceRequests({
    environmentId,
    input: { deviceId },
  });
  const stop = appAtomRegistry.subscribe(
    atom,
    (result) => {
      if (!AsyncResult.isSuccess(result)) return;
      void handlePhoneDeviceRequest(environmentId, result.value).catch(() => undefined);
    },
    { immediate: true },
  );
  activeSubscriptions.set(environmentId, stop);
}

/**
 * Keeps the Android phone's native capabilities registered and listening for `phone_*` MCP tool
 * requests across every connected T3 Server environment.
 */
export function syncPhoneDeviceBridgeEnvironments(
  environmentIds: ReadonlyArray<EnvironmentId>,
): void {
  if (Platform.OS !== "android") return;
  const deviceId = loadOrCreateDeviceId();

  if (!wakeListenerInstalled) {
    wakeListenerInstalled = true;
    try {
      t3Platform().setDeviceWakeListener((_requestId, environmentId) => {
        if (!environmentId) return;
        const envId = environmentId as EnvironmentId;
        void registerCapabilitiesForEnvironment(envId, deviceId).catch(() => undefined);
        ensureSubscriptionForEnvironment(envId, deviceId);
      });
    } catch {
      wakeListenerInstalled = false;
    }
  }

  const nextSet = new Set(environmentIds);
  for (const [envId, stop] of activeSubscriptions.entries()) {
    if (!nextSet.has(envId)) {
      stop();
      activeSubscriptions.delete(envId);
    }
  }

  for (const environmentId of environmentIds) {
    void registerCapabilitiesForEnvironment(environmentId, deviceId).catch(() => undefined);
    ensureSubscriptionForEnvironment(environmentId, deviceId);
  }
}
