import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { DirectPushStatus, EnvironmentId } from "@t3tools/contracts";
import { Platform } from "nitro-ui-core";
import { msg } from "gt-i18n";
import { useCallback, useEffect, useRef, useState } from "react";

import { m as mNow, useMessages } from "../../i18n/messages.ts";
import { onAppStateChange } from "../../platform/deviceSignals.ts";
import { t3Platform } from "../../platform/native.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { preferencesAtom, savePreferences } from "../../state/preferences.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { connectedEnvironmentIdsAtom } from "../../state/threadList.ts";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { showAlert } from "../../ui/uikit.ts";
import {
  type NotificationPermission,
  readNotificationPermission,
  requestNotificationPermission,
  syncDirectPushEnvironments,
} from "../notifications/pushRegistration.ts";
import { Note, SettingsPage, ToggleRow } from "./controls.tsx";

async function alertOpenSettings(title: string, message: string): Promise<void> {
  const buttons = [
    { title: mNow(msg("Cancel")), style: "cancel" as const },
    { title: mNow(msg("Open Settings")) },
  ];
  if ((await showAlert(title, message, buttons)) === 1) t3Platform().openAppSettings();
}

function readIgnoringBatteryOptimizations(): boolean {
  try {
    return t3Platform().isIgnoringBatteryOptimizations();
  } catch {
    return false;
  }
}

type DirectPushEnvState =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly status: DirectPushStatus }
  | { readonly kind: "error"; readonly message: string };

/** Settings → Notifications: OS notification permission and per-environment Direct Push. */
export function NotificationsScreen() {
  const m = useMessages();
  const isAndroid = Platform.OS === "android";
  const keepAliveEnabled = useAtomValue(preferencesAtom, (prefs) => prefs.keepAliveEnabled);
  const connectedIds = useAtomValue(connectedEnvironmentIdsAtom);
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const [permission, setPermission] = useState<NotificationPermission | "checking">("checking");
  const [ignoringBattery, setIgnoringBattery] = useState<boolean>(() =>
    isAndroid ? readIgnoringBatteryOptimizations() : true,
  );
  const [requesting, setRequesting] = useState(false);
  const [pushStatuses, setPushStatuses] = useState<ReadonlyMap<EnvironmentId, DirectPushEnvState>>(
    () => new Map(),
  );
  const [sendingTestId, setSendingTestId] = useState<EnvironmentId | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadPushStatuses = useCallback((ids: ReadonlyArray<EnvironmentId>) => {
    for (const environmentId of ids) {
      void runAtomCommand(
        appAtomRegistry,
        serverEnvironment.getDirectPushStatus,
        { environmentId, input: {} },
        { reportFailure: false },
      ).then((result) => {
        if (!mountedRef.current) return;
        setPushStatuses((prev) => {
          const next = new Map(prev);
          if (result._tag === "Success") {
            next.set(environmentId, { kind: "ready", status: result.value });
          } else {
            next.set(environmentId, {
              kind: "error",
              message: mNow(msg("Could not load direct push status.")),
            });
          }
          return next;
        });
      });
    }
  }, []);

  useEffect(() => {
    let current = true;
    const read = () => {
      void readNotificationPermission().then((next) => {
        if (current) setPermission(next);
      });
      if (isAndroid && current) {
        setIgnoringBattery(readIgnoringBatteryOptimizations());
      }
    };
    void readNotificationPermission().then((next) => {
      if (current) setPermission(next);
    });
    const stop = onAppStateChange((state) => {
      if (state === "active") read();
    });
    return () => {
      current = false;
      stop();
    };
  }, [isAndroid]);

  useEffect(() => {
    if (connectedIds.length === 0) return;
    loadPushStatuses(connectedIds);
  }, [connectedIds, loadPushStatuses]);

  const enableNotifications = async () => {
    if (permission === "denied") {
      await alertOpenSettings(
        mNow(msg("Notifications disabled")),
        mNow(msg("Notifications were denied for this app. Open Settings to enable them.")),
      );
      return;
    }
    setRequesting(true);
    const next = await requestNotificationPermission().catch(() => null);
    setRequesting(false);
    if (next === null) {
      void showAlert(
        mNow(msg("Notifications unavailable")),
        mNow(msg("Could not request notification permission.")),
      );
      return;
    }
    setPermission(next);
    if (next === "denied") {
      void showAlert(
        mNow(msg("Notifications disabled")),
        mNow(msg("Notifications were not enabled.")),
      );
      return;
    }
    if (next === "granted" && connectedIds.length > 0) {
      await syncDirectPushEnvironments(connectedIds).catch(() => undefined);
      loadPushStatuses(connectedIds);
    }
  };

  const onNotificationsChange = (value: boolean) => {
    if (value) {
      void enableNotifications();
      return;
    }
    void alertOpenSettings(
      mNow(msg("Disable notifications")),
      mNow(msg`Open system Settings to disable notifications for ${{ product: "T3 Code" }}.`),
    );
  };

  const requestBatteryOptimization = () => {
    if (!isAndroid) return;
    try {
      t3Platform().requestIgnoreBatteryOptimizations();
    } catch {}
    setIgnoringBattery(readIgnoringBatteryOptimizations());
  };

  const sendTestPush = async (environmentId: EnvironmentId, status: DirectPushStatus) => {
    if (sendingTestId !== null) return;
    setSendingTestId(environmentId);
    const sendFeishu = status.feishu.configured;
    const result = await runAtomCommand(
      appAtomRegistry,
      sendFeishu
        ? serverEnvironment.sendDirectPushFeishuTest
        : serverEnvironment.sendDirectPushTest,
      { environmentId, input: {} },
      { reportFailure: false },
    );
    if (!mountedRef.current) return;
    setSendingTestId(null);
    if (result._tag !== "Success") {
      if (sendFeishu) {
        void showAlert(
          mNow(msg("Could not send Feishu test card.")),
          mNow(
            msg(
              "Check that the Feishu bot App ID, secret, and target are configured on the server.",
            ),
          ),
        );
      } else {
        void showAlert(
          mNow(msg("Could not send test push.")),
          mNow(msg("Check that FCM is configured on the server and this device is registered.")),
        );
      }
      return;
    }
    if (sendFeishu) {
      void showAlert(
        mNow(msg("Feishu test card sent")),
        mNow(msg`Delivered ${{ count: result.value.sent }} card(s).`),
      );
    } else {
      void showAlert(
        mNow(msg("Test push sent")),
        mNow(msg`Sent to ${{ count: result.value.sent }} device(s).`),
      );
    }
    loadPushStatuses(connectedIds);
  };

  return (
    <SettingsPage>
      <GroupedSection title={m(msg("Agent activity"))}>
        <ToggleRow
          title={m(msg("Device Notifications"))}
          description={m(
            msg("Approvals, questions and finished work, delivered directly from your servers"),
          )}
          value={permission === "checking" ? null : permission === "granted"}
          disabled={requesting}
          onChange={onNotificationsChange}
        />
      </GroupedSection>
      {isAndroid ? (
        <GroupedSection title={m(msg("Background connection"))}>
          <ToggleRow
            title={m(msg("Keep connected in background"))}
            description={m(
              msg(
                "Keeps the WebSocket live with a silent low-priority notification so local alerts work in the background.",
              ),
            )}
            value={keepAliveEnabled}
            onChange={(value) => {
              void savePreferences({ keepAliveEnabled: value });
            }}
          />
          <GroupedRow
            icon="bolt"
            title={m(msg("Battery optimization"))}
            detail={ignoringBattery ? m(msg("Unrestricted")) : m(msg("Restricted"))}
            {...(ignoringBattery
              ? {}
              : {
                  subtitle: m(msg("Tap to allow unrestricted background running")),
                  onPress: requestBatteryOptimization,
                })}
          />
        </GroupedSection>
      ) : null}
      {connectedIds.length === 0 ? (
        <Note>
          {m(msg("Connect to a server to check direct push status and send a test notification."))}
        </Note>
      ) : (
        <GroupedSection title={m(msg("Direct push"))}>
          {connectedIds.map((environmentId) => {
            const label =
              presentations.get(environmentId)?.entry.target.label ?? String(environmentId);
            const state = pushStatuses.get(environmentId) ?? { kind: "loading" as const };
            const feishuConfigured = state.kind === "ready" && state.status.feishu.configured;
            const fcmConfigured = state.kind === "ready" && state.status.configured;
            const detail =
              state.kind === "loading"
                ? m(msg("Checking"))
                : state.kind === "error"
                  ? m(msg("Unavailable"))
                  : feishuConfigured && fcmConfigured
                    ? m(msg`Feishu + FCM · ${{ count: state.status.onlineMobileCount }} online`)
                    : feishuConfigured
                      ? m(msg`Feishu · ${{ count: state.status.onlineMobileCount }} mobile online`)
                      : fcmConfigured
                        ? m(msg`FCM configured · ${{ count: state.status.deviceCount }} device(s)`)
                        : m(msg("Not configured"));
            const canTest = state.kind === "ready" && (feishuConfigured || fcmConfigured);
            const subtitle =
              state.kind === "error"
                ? state.message
                : feishuConfigured
                  ? m(msg("Tap to send Feishu test card"))
                  : fcmConfigured
                    ? m(msg("Tap to send test push"))
                    : null;
            return (
              <GroupedRow
                key={environmentId}
                icon="bell.badge"
                title={label}
                detail={sendingTestId === environmentId ? m(msg("Sending…")) : detail}
                {...(subtitle === null ? {} : { subtitle })}
                {...(canTest && state.kind === "ready" && sendingTestId === null
                  ? { onPress: () => void sendTestPush(environmentId, state.status) }
                  : {})}
              />
            );
          })}
        </GroupedSection>
      )}
    </SettingsPage>
  );
}
