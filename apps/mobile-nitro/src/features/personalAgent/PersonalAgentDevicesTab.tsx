import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type {
  DirectPushStatus,
  EnvironmentId,
  PhoneDeviceAction,
  PhoneDeviceAuditStatus,
  PhoneDeviceCapability,
  PhoneDeviceSummary,
} from "@t3tools/contracts";
import { themeColorWithAlpha } from "@t3tools/shared/mobileTheme";
import { AsyncResult } from "effect/reactivity";
import { msg } from "gt-i18n";
import { useEffect, useState } from "react";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { commandError, formatQueryError } from "../../state/forge.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert, impactHaptic } from "../../ui/uikit.ts";
import { Note, SettingsPage } from "../settings/controls.tsx";
import {
  BadgePill,
  formatHubTimestamp,
  Hairline,
  HubErrorCard,
  HubLoadingCard,
} from "./PersonalAgentHubShared.tsx";

function capabilityLabel(
  capability: PhoneDeviceCapability,
  m: ReturnType<typeof useMessages>,
): string {
  switch (capability) {
    case "calendar.read":
      return m(msg("Calendar read"));
    case "calendar.write":
      return m(msg("Calendar write"));
    case "contacts.read":
      return m(msg("Contacts read"));
    case "location.read":
      return m(msg("Location read"));
    case "alarms.manage":
      return m(msg("Alarms & timers"));
    case "clipboard.read":
      return m(msg("Clipboard read"));
    case "clipboard.write":
      return m(msg("Clipboard write"));
  }
}

function actionLabel(action: PhoneDeviceAction, m: ReturnType<typeof useMessages>): string {
  switch (action) {
    case "calendar.list":
      return m(msg("List calendars"));
    case "calendar.events":
      return m(msg("Read calendar events"));
    case "calendar.create":
      return m(msg("Create calendar event"));
    case "contacts.search":
      return m(msg("Search contacts"));
    case "location.current":
      return m(msg("Read location"));
    case "alarm.create":
      return m(msg("Create alarm"));
    case "timer.start":
      return m(msg("Start timer"));
    case "clipboard.read":
      return m(msg("Read clipboard"));
    case "clipboard.write":
      return m(msg("Write clipboard"));
  }
}

function auditStatusLabel(
  status: PhoneDeviceAuditStatus,
  m: ReturnType<typeof useMessages>,
): string {
  switch (status) {
    case "completed":
      return m(msg("Completed"));
    case "pending":
      return m(msg("Pending"));
    case "failed":
      return m(msg("Failed"));
    case "expired":
      return m(msg("Expired"));
    case "denied":
      return m(msg("Denied"));
  }
}

function auditStatusColor(
  status: PhoneDeviceAuditStatus,
  theme: ReturnType<typeof useTheme>,
): string {
  switch (status) {
    case "completed":
      return theme.online;
    case "pending":
      return theme.primaryText;
    case "failed":
    case "expired":
    case "denied":
      return theme.danger;
  }
}

function PhoneDeviceCard(props: {
  readonly device: PhoneDeviceSummary;
  readonly canOperate: boolean;
  readonly busy: boolean;
  readonly onToggleCapability: (
    device: PhoneDeviceSummary,
    capability: PhoneDeviceCapability,
  ) => void;
}) {
  const theme = useTheme();
  const m = useMessages();
  const lastSeenText = formatHubTimestamp(props.device.lastSeenAt);
  const platformLabel = props.device.platform === "ios" ? m(msg("iOS")) : m(msg("Android"));

  return (
    <View
      layout={{ paddingLeft: 16, paddingRight: 16, paddingTop: 14, paddingBottom: 14, gap: 10 }}
    >
      <View layout={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
        <Icon
          name="iphone"
          size={20}
          color={props.device.online ? theme.online : theme.iconMuted}
        />
        <View layout={{ flex: 1, gap: 2 }}>
          <View layout={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
            <Text fontSize={15} fontWeight="semibold" color={theme.foreground} numberOfLines={1}>
              {props.device.label.trim() || m(msg("Phone device"))}
            </Text>
            <BadgePill
              label={props.device.online ? m(msg("Online")) : m(msg("Offline"))}
              color={props.device.online ? theme.online : theme.muted}
            />
            <BadgePill label={platformLabel} color={theme.secondary} background={theme.subtle} />
          </View>
          {lastSeenText !== null ? (
            <Text fontSize={12} color={theme.muted}>
              {m(msg`Last seen ${{ time: lastSeenText }}`)}
            </Text>
          ) : null}
        </View>
      </View>

      {props.device.capabilities.length === 0 ? (
        <Text fontSize={13} color={theme.muted}>
          {m(msg("No device capabilities reported."))}
        </Text>
      ) : (
        <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {props.device.capabilities.map((capability) => {
            const enabled = !props.device.disabledCapabilities.includes(capability);
            const tint = enabled ? theme.online : theme.muted;
            return (
              <Pressable
                key={capability}
                onPress={() => props.onToggleCapability(props.device, capability)}
                disabled={!props.canOperate || props.busy}
                layout={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 5,
                  paddingLeft: 10,
                  paddingRight: 10,
                  paddingTop: 6,
                  paddingBottom: 6,
                  borderWidth: 1,
                }}
                style={{
                  background: enabled ? themeColorWithAlpha(theme.online, 0.14) : theme.subtle,
                  borderColor: enabled
                    ? themeColorWithAlpha(theme.online, 0.42)
                    : theme.borderSubtle,
                  cornerRadius: 999,
                  ...(props.busy ? { opacity: 0.5 } : {}),
                }}
              >
                <Icon name={enabled ? "checkmark" : "xmark"} size={12} color={tint} />
                <Text
                  fontSize={12}
                  fontWeight={enabled ? "semibold" : "medium"}
                  color={enabled ? theme.foreground : theme.muted}
                >
                  {capabilityLabel(capability, m)}
                </Text>
              </Pressable>
            );
          })}
        </View>
      )}
    </View>
  );
}

export function PersonalAgentDevicesTab(props: {
  readonly environmentId: EnvironmentId;
  readonly canOperate: boolean;
}) {
  const theme = useTheme();
  const m = useMessages();

  const devicesAtom = serverEnvironment.phoneDevices({
    environmentId: props.environmentId,
    input: {},
  });
  const auditAtom = serverEnvironment.phoneDeviceAuditLogs({
    environmentId: props.environmentId,
    input: {},
  });

  const devicesResult = useAtomValue(devicesAtom);
  const auditResult = useAtomValue(auditAtom);

  const devicesData = AsyncResult.getOrElse(devicesResult, () => null);
  const auditData = AsyncResult.getOrElse(auditResult, () => null);

  const [pushStatus, setPushStatus] = useState<DirectPushStatus | null>(null);
  const [pushLoading, setPushLoading] = useState(true);
  const [pushError, setPushError] = useState<string | null>(null);
  const [sendingTestPush, setSendingTestPush] = useState(false);
  const [updatingDeviceId, setUpdatingDeviceId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.getDirectPushStatus,
      { environmentId: props.environmentId, input: {} },
      { reportFailure: false },
    ).then((result) => {
      if (cancelled) return;
      setPushLoading(false);
      if (result._tag === "Success") {
        setPushStatus(result.value);
        setPushError(null);
      } else {
        setPushError(commandError(result, m) ?? m(msg("Could not load direct push status.")));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [props.environmentId, m]);

  const reloadPushStatus = () => {
    setPushLoading(true);
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.getDirectPushStatus,
      { environmentId: props.environmentId, input: {} },
      { reportFailure: false },
    ).then((result) => {
      setPushLoading(false);
      if (result._tag === "Success") {
        setPushStatus(result.value);
        setPushError(null);
      } else {
        setPushError(commandError(result, m) ?? m(msg("Could not load direct push status.")));
      }
    });
  };

  const refreshAll = () => {
    reloadPushStatus();
    appAtomRegistry.refresh(devicesAtom);
    appAtomRegistry.refresh(auditAtom);
  };

  const handleSendTestPush = () => {
    if (!props.canOperate || sendingTestPush) return;
    setSendingTestPush(true);
    setActionError(null);
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.sendDirectPushTest,
      { environmentId: props.environmentId, input: {} },
      { reportFailure: false },
    ).then((result) => {
      setSendingTestPush(false);
      const failure = commandError(result, m);
      if (failure !== null || result._tag !== "Success") {
        setActionError(failure ?? m(msg("Could not send test push.")));
        return;
      }
      impactHaptic();
      alert(m(msg("Test push sent")), m(msg`Sent to ${{ count: result.value.sent }} device(s).`));
      reloadPushStatus();
    });
  };

  const handleToggleCapability = (
    device: PhoneDeviceSummary,
    capability: PhoneDeviceCapability,
  ) => {
    if (!props.canOperate || updatingDeviceId !== null) return;
    const isCurrentlyDisabled = device.disabledCapabilities.includes(capability);
    const nextDisabled = isCurrentlyDisabled
      ? device.disabledCapabilities.filter((entry) => entry !== capability)
      : [...device.disabledCapabilities, capability];

    setUpdatingDeviceId(device.deviceId);
    setActionError(null);
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.updatePhoneDeviceGrants,
      {
        environmentId: props.environmentId,
        input: {
          deviceId: device.deviceId,
          disabledCapabilities: nextDisabled,
        },
      },
      { reportFailure: false },
    ).then((result) => {
      setUpdatingDeviceId(null);
      const failure = commandError(result, m);
      if (failure !== null) {
        setActionError(failure);
        return;
      }
      impactHaptic();
      appAtomRegistry.refresh(devicesAtom);
      appAtomRegistry.refresh(auditAtom);
    });
  };

  const devices = devicesData?.devices ?? [];
  const auditEntries = auditData?.entries ?? [];
  const deviceLabelById = new Map(devices.map((device) => [device.deviceId, device.label]));
  const refreshing = pushLoading || devicesResult.waiting || auditResult.waiting;

  return (
    <SettingsPage lazy refreshControl={{ refreshing, onRefresh: refreshAll }}>
      {actionError === null ? null : (
        <Note key="action-error" tone="danger">
          {actionError}
        </Note>
      )}

      {pushError !== null && pushStatus === null ? (
        <HubErrorCard
          key="push-error"
          title={m(msg("Could not load direct push status"))}
          detail={pushError}
          onRetry={reloadPushStatus}
        />
      ) : pushStatus === null ? (
        <GroupedSection key="push-loading" title={m(msg("Direct Push"))}>
          <HubLoadingCard label={m(msg("Loading direct push status…"))} />
        </GroupedSection>
      ) : (
        <GroupedSection key="push-status" title={m(msg("Direct Push"))}>
          <GroupedRow
            icon="bell"
            title={m(msg("Status"))}
            detail={pushStatus.configured ? m(msg("Configured")) : m(msg("Not configured"))}
            accessory={
              <Icon
                name={pushStatus.configured ? "checkmark.circle.fill" : "exclamationmark.triangle"}
                size={16}
                color={pushStatus.configured ? theme.online : theme.warning}
              />
            }
          />
          {pushStatus.projectId !== null && pushStatus.projectId.trim() !== "" ? (
            <>
              <Hairline />
              <GroupedRow title={m(msg("Project ID"))} detail={pushStatus.projectId} />
            </>
          ) : null}
          <Hairline />
          <GroupedRow
            title={m(msg("Registered push devices"))}
            detail={String(pushStatus.deviceCount)}
          />
          <Hairline />
          <GroupedRow
            title={m(msg("Quiet while active"))}
            {...(pushStatus.desktopActiveRecently
              ? { subtitle: m(msg("Desktop active recently")) }
              : {})}
            detail={pushStatus.quietWhileActive ? m(msg("Enabled")) : m(msg("Disabled"))}
          />
        </GroupedSection>
      )}

      {props.canOperate ? (
        <Button
          key="test-push"
          label={sendingTestPush ? m(msg("Sending…")) : m(msg("Send test push"))}
          icon="bell"
          tone="secondary"
          fullWidth
          disabled={sendingTestPush || pushStatus?.configured !== true}
          onPress={handleSendTestPush}
        />
      ) : null}

      {devicesResult._tag === "Failure" && devicesData === null ? (
        <HubErrorCard
          key="devices-error"
          title={m(msg("Could not load paired phone devices"))}
          detail={formatQueryError(devicesResult.cause, m)}
          onRetry={() => appAtomRegistry.refresh(devicesAtom)}
        />
      ) : (
        <GroupedSection
          key="paired-devices"
          title={`${m(msg("Paired phone devices"))} (${devices.length})`}
        >
          {devicesData === null ? (
            <HubLoadingCard label={m(msg("Loading paired devices…"))} />
          ) : devices.length === 0 ? (
            <View layout={{ padding: 18 }}>
              <Text fontSize={14} color={theme.secondary}>
                {m(msg("No phone devices paired yet."))}
              </Text>
            </View>
          ) : (
            devices.map((device, index) => (
              <View key={device.deviceId}>
                {index > 0 ? <Hairline /> : null}
                <PhoneDeviceCard
                  device={device}
                  canOperate={props.canOperate}
                  busy={updatingDeviceId === device.deviceId}
                  onToggleCapability={handleToggleCapability}
                />
              </View>
            ))
          )}
        </GroupedSection>
      )}

      {auditResult._tag === "Failure" && auditData === null ? (
        <HubErrorCard
          key="audit-error"
          title={m(msg("Could not load audit log"))}
          detail={formatQueryError(auditResult.cause, m)}
          onRetry={() => appAtomRegistry.refresh(auditAtom)}
        />
      ) : (
        <GroupedSection
          key="audit-log"
          title={`${m(msg("Recent 24h audit log"))} (${auditEntries.length})`}
        >
          {auditData === null ? (
            <HubLoadingCard label={m(msg("Loading audit log…"))} />
          ) : auditEntries.length === 0 ? (
            <View layout={{ padding: 18 }}>
              <Text fontSize={14} color={theme.secondary}>
                {m(msg("No phone tool calls in the last 24 hours."))}
              </Text>
            </View>
          ) : (
            auditEntries.map((entry, index) => {
              const statusColor = auditStatusColor(entry.status, theme);
              const deviceLabel = deviceLabelById.get(entry.deviceId) ?? entry.deviceId;
              const createdText = formatHubTimestamp(entry.createdAt);
              return (
                <View key={entry.id}>
                  {index > 0 ? <Hairline /> : null}
                  <View
                    layout={{
                      paddingLeft: 16,
                      paddingRight: 16,
                      paddingTop: 12,
                      paddingBottom: 12,
                      gap: 4,
                    }}
                  >
                    <View
                      layout={{
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                      }}
                    >
                      <Text
                        fontSize={14}
                        fontWeight="semibold"
                        color={theme.foreground}
                        numberOfLines={1}
                        layout={{ flex: 1 }}
                      >
                        {actionLabel(entry.action, m)}
                      </Text>
                      <BadgePill label={auditStatusLabel(entry.status, m)} color={statusColor} />
                    </View>
                    <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                      <Text fontSize={12} color={theme.muted} numberOfLines={1}>
                        {deviceLabel}
                      </Text>
                      {createdText !== null ? (
                        <Text fontSize={12} color={theme.muted}>
                          {createdText}
                        </Text>
                      ) : null}
                      <Text fontSize={12} color={theme.muted}>
                        {`${entry.durationMs}ms`}
                      </Text>
                    </View>
                    {entry.error !== null && entry.error.trim() !== "" ? (
                      <Text fontSize={12} color={theme.danger} numberOfLines={2}>
                        {entry.error}
                      </Text>
                    ) : null}
                  </View>
                </View>
              );
            })
          )}
        </GroupedSection>
      )}

      {props.canOperate ? null : (
        <Note key="readonly">{m(msg("You have read-only access on this environment."))}</Note>
      )}
    </SettingsPage>
  );
}
