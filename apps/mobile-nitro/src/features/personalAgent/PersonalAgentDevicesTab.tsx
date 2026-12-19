import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  AuthSettingsWriteScope,
  DEFAULT_DIRECT_PUSH_FEISHU_STATUS,
  type DirectPushFeishuDeliveryMode,
  type DirectPushFeishuReceiveIdType,
  type DirectPushStatus,
  type EnvironmentId,
  type PhoneDeviceAction,
  type PhoneDeviceAuditStatus,
  type PhoneDeviceCapability,
  type PhoneDeviceSummary,
} from "@t3tools/contracts";
import { themeColorWithAlpha } from "@t3tools/shared/mobileTheme";
import { AsyncResult } from "effect/reactivity";
import { msg } from "gt-i18n";
import { useEffect, useState } from "react";
import { Text, TextInput, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { commandError, formatQueryError } from "../../state/forge.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment, useEnvironmentScope } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert, dismissKeyboard, impactHaptic } from "../../ui/uikit.ts";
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

const FEISHU_RECEIVE_ID_TYPES: ReadonlyArray<DirectPushFeishuReceiveIdType> = [
  "open_id",
  "chat_id",
  "user_id",
];

const FEISHU_DELIVERY_MODES: ReadonlyArray<DirectPushFeishuDeliveryMode> = [
  "offline_only",
  "always",
];

function feishuDeliveryModeLabel(
  mode: DirectPushFeishuDeliveryMode,
  m: ReturnType<typeof useMessages>,
): string {
  return mode === "always" ? m(msg("Always")) : m(msg("Only when phone offline"));
}

function FeishuOptionPill(props: {
  readonly label: string;
  readonly selected: boolean;
  readonly disabled: boolean;
  readonly onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <Pressable
      onPress={props.onPress}
      disabled={props.disabled}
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
        background: props.selected ? themeColorWithAlpha(theme.primary, 0.14) : theme.subtle,
        borderColor: props.selected ? themeColorWithAlpha(theme.primary, 0.42) : theme.borderSubtle,
        cornerRadius: 999,
        ...(props.disabled ? { opacity: 0.5 } : {}),
      }}
    >
      <Text
        fontSize={12}
        fontWeight={props.selected ? "semibold" : "medium"}
        color={props.selected ? theme.foreground : theme.muted}
      >
        {props.label}
      </Text>
    </Pressable>
  );
}

function FeishuFormField(props: {
  readonly label: string;
  readonly placeholder: string;
  readonly defaultValue: string;
  readonly onChange: (text: string) => void;
}) {
  const theme = useTheme();
  return (
    <View layout={{ gap: 4 }}>
      <Text fontSize={12} fontWeight="medium" color={theme.muted}>
        {props.label}
      </Text>
      <View
        layout={{ paddingLeft: 12, paddingRight: 12, paddingTop: 6, paddingBottom: 6 }}
        style={{ background: theme.inputBackground, cornerRadius: 10 }}
      >
        <TextInput
          defaultValue={props.defaultValue}
          placeholder={props.placeholder}
          onTextChanged={(c) => props.onChange(c.text)}
          layout={{ height: 34 }}
        />
      </View>
    </View>
  );
}

export function PersonalAgentDevicesTab(props: {
  readonly environmentId: EnvironmentId;
  readonly canOperate: boolean;
}) {
  const theme = useTheme();
  const m = useMessages();
  const canWriteSettings = useEnvironmentScope(props.environmentId, AuthSettingsWriteScope);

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
  const [sendingFeishuTest, setSendingFeishuTest] = useState(false);
  const [savingFeishu, setSavingFeishu] = useState(false);
  const [feishuError, setFeishuError] = useState<string | null>(null);
  const [feishuFormOpen, setFeishuFormOpen] = useState(false);
  const [feishuFormRevision, setFeishuFormRevision] = useState(0);
  const [feishuAppId, setFeishuAppId] = useState("");
  const [feishuAppSecret, setFeishuAppSecret] = useState("");
  const [feishuReceiveIdType, setFeishuReceiveIdType] =
    useState<DirectPushFeishuReceiveIdType>("open_id");
  const [feishuReceiveId, setFeishuReceiveId] = useState("");
  const [feishuDeliveryMode, setFeishuDeliveryMode] =
    useState<DirectPushFeishuDeliveryMode>("offline_only");
  const [feishuExternalBaseUrl, setFeishuExternalBaseUrl] = useState("");
  const [feishuBaseUrl, setFeishuBaseUrl] = useState(DEFAULT_DIRECT_PUSH_FEISHU_STATUS.baseUrl);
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

  const toggleFeishuForm = () => {
    if (feishuFormOpen) {
      setFeishuFormOpen(false);
      setFeishuError(null);
      return;
    }
    const current = pushStatus?.feishu ?? DEFAULT_DIRECT_PUSH_FEISHU_STATUS;
    setFeishuAppId(current.appId ?? "");
    setFeishuAppSecret("");
    setFeishuReceiveIdType(current.receiveIdType);
    setFeishuReceiveId(current.receiveId ?? "");
    setFeishuDeliveryMode(current.deliveryMode);
    setFeishuExternalBaseUrl(current.externalBaseUrl ?? "");
    setFeishuBaseUrl(current.baseUrl || DEFAULT_DIRECT_PUSH_FEISHU_STATUS.baseUrl);
    setFeishuError(null);
    setFeishuFormRevision((rev) => rev + 1);
    setFeishuFormOpen(true);
  };

  const handleSaveFeishu = () => {
    if (!canWriteSettings || savingFeishu) return;
    const appId = feishuAppId.trim();
    const appSecret = feishuAppSecret.trim();
    const receiveId = feishuReceiveId.trim();
    const hasExistingSecret = pushStatus?.feishu.hasAppSecret === true;
    if (!appId) {
      setFeishuError(m(msg("App ID is required.")));
      return;
    }
    if (!hasExistingSecret && !appSecret) {
      setFeishuError(m(msg("App Secret is required.")));
      return;
    }
    if (!receiveId) {
      setFeishuError(m(msg("Receive ID is required.")));
      return;
    }
    dismissKeyboard();
    setSavingFeishu(true);
    setFeishuError(null);
    setActionError(null);
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.setDirectPushFeishuConfig,
      {
        environmentId: props.environmentId,
        input: {
          enabled: true,
          appId,
          ...(appSecret ? { appSecret } : {}),
          receiveIdType: feishuReceiveIdType,
          receiveId,
          baseUrl: feishuBaseUrl.trim() || DEFAULT_DIRECT_PUSH_FEISHU_STATUS.baseUrl,
          externalBaseUrl: feishuExternalBaseUrl.trim() || null,
          deliveryMode: feishuDeliveryMode,
        },
      },
      { reportFailure: false },
    ).then((result) => {
      setSavingFeishu(false);
      const failure = commandError(result, m);
      if (failure !== null || result._tag !== "Success") {
        setFeishuError(failure ?? m(msg("Could not save Feishu bot configuration.")));
        return;
      }
      impactHaptic();
      setPushStatus(result.value);
      setPushError(null);
      setFeishuAppSecret("");
      setFeishuFormOpen(false);
      setFeishuFormRevision((rev) => rev + 1);
      alert(m(msg("Saved")), m(msg("Feishu bot configuration updated.")));
    });
  };

  const handleDisableFeishu = () => {
    if (!canWriteSettings || savingFeishu) return;
    dismissKeyboard();
    setSavingFeishu(true);
    setFeishuError(null);
    setActionError(null);
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.setDirectPushFeishuConfig,
      {
        environmentId: props.environmentId,
        input: {
          enabled: false,
          appId: null,
          appSecret: null,
          receiveId: null,
          externalBaseUrl: null,
        },
      },
      { reportFailure: false },
    ).then((result) => {
      setSavingFeishu(false);
      const failure = commandError(result, m);
      if (failure !== null || result._tag !== "Success") {
        setFeishuError(failure ?? m(msg("Could not clear Feishu bot configuration.")));
        return;
      }
      impactHaptic();
      setPushStatus(result.value);
      setPushError(null);
      setFeishuAppId("");
      setFeishuAppSecret("");
      setFeishuReceiveId("");
      setFeishuExternalBaseUrl("");
      setFeishuBaseUrl(DEFAULT_DIRECT_PUSH_FEISHU_STATUS.baseUrl);
      setFeishuFormOpen(false);
      setFeishuFormRevision((rev) => rev + 1);
      alert(m(msg("Disabled")), m(msg("Feishu bot configuration cleared.")));
    });
  };

  const handleSendFeishuTest = () => {
    if (!props.canOperate || sendingFeishuTest || pushStatus?.feishu.configured !== true) return;
    setSendingFeishuTest(true);
    setActionError(null);
    setFeishuError(null);
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.sendDirectPushFeishuTest,
      { environmentId: props.environmentId, input: {} },
      { reportFailure: false },
    ).then((result) => {
      setSendingFeishuTest(false);
      const failure = commandError(result, m);
      if (failure !== null || result._tag !== "Success") {
        setFeishuError(failure ?? m(msg("Could not send Feishu test card.")));
        return;
      }
      impactHaptic();
      alert(
        m(msg("Feishu test card sent")),
        m(msg`Delivered ${{ count: result.value.sent }} card(s).`),
      );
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

      {pushStatus === null ? null : (
        <GroupedSection key="feishu-bot" title={m(msg("Feishu Bot App"))}>
          <GroupedRow
            icon="bubble.left"
            title={m(msg("Status"))}
            detail={pushStatus.feishu.configured ? m(msg("Configured")) : m(msg("Not configured"))}
            accessory={
              <Icon
                name={
                  pushStatus.feishu.configured
                    ? "checkmark.circle.fill"
                    : "exclamationmark.triangle"
                }
                size={16}
                color={pushStatus.feishu.configured ? theme.online : theme.warning}
              />
            }
          />
          <Hairline />
          <GroupedRow
            title={m(msg("Mobile online"))}
            detail={String(pushStatus.onlineMobileCount)}
          />
          <Hairline />
          <GroupedRow
            title={m(msg("Delivery mode"))}
            detail={feishuDeliveryModeLabel(pushStatus.feishu.deliveryMode, m)}
          />
          {pushStatus.feishu.receiveId !== null && pushStatus.feishu.receiveId.trim() !== "" ? (
            <>
              <Hairline />
              <GroupedRow
                title={m(msg("Target"))}
                detail={`${pushStatus.feishu.receiveIdType}: ${pushStatus.feishu.receiveId}`}
              />
            </>
          ) : null}
          {canWriteSettings ? (
            <>
              <Hairline />
              <View layout={{ padding: 14, gap: 10 }}>
                <Button
                  label={feishuFormOpen ? m(msg("Hide form")) : m(msg("Configure Feishu bot"))}
                  icon={feishuFormOpen ? "chevron.up" : "gearshape"}
                  tone="secondary"
                  compact
                  fullWidth
                  disabled={savingFeishu}
                  onPress={toggleFeishuForm}
                />
                {feishuFormOpen ? (
                  <View key={`feishu-form-${feishuFormRevision}`} layout={{ gap: 10 }}>
                    <FeishuFormField
                      label={m(msg("App ID"))}
                      placeholder={m(msg("App ID"))}
                      defaultValue={feishuAppId}
                      onChange={setFeishuAppId}
                    />
                    <FeishuFormField
                      label={m(msg("App Secret"))}
                      placeholder={
                        pushStatus.feishu.hasAppSecret
                          ? m(msg("Leave blank to keep existing secret"))
                          : m(msg("App Secret"))
                      }
                      defaultValue={feishuAppSecret}
                      onChange={setFeishuAppSecret}
                    />
                    <View layout={{ gap: 6 }}>
                      <Text fontSize={12} fontWeight="medium" color={theme.muted}>
                        {m(msg("Receive ID type"))}
                      </Text>
                      <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                        {FEISHU_RECEIVE_ID_TYPES.map((idType) => (
                          <FeishuOptionPill
                            key={idType}
                            label={idType}
                            selected={feishuReceiveIdType === idType}
                            disabled={savingFeishu}
                            onPress={() => setFeishuReceiveIdType(idType)}
                          />
                        ))}
                      </View>
                    </View>
                    <FeishuFormField
                      label={m(msg("Receive ID"))}
                      placeholder={m(msg("Receive ID"))}
                      defaultValue={feishuReceiveId}
                      onChange={setFeishuReceiveId}
                    />
                    <View layout={{ gap: 6 }}>
                      <Text fontSize={12} fontWeight="medium" color={theme.muted}>
                        {m(msg("Delivery mode"))}
                      </Text>
                      <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                        {FEISHU_DELIVERY_MODES.map((mode) => (
                          <FeishuOptionPill
                            key={mode}
                            label={feishuDeliveryModeLabel(mode, m)}
                            selected={feishuDeliveryMode === mode}
                            disabled={savingFeishu}
                            onPress={() => setFeishuDeliveryMode(mode)}
                          />
                        ))}
                      </View>
                    </View>
                    <FeishuFormField
                      label={m(msg("T3 external URL (optional)"))}
                      placeholder={m(msg("https://t3.example.com"))}
                      defaultValue={feishuExternalBaseUrl}
                      onChange={setFeishuExternalBaseUrl}
                    />
                    <FeishuFormField
                      label={m(msg("Feishu API base URL"))}
                      placeholder={DEFAULT_DIRECT_PUSH_FEISHU_STATUS.baseUrl}
                      defaultValue={feishuBaseUrl}
                      onChange={setFeishuBaseUrl}
                    />
                    {feishuError !== null ? (
                      <Text fontSize={13} color={theme.danger} numberOfLines={0}>
                        {feishuError}
                      </Text>
                    ) : null}
                    <Button
                      label={savingFeishu ? m(msg("Saving…")) : m(msg("Save Feishu bot"))}
                      icon="checkmark"
                      tone="primary"
                      compact
                      fullWidth
                      disabled={savingFeishu}
                      onPress={handleSaveFeishu}
                    />
                  </View>
                ) : feishuError !== null ? (
                  <Text fontSize={13} color={theme.danger} numberOfLines={0}>
                    {feishuError}
                  </Text>
                ) : null}
              </View>
            </>
          ) : feishuError !== null ? (
            <>
              <Hairline />
              <View layout={{ padding: 14 }}>
                <Text fontSize={13} color={theme.danger} numberOfLines={0}>
                  {feishuError}
                </Text>
              </View>
            </>
          ) : null}
        </GroupedSection>
      )}

      {pushStatus !== null &&
      (props.canOperate || (canWriteSettings && pushStatus.feishu.configured)) ? (
        <View key="feishu-actions" layout={{ gap: 8 }}>
          {props.canOperate ? (
            <Button
              label={sendingFeishuTest ? m(msg("Sending…")) : m(msg("Send test card"))}
              icon="bubble.left"
              tone="secondary"
              fullWidth
              disabled={sendingFeishuTest || !pushStatus.feishu.configured}
              onPress={handleSendFeishuTest}
            />
          ) : null}
          {canWriteSettings && pushStatus.feishu.configured ? (
            <Button
              label={m(msg("Disable & clear"))}
              icon="trash"
              tone="danger"
              fullWidth
              disabled={savingFeishu}
              onPress={handleDisableFeishu}
            />
          ) : null}
        </View>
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
