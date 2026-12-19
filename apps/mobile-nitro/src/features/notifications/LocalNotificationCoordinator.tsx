import { useAtomValue } from "@effect/atom-react";
import { msg } from "gt-i18n";
import { useEffect, useRef } from "react";
import { Platform } from "nitro-ui-core";

import { m as mNow } from "../../i18n/messages.ts";
import { currentAppState, onAppStateChange } from "../../platform/deviceSignals.ts";
import { t3Platform } from "../../platform/native.ts";
import { preferencesAtom } from "../../state/preferences.ts";
import { connectedEnvironmentIdsAtom } from "../../state/threadList.ts";
import { environmentThreadShells } from "../../state/threads.ts";
import {
  countWorkingThreads,
  createLocalNotificationTracker,
  type LocalNotificationKind,
} from "./localNotificationCoordinator.logic.ts";
import { readNotificationPermission, requestNotificationPermission } from "./pushRegistration.ts";

function notificationBody(kind: LocalNotificationKind): string {
  switch (kind) {
    case "approval":
      return mNow(msg("Waiting for your approval"));
    case "input":
      return mNow(msg("Waiting for your input"));
    case "failed":
      return mNow(msg("Run failed"));
    case "completion":
      return mNow(msg("Task finished"));
  }
}

function keepAliveSubtitle(workingCount: number, connectedCount: number): string {
  if (workingCount === 1) {
    return mNow(msg("1 agent working"));
  }
  if (workingCount > 1) {
    return mNow(msg`${{ count: workingCount }} agents working`);
  }
  if (connectedCount === 1) {
    return mNow(msg("Connected to 1 environment"));
  }
  return mNow(msg`Connected to ${{ count: connectedCount }} environments`);
}

function setKeepAlive(running: boolean, title: string, text: string): void {
  try {
    t3Platform().setAndroidKeepAliveRunning(running, title, text);
  } catch {
    // Non-fatal on stub runtimes.
  }
}

function AndroidLocalNotificationCoordinator() {
  const shells = useAtomValue(environmentThreadShells.threadShellsAtom);
  const connectedIds = useAtomValue(connectedEnvironmentIdsAtom);
  const notificationsOnlyWhenNeeded = useAtomValue(
    preferencesAtom,
    (prefs) => prefs.notificationsOnlyWhenNeeded,
  );
  const keepAliveEnabled = useAtomValue(preferencesAtom, (prefs) => prefs.keepAliveEnabled);

  const trackerRef = useRef<ReturnType<typeof createLocalNotificationTracker> | null>(null);
  const askedPermissionRef = useRef(false);
  const keepAliveSignatureRef = useRef<string | null>(null);
  const keepAliveActiveRef = useRef(false);

  useEffect(() => {
    const apply = (nextState: string) => {
      if (nextState !== "active" || !keepAliveActiveRef.current) return;
      // Retry foreground service start on resume in case Android 12+ blocked a background start.
      const prev = keepAliveSignatureRef.current;
      if (prev === null || !prev.startsWith("1:")) return;
      const [, title = "", ...rest] = prev.split(":");
      setKeepAlive(true, title, rest.join(":"));
    };
    apply(currentAppState());
    return onAppStateChange(apply);
  }, []);

  useEffect(() => {
    if (askedPermissionRef.current || connectedIds.length === 0) return;
    askedPermissionRef.current = true;
    void readNotificationPermission()
      .then((permission) => {
        if (permission === "undetermined") {
          return requestNotificationPermission();
        }
        return permission;
      })
      .catch(() => undefined);
  }, [connectedIds.length]);

  useEffect(() => {
    trackerRef.current ??= createLocalNotificationTracker();
    const events = trackerRef.current.reconcile({
      shells,
      connectedEnvironmentIds: new Set<string>(connectedIds),
      notificationsOnlyWhenNeeded,
    });
    if (events.length === 0) return;
    const platform = t3Platform();
    for (const event of events) {
      const title = event.threadTitle.trim() || mNow(msg("T3 Code"));
      try {
        platform.postLocalNotification(
          title,
          notificationBody(event.kind),
          event.bodyJson,
          event.tag,
          false,
        );
      } catch {
        // Non-fatal on stub runtimes.
      }
    }
  }, [shells, connectedIds, notificationsOnlyWhenNeeded]);

  useEffect(() => {
    const running = keepAliveEnabled && connectedIds.length > 0;
    const title = mNow(msg("T3 Code"));
    const workingCount = running ? countWorkingThreads(shells) : 0;
    const text = running ? keepAliveSubtitle(workingCount, connectedIds.length) : "";
    const signature = running ? `1:${title}:${text}` : "0";
    if (keepAliveSignatureRef.current === signature) return;
    keepAliveSignatureRef.current = signature;
    keepAliveActiveRef.current = running;
    setKeepAlive(running, title, text);
  }, [keepAliveEnabled, connectedIds.length, shells]);

  return null;
}

/** Posts Android local notifications from live WebSocket thread transitions and drives the keep-alive service. */
export function LocalNotificationCoordinator() {
  if (Platform.OS !== "android") return null;
  return <AndroidLocalNotificationCoordinator />;
}
