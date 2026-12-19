import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
  DEFAULT_DIRECT_PUSH_FEISHU_STATUS,
  type DirectPushFeishuDeliveryMode,
  type DirectPushFeishuReceiveIdType,
  type DirectPushFeishuStatus,
  type DirectPushStatus,
  type EnvironmentId,
  type PhoneDeviceAuditStatus,
  type PhoneDeviceCapability,
  type PhoneDeviceSummary,
} from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import {
  BellIcon,
  BotIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClipboardListIcon,
  KeyRoundIcon,
  RefreshCwIcon,
  SendIcon,
  SmartphoneIcon,
  Trash2Icon,
} from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";

import { cn } from "~/lib/utils";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { formatPersonalDuration, formatPersonalIsoTimestamp } from "./personalAgentHub.logic";

const ALL_PHONE_CAPABILITIES: ReadonlyArray<PhoneDeviceCapability> = [
  "calendar.read",
  "calendar.write",
  "contacts.read",
  "location.read",
  "alarms.manage",
  "clipboard.read",
  "clipboard.write",
];

function auditStatusBadgeVariant(
  status: PhoneDeviceAuditStatus,
): "success" | "info" | "error" | "warning" | "outline" {
  if (status === "completed") return "success";
  if (status === "pending") return "info";
  if (status === "expired") return "warning";
  if (status === "failed" || status === "denied") return "error";
  return "outline";
}

export function PersonalDevicesTab({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const m = useMessages();
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canWriteSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);

  const overviewQuery = useEnvironmentQuery(
    serverEnvironment.personalAgentHubOverview({ environmentId, input: {} }),
  );
  const devicesQuery = useEnvironmentQuery(
    serverEnvironment.phoneDevices({ environmentId, input: {} }),
  );
  const auditLogsQuery = useEnvironmentQuery(
    serverEnvironment.phoneDeviceAuditLogs({ environmentId, input: {} }),
  );

  const fetchPushStatus = useAtomCommand(serverEnvironment.getDirectPushStatus, {
    reportFailure: false,
  });
  const setServiceAccount = useAtomCommand(serverEnvironment.setDirectPushServiceAccount, {
    reportFailure: false,
  });
  const setFeishuConfig = useAtomCommand(serverEnvironment.setDirectPushFeishuConfig, {
    reportFailure: false,
  });
  const sendTestPush = useAtomCommand(serverEnvironment.sendDirectPushTest, {
    reportFailure: false,
  });
  const sendFeishuTest = useAtomCommand(serverEnvironment.sendDirectPushFeishuTest, {
    reportFailure: false,
  });
  const updateSettings = useAtomCommand(serverEnvironment.updatePersonalAgentSettings, {
    reportFailure: false,
  });
  const updateDeviceGrants = useAtomCommand(serverEnvironment.updatePhoneDeviceGrants, {
    reportFailure: false,
  });

  const [pushStatus, setPushStatus] = useState<DirectPushStatus | null>(null);
  const [pushLoading, setPushLoading] = useState(true);
  const [pushError, setPushError] = useState<string | null>(null);
  const [showServiceAccountForm, setShowServiceAccountForm] = useState(false);
  const [serviceAccountDraft, setServiceAccountDraft] = useState("");
  const [savingServiceAccount, setSavingServiceAccount] = useState(false);
  const [sendingTestPush, setSendingTestPush] = useState(false);
  const [showFeishuForm, setShowFeishuForm] = useState(false);
  const [feishuAppIdDraft, setFeishuAppIdDraft] = useState("");
  const [feishuAppSecretDraft, setFeishuAppSecretDraft] = useState("");
  const [feishuReceiveIdTypeDraft, setFeishuReceiveIdTypeDraft] =
    useState<DirectPushFeishuReceiveIdType>(DEFAULT_DIRECT_PUSH_FEISHU_STATUS.receiveIdType);
  const [feishuReceiveIdDraft, setFeishuReceiveIdDraft] = useState("");
  const [feishuBaseUrlDraft, setFeishuBaseUrlDraft] = useState(
    DEFAULT_DIRECT_PUSH_FEISHU_STATUS.baseUrl,
  );
  const [feishuExternalBaseUrlDraft, setFeishuExternalBaseUrlDraft] = useState("");
  const [feishuDeliveryModeDraft, setFeishuDeliveryModeDraft] =
    useState<DirectPushFeishuDeliveryMode>(DEFAULT_DIRECT_PUSH_FEISHU_STATUS.deliveryMode);
  const [savingFeishuConfig, setSavingFeishuConfig] = useState(false);
  const [sendingFeishuTest, setSendingFeishuTest] = useState(false);
  const [savingQuietPush, setSavingQuietPush] = useState(false);
  const [busyGrantKey, setBusyGrantKey] = useState<string | null>(null);

  const hydrateFeishuDraft = (feishu: DirectPushFeishuStatus) => {
    setFeishuAppIdDraft(feishu.appId ?? "");
    setFeishuAppSecretDraft("");
    setFeishuReceiveIdTypeDraft(feishu.receiveIdType);
    setFeishuReceiveIdDraft(feishu.receiveId ?? "");
    setFeishuBaseUrlDraft(feishu.baseUrl || DEFAULT_DIRECT_PUSH_FEISHU_STATUS.baseUrl);
    setFeishuExternalBaseUrlDraft(feishu.externalBaseUrl ?? "");
    setFeishuDeliveryModeDraft(feishu.deliveryMode);
  };

  const refreshPushStatus = async () => {
    setPushLoading(true);
    setPushError(null);
    const result = await fetchPushStatus({ environmentId, input: {} });
    setPushLoading(false);
    if (result._tag !== "Success") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        setPushError(thrownErrorMessage(error, m) ?? gt`Could not load direct push status.`);
      }
      return;
    }
    setPushStatus(result.value);
  };

  const startPushLoad = useEffectEvent(() =>
    fetchPushStatus({ environmentId, input: {} }).then((result) => {
      setPushLoading(false);
      if (result._tag !== "Success") {
        if (!isAtomCommandInterrupted(result)) {
          const error = squashAtomCommandFailure(result);
          setPushError(thrownErrorMessage(error, m) ?? gt`Could not load direct push status.`);
        }
        return;
      }
      setPushStatus(result.value);
    }),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads direct push status on mount for the selected environment
  useEffect(() => {
    void startPushLoad();
  }, []);

  const capabilityLabel = (capability: PhoneDeviceCapability): string => {
    switch (capability) {
      case "calendar.read":
        return gt`Read calendar`;
      case "calendar.write":
        return gt`Create calendar events`;
      case "contacts.read":
        return gt`Search contacts`;
      case "location.read":
        return gt`Read location`;
      case "alarms.manage":
        return gt`Alarms & timers`;
      case "clipboard.read":
        return gt`Read clipboard`;
      case "clipboard.write":
        return gt`Write clipboard`;
    }
  };

  const auditStatusLabel = (status: PhoneDeviceAuditStatus): string => {
    switch (status) {
      case "completed":
        return gt`Completed`;
      case "pending":
        return gt`Pending`;
      case "failed":
        return gt`Failed`;
      case "expired":
        return gt`Expired`;
      case "denied":
        return gt`Denied`;
    }
  };

  const handleToggleQuietPush = async (checked: boolean) => {
    if (!canOperate || savingQuietPush) return;
    setSavingQuietPush(true);
    const result = await updateSettings({
      environmentId,
      input: {
        patch: {
          quietPushWhileActive: checked,
        },
      },
    });
    setSavingQuietPush(false);
    if (result._tag !== "Success") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Failed to update quiet push setting`,
          description: thrownErrorMessage(error, m) ?? gt`Please try again.`,
        });
      }
      return;
    }
    overviewQuery.refresh();
    void refreshPushStatus();
    toastManager.add({
      type: "success",
      title: checked
        ? gt`Phone alerts silenced while active on desktop`
        : gt`Phone alerts enabled even while active on desktop`,
    });
  };

  const handleSaveServiceAccount = async () => {
    if (!canWriteSettings || savingServiceAccount) return;
    const trimmed = serviceAccountDraft.trim();
    if (!trimmed) {
      toastManager.add({
        type: "warning",
        title: gt`Service account JSON required`,
        description: gt`Paste your Firebase service account JSON before saving.`,
      });
      return;
    }
    setSavingServiceAccount(true);
    const result = await setServiceAccount({
      environmentId,
      input: { serviceAccountJson: trimmed },
    });
    setSavingServiceAccount(false);
    if (result._tag !== "Success") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Failed to save Firebase service account`,
          description: thrownErrorMessage(error, m) ?? gt`Please check the JSON format.`,
        });
      }
      return;
    }
    setPushStatus(result.value);
    setServiceAccountDraft("");
    setShowServiceAccountForm(false);
    overviewQuery.refresh();
    toastManager.add({
      type: "success",
      title: gt`Firebase service account saved`,
    });
  };

  const handleClearServiceAccount = async () => {
    if (!canWriteSettings || savingServiceAccount) return;
    setSavingServiceAccount(true);
    const result = await setServiceAccount({
      environmentId,
      input: { serviceAccountJson: null },
    });
    setSavingServiceAccount(false);
    if (result._tag !== "Success") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Failed to clear Firebase service account`,
          description: thrownErrorMessage(error, m) ?? gt`Please try again.`,
        });
      }
      return;
    }
    setPushStatus(result.value);
    setServiceAccountDraft("");
    overviewQuery.refresh();
    toastManager.add({
      type: "success",
      title: gt`Firebase service account cleared`,
    });
  };

  const handleSendTestPush = async () => {
    if (!canOperate || sendingTestPush) return;
    setSendingTestPush(true);
    const result = await sendTestPush({ environmentId, input: {} });
    setSendingTestPush(false);
    if (result._tag !== "Success") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Failed to send test push`,
          description: thrownErrorMessage(error, m) ?? gt`Please try again.`,
        });
      }
      return;
    }
    void refreshPushStatus();
    toastManager.add({
      type: result.value.sent > 0 ? "success" : "info",
      title: gt`Test push processed`,
      description: gt`Delivered to ${{ sent: result.value.sent }} device(s), pruned ${{ pruned: result.value.pruned }}.`,
    });
  };

  const handleToggleFeishuForm = () => {
    if (!showFeishuForm && pushStatus) {
      hydrateFeishuDraft(pushStatus.feishu);
    }
    setShowFeishuForm((current) => !current);
  };

  const handleSaveFeishuConfig = async () => {
    if (!canWriteSettings || savingFeishuConfig) return;
    const trimmedAppId = feishuAppIdDraft.trim();
    const trimmedAppSecret = feishuAppSecretDraft.trim();
    const trimmedReceiveId = feishuReceiveIdDraft.trim();
    const trimmedBaseUrl = feishuBaseUrlDraft.trim();
    const trimmedExternalBaseUrl = feishuExternalBaseUrlDraft.trim();

    if (!trimmedAppId) {
      toastManager.add({
        type: "warning",
        title: gt`App ID required`,
        description: gt`Enter your Feishu bot App ID before saving.`,
      });
      return;
    }
    if (!trimmedReceiveId) {
      toastManager.add({
        type: "warning",
        title: gt`Receive ID required`,
        description: gt`Enter the target open_id, chat_id, or user_id before saving.`,
      });
      return;
    }
    const existingFeishu = pushStatus?.feishu;
    const canReuseSecret =
      Boolean(existingFeishu?.hasAppSecret) && trimmedAppId === (existingFeishu?.appId ?? "");
    if (!trimmedAppSecret && !canReuseSecret) {
      toastManager.add({
        type: "warning",
        title: gt`App Secret required`,
        description: gt`Enter the Feishu bot App Secret for this App ID.`,
      });
      return;
    }

    setSavingFeishuConfig(true);
    const result = await setFeishuConfig({
      environmentId,
      input: {
        enabled: true,
        appId: trimmedAppId,
        ...(trimmedAppSecret ? { appSecret: trimmedAppSecret } : {}),
        receiveIdType: feishuReceiveIdTypeDraft,
        receiveId: trimmedReceiveId,
        baseUrl: trimmedBaseUrl || DEFAULT_DIRECT_PUSH_FEISHU_STATUS.baseUrl,
        externalBaseUrl: trimmedExternalBaseUrl || null,
        deliveryMode: feishuDeliveryModeDraft,
      },
    });
    setSavingFeishuConfig(false);
    if (result._tag !== "Success") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Failed to save Feishu bot configuration`,
          description: thrownErrorMessage(error, m) ?? gt`Please check the configuration values.`,
        });
      }
      return;
    }
    setPushStatus(result.value);
    hydrateFeishuDraft(result.value.feishu);
    setShowFeishuForm(false);
    overviewQuery.refresh();
    toastManager.add({
      type: "success",
      title: gt`Feishu bot configuration saved`,
    });
  };

  const handleClearFeishuConfig = async () => {
    if (!canWriteSettings || savingFeishuConfig) return;
    setSavingFeishuConfig(true);
    const result = await setFeishuConfig({
      environmentId,
      input: { enabled: false },
    });
    setSavingFeishuConfig(false);
    if (result._tag !== "Success") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Failed to clear Feishu bot configuration`,
          description: thrownErrorMessage(error, m) ?? gt`Please try again.`,
        });
      }
      return;
    }
    setPushStatus(result.value);
    hydrateFeishuDraft(result.value.feishu);
    setShowFeishuForm(false);
    overviewQuery.refresh();
    toastManager.add({
      type: "success",
      title: gt`Feishu bot configuration cleared`,
    });
  };

  const handleSendFeishuTest = async () => {
    if (!canOperate || sendingFeishuTest) return;
    setSendingFeishuTest(true);
    const result = await sendFeishuTest({ environmentId, input: {} });
    setSendingFeishuTest(false);
    if (result._tag !== "Success") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Failed to send Feishu test card`,
          description: thrownErrorMessage(error, m) ?? gt`Please try again.`,
        });
      }
      return;
    }
    void refreshPushStatus();
    toastManager.add({
      type: result.value.sent > 0 ? "success" : "info",
      title: gt`Feishu test card processed`,
      description: gt`Delivered ${{ sent: result.value.sent }} card(s), pruned ${{ pruned: result.value.pruned }}.`,
    });
  };

  const feishuReceiveIdTypeLabel = (type: DirectPushFeishuReceiveIdType): string => {
    switch (type) {
      case "open_id":
        return gt`Open ID (open_id)`;
      case "chat_id":
        return gt`Chat ID (chat_id)`;
      case "user_id":
        return gt`User ID (user_id)`;
    }
  };

  const feishuDeliveryModeOptionLabel = (mode: DirectPushFeishuDeliveryMode): string => {
    switch (mode) {
      case "offline_only":
        return gt`Only when phone offline`;
      case "always":
        return gt`Always send`;
    }
  };

  const handleToggleDeviceCapability = async (
    device: PhoneDeviceSummary,
    capability: PhoneDeviceCapability,
    enabled: boolean,
  ) => {
    if (!canOperate || busyGrantKey !== null) return;
    const key = `${device.deviceId}:${capability}`;
    const nextDisabled = enabled
      ? device.disabledCapabilities.filter((entry) => entry !== capability)
      : [...new Set([...device.disabledCapabilities, capability])];
    setBusyGrantKey(key);
    const result = await updateDeviceGrants({
      environmentId,
      input: {
        deviceId: device.deviceId,
        disabledCapabilities: nextDisabled,
      },
    });
    setBusyGrantKey(null);
    if (result._tag !== "Success") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Failed to update device permission`,
          description: thrownErrorMessage(error, m) ?? gt`Please try again.`,
        });
      }
      return;
    }
    devicesQuery.refresh();
    auditLogsQuery.refresh();
    toastManager.add({
      type: "success",
      title: enabled
        ? gt`Allowed ${{ cap: capability }} on ${{ device: device.label || device.deviceId }}`
        : gt`Revoked ${{ cap: capability }} on ${{ device: device.label || device.deviceId }}`,
    });
  };

  const quietPushChecked =
    pushStatus?.quietWhileActive ?? overviewQuery.data?.settings.quietPushWhileActive ?? false;
  const devices = devicesQuery.data?.devices ?? [];
  const auditEntries = auditLogsQuery.data?.entries ?? [];
  const deviceLabelById = new Map(
    devices.map((device) => [device.deviceId, device.label.trim() || device.deviceId]),
  );

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 p-6">
      <section className="space-y-4 rounded-xl border bg-card p-5">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b pb-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <BellIcon className="size-4 text-muted-foreground" />
              <h2 className="text-base font-semibold text-foreground">{gt`Direct Push (FCM)`}</h2>
              {pushStatus ? (
                <Badge size="sm" variant={pushStatus.configured ? "success" : "outline"}>
                  {pushStatus.configured ? gt`Configured` : gt`Not configured`}
                </Badge>
              ) : null}
              {pushStatus?.desktopActiveRecently ? (
                <Badge size="sm" variant="info">
                  {gt`Desktop active`}
                </Badge>
              ) : null}
            </div>
            <p className="text-xs text-muted-foreground">
              {gt`Configure direct Firebase Cloud Messaging delivery for mobile approvals, alerts, and wakeups.`}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="xs"
              variant="outline"
              disabled={pushLoading}
              onClick={() => void refreshPushStatus()}
            >
              <RefreshCwIcon />
              <span>{gt`Refresh`}</span>
            </Button>
            <Button
              size="xs"
              disabled={!canOperate || sendingTestPush || !pushStatus?.configured}
              onClick={() => void handleSendTestPush()}
            >
              {sendingTestPush ? <Spinner className="size-3.5" /> : <SendIcon />}
              <span>{sendingTestPush ? gt`Sending…` : gt`Send test push`}</span>
            </Button>
          </div>
        </div>

        {pushError !== null && pushStatus === null ? (
          <Alert variant="error" size="compact">
            <AlertTitle>{gt`Could not load direct push status`}</AlertTitle>
            <AlertDescription>
              <span>{pushError}</span>
              <div>
                <Button size="xs" variant="outline" onClick={() => void refreshPushStatus()}>
                  <RefreshCwIcon />
                  {gt`Retry`}
                </Button>
              </div>
            </AlertDescription>
          </Alert>
        ) : pushLoading && pushStatus === null ? (
          <div className="flex items-center gap-2 py-2 text-sm text-muted-foreground" role="status">
            <Spinner className="size-4" />
            <span>{gt`Checking direct push configuration…`}</span>
          </div>
        ) : pushStatus ? (
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="rounded-lg border px-3.5 py-2.5">
                <p className="text-xs text-muted-foreground">{gt`Firebase project`}</p>
                <p className="truncate font-mono text-sm font-medium text-foreground">
                  {pushStatus.projectId ?? gt`Not set`}
                </p>
              </div>
              <div className="rounded-lg border px-3.5 py-2.5">
                <p className="text-xs text-muted-foreground">{gt`Registered push devices`}</p>
                <p className="text-sm font-medium text-foreground tabular-nums">
                  {pushStatus.deviceCount}
                </p>
              </div>
              <div className="rounded-lg border px-3.5 py-2.5">
                <p className="text-xs text-muted-foreground">{gt`Desktop presence`}</p>
                <p className="text-sm font-medium text-foreground">
                  {pushStatus.desktopActiveRecently ? gt`Active recently` : gt`Idle`}
                </p>
              </div>
            </div>

            <div className="flex items-center justify-between gap-3 rounded-lg border px-3.5 py-2.5">
              <div className="min-w-0">
                <p className="text-sm font-medium text-foreground">
                  {gt`Silence phone alerts while active on desktop`}
                </p>
                <p className="text-xs text-muted-foreground">
                  {gt`Routine completion pushes are suppressed while desktop or web is active. Urgent approval requests always deliver.`}
                </p>
              </div>
              <Switch
                checked={quietPushChecked}
                disabled={!canOperate || savingQuietPush}
                aria-label={gt`Silence phone alerts while active on desktop`}
                onCheckedChange={(checked) => void handleToggleQuietPush(checked)}
              />
            </div>

            {pushStatus.devices.length > 0 ? (
              <div className="space-y-2">
                <p className="text-xs font-medium text-muted-foreground">
                  {gt`Push-registered endpoints`}
                </p>
                <ul className="divide-y divide-border/70 rounded-lg border">
                  {pushStatus.devices.map((device) => (
                    <li
                      key={device.deviceId}
                      className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 text-xs"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="truncate font-medium text-foreground">
                          {device.label?.trim() || device.deviceId}
                        </span>
                        <Badge size="sm" variant="outline">
                          {device.platform === "android" ? gt`Android` : gt`iOS`}
                        </Badge>
                        {device.appVersion ? (
                          <span className="font-mono text-muted-foreground">
                            {device.appVersion}
                          </span>
                        ) : null}
                      </div>
                      <span className="text-muted-foreground tabular-nums">
                        {formatPersonalIsoTimestamp(device.updatedAt)}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            <div className="space-y-3 rounded-lg border p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setShowServiceAccountForm((current) => !current)}
                  className="inline-flex cursor-pointer items-center gap-1.5 text-sm font-medium text-foreground outline-none focus-visible:underline"
                >
                  {showServiceAccountForm ? (
                    <ChevronDownIcon className="size-4 text-muted-foreground" />
                  ) : (
                    <ChevronRightIcon className="size-4 text-muted-foreground" />
                  )}
                  <KeyRoundIcon className="size-3.5 text-muted-foreground" />
                  <span>{gt`Firebase Service Account JSON`}</span>
                </button>

                {pushStatus.configured ? (
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={!canWriteSettings || savingServiceAccount}
                    onClick={() => void handleClearServiceAccount()}
                  >
                    <Trash2Icon />
                    <span>{gt`Clear`}</span>
                  </Button>
                ) : null}
              </div>

              {showServiceAccountForm ? (
                <div className="space-y-2.5 pt-1">
                  {!canWriteSettings ? (
                    <Alert variant="info" size="compact">
                      <AlertDescription>
                        {gt`Settings write permission is required to modify Firebase credentials.`}
                      </AlertDescription>
                    </Alert>
                  ) : null}
                  <Textarea
                    rows={5}
                    disabled={!canWriteSettings || savingServiceAccount}
                    value={serviceAccountDraft}
                    onChange={(event) => setServiceAccountDraft(event.target.value)}
                    placeholder={gt`Paste Firebase service account JSON containing project_id, client_email, and private_key…`}
                  />
                  <div className="flex items-center justify-end gap-2">
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={savingServiceAccount}
                      onClick={() => {
                        setServiceAccountDraft("");
                        setShowServiceAccountForm(false);
                      }}
                    >
                      {gt`Cancel`}
                    </Button>
                    <Button
                      size="xs"
                      disabled={
                        !canWriteSettings || savingServiceAccount || !serviceAccountDraft.trim()
                      }
                      onClick={() => void handleSaveServiceAccount()}
                    >
                      {savingServiceAccount ? gt`Saving…` : gt`Save service account`}
                    </Button>
                  </div>
                </div>
              ) : null}
            </div>
          </div>
        ) : null}
      </section>

      <section className="space-y-4 rounded-xl border bg-card p-5">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b pb-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <BotIcon className="size-4 text-muted-foreground" />
              <h2 className="text-base font-semibold text-foreground">
                {gt`Feishu Bot App (Offline Fallback)`}
              </h2>
              {pushStatus ? (
                <Badge size="sm" variant={pushStatus.feishu.configured ? "success" : "outline"}>
                  {pushStatus.feishu.configured ? gt`Configured` : gt`Not configured`}
                </Badge>
              ) : null}
              {pushStatus ? (
                <Badge size="sm" variant={pushStatus.onlineMobileCount > 0 ? "info" : "outline"}>
                  {pushStatus.onlineMobileCount > 0
                    ? gt`Mobile online: ${{ count: pushStatus.onlineMobileCount }}`
                    : gt`Mobile offline`}
                </Badge>
              ) : null}
            </div>
            <p className="text-xs text-muted-foreground">
              {gt`Send interactive Feishu cards as a fallback when no mobile client is connected.`}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="xs"
              variant="outline"
              disabled={pushLoading}
              onClick={() => void refreshPushStatus()}
            >
              <RefreshCwIcon />
              <span>{gt`Refresh`}</span>
            </Button>
            <Button
              size="xs"
              disabled={!canOperate || sendingFeishuTest || !pushStatus?.feishu.configured}
              onClick={() => void handleSendFeishuTest()}
            >
              {sendingFeishuTest ? <Spinner className="size-3.5" /> : <SendIcon />}
              <span>{sendingFeishuTest ? gt`Sending…` : gt`Send test card`}</span>
            </Button>
          </div>
        </div>

        {pushError !== null && pushStatus === null ? (
          <Alert variant="error" size="compact">
            <AlertTitle>{gt`Could not load Feishu bot status`}</AlertTitle>
            <AlertDescription>
              <span>{pushError}</span>
              <div>
                <Button size="xs" variant="outline" onClick={() => void refreshPushStatus()}>
                  <RefreshCwIcon />
                  {gt`Retry`}
                </Button>
              </div>
            </AlertDescription>
          </Alert>
        ) : pushLoading && pushStatus === null ? (
          <div className="flex items-center gap-2 py-2 text-sm text-muted-foreground" role="status">
            <Spinner className="size-4" />
            <span>{gt`Checking Feishu bot configuration…`}</span>
          </div>
        ) : pushStatus ? (
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="rounded-lg border px-3.5 py-2.5">
                <p className="text-xs text-muted-foreground">{gt`Delivery mode`}</p>
                <p className="text-sm font-medium text-foreground">
                  {pushStatus.feishu.deliveryMode === "offline_only"
                    ? gt`Only when phone offline`
                    : gt`Always`}
                </p>
              </div>
              <div className="rounded-lg border px-3.5 py-2.5">
                <p className="text-xs text-muted-foreground">{gt`Target`}</p>
                <p className="truncate font-mono text-sm font-medium text-foreground">
                  {pushStatus.feishu.receiveId
                    ? `${pushStatus.feishu.receiveIdType}: ${pushStatus.feishu.receiveId}`
                    : gt`Not set`}
                </p>
              </div>
              <div className="rounded-lg border px-3.5 py-2.5">
                <p className="text-xs text-muted-foreground">{gt`Online mobile devices`}</p>
                <p className="text-sm font-medium text-foreground tabular-nums">
                  {pushStatus.onlineMobileCount}
                </p>
              </div>
            </div>

            <div className="space-y-3 rounded-lg border p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={handleToggleFeishuForm}
                  className="inline-flex cursor-pointer items-center gap-1.5 text-sm font-medium text-foreground outline-none focus-visible:underline"
                >
                  {showFeishuForm ? (
                    <ChevronDownIcon className="size-4 text-muted-foreground" />
                  ) : (
                    <ChevronRightIcon className="size-4 text-muted-foreground" />
                  )}
                  <KeyRoundIcon className="size-3.5 text-muted-foreground" />
                  <span>
                    {pushStatus.feishu.configured
                      ? gt`Edit configuration`
                      : gt`Configure Feishu bot`}
                  </span>
                </button>

                {pushStatus.feishu.configured ? (
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={!canWriteSettings || savingFeishuConfig}
                    onClick={() => void handleClearFeishuConfig()}
                  >
                    <Trash2Icon />
                    <span>{gt`Disable & clear`}</span>
                  </Button>
                ) : null}
              </div>

              {showFeishuForm ? (
                <div className="space-y-3 pt-1">
                  {!canWriteSettings ? (
                    <Alert variant="info" size="compact">
                      <AlertDescription>
                        {gt`Settings write permission is required to modify Feishu bot credentials.`}
                      </AlertDescription>
                    </Alert>
                  ) : null}

                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="flex flex-col gap-1.5">
                      <span className="text-xs font-medium text-foreground">{gt`App ID`}</span>
                      <Input
                        font="mono"
                        disabled={!canWriteSettings || savingFeishuConfig}
                        value={feishuAppIdDraft}
                        onChange={(event) => setFeishuAppIdDraft(event.target.value)}
                        placeholder="cli_..."
                      />
                    </label>

                    <label className="flex flex-col gap-1.5">
                      <span className="text-xs font-medium text-foreground">{gt`App Secret`}</span>
                      <Input
                        type="password"
                        autoComplete="off"
                        disabled={!canWriteSettings || savingFeishuConfig}
                        value={feishuAppSecretDraft}
                        onChange={(event) => setFeishuAppSecretDraft(event.target.value)}
                        placeholder={
                          pushStatus.feishu.hasAppSecret
                            ? gt`Leave blank to keep existing secret`
                            : gt`Enter Feishu app secret`
                        }
                      />
                    </label>

                    <div className="flex flex-col gap-1.5">
                      <span className="text-xs font-medium text-foreground">
                        {gt`Receive ID type`}
                      </span>
                      <Select
                        value={feishuReceiveIdTypeDraft}
                        disabled={!canWriteSettings || savingFeishuConfig}
                        onValueChange={(value) => {
                          if (value === "open_id" || value === "chat_id" || value === "user_id") {
                            setFeishuReceiveIdTypeDraft(value);
                          }
                        }}
                      >
                        <SelectTrigger aria-label={gt`Receive ID type`}>
                          <SelectValue>
                            {feishuReceiveIdTypeLabel(feishuReceiveIdTypeDraft)}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectPopup>
                          <SelectItem value="open_id">{gt`Open ID (open_id)`}</SelectItem>
                          <SelectItem value="chat_id">{gt`Chat ID (chat_id)`}</SelectItem>
                          <SelectItem value="user_id">{gt`User ID (user_id)`}</SelectItem>
                        </SelectPopup>
                      </Select>
                    </div>

                    <label className="flex flex-col gap-1.5">
                      <span className="text-xs font-medium text-foreground">{gt`Receive ID`}</span>
                      <Input
                        font="mono"
                        disabled={!canWriteSettings || savingFeishuConfig}
                        value={feishuReceiveIdDraft}
                        onChange={(event) => setFeishuReceiveIdDraft(event.target.value)}
                        placeholder={gt`ou_... / oc_... / user ID`}
                      />
                    </label>

                    <div className="flex flex-col gap-1.5">
                      <span className="text-xs font-medium text-foreground">
                        {gt`Delivery mode`}
                      </span>
                      <Select
                        value={feishuDeliveryModeDraft}
                        disabled={!canWriteSettings || savingFeishuConfig}
                        onValueChange={(value) => {
                          if (value === "offline_only" || value === "always") {
                            setFeishuDeliveryModeDraft(value);
                          }
                        }}
                      >
                        <SelectTrigger aria-label={gt`Delivery mode`}>
                          <SelectValue>
                            {feishuDeliveryModeOptionLabel(feishuDeliveryModeDraft)}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectPopup>
                          <SelectItem value="offline_only">{gt`Only when phone offline`}</SelectItem>
                          <SelectItem value="always">{gt`Always send`}</SelectItem>
                        </SelectPopup>
                      </Select>
                    </div>

                    <label className="flex flex-col gap-1.5">
                      <span className="text-xs font-medium text-foreground">
                        {gt`Feishu API base URL`}
                      </span>
                      <Input
                        font="mono"
                        disabled={!canWriteSettings || savingFeishuConfig}
                        value={feishuBaseUrlDraft}
                        onChange={(event) => setFeishuBaseUrlDraft(event.target.value)}
                        placeholder={DEFAULT_DIRECT_PUSH_FEISHU_STATUS.baseUrl}
                      />
                    </label>
                  </div>

                  <label className="flex flex-col gap-1.5">
                    <span className="text-xs font-medium text-foreground">
                      {gt`T3 external URL (optional)`}
                    </span>
                    <Input
                      font="mono"
                      disabled={!canWriteSettings || savingFeishuConfig}
                      value={feishuExternalBaseUrlDraft}
                      onChange={(event) => setFeishuExternalBaseUrlDraft(event.target.value)}
                      placeholder="http://100.x.y.z:9999"
                    />
                    <span className="text-xs text-muted-foreground">
                      {gt`Enables one-tap app launch buttons via /open/app.`}
                    </span>
                  </label>

                  <div className="flex items-center justify-end gap-2">
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={savingFeishuConfig}
                      onClick={() => {
                        hydrateFeishuDraft(pushStatus.feishu);
                        setShowFeishuForm(false);
                      }}
                    >
                      {gt`Cancel`}
                    </Button>
                    <Button
                      size="xs"
                      disabled={!canWriteSettings || savingFeishuConfig}
                      onClick={() => void handleSaveFeishuConfig()}
                    >
                      {savingFeishuConfig ? gt`Saving…` : gt`Save`}
                    </Button>
                  </div>
                </div>
              ) : null}
            </div>
          </div>
        ) : null}
      </section>

      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <div className="flex items-center gap-2">
              <h2 className="text-lg font-semibold text-foreground">
                {gt`Paired Phone Devices & Permissions`}
              </h2>
              {devicesQuery.data !== null ? (
                <Badge variant="outline">{devices.length}</Badge>
              ) : null}
              {!canOperate ? <Badge variant="outline">{gt`Read-only`}</Badge> : null}
            </div>
            <p className="text-xs text-muted-foreground">
              {gt`Control which mobile device tools your personal agent is allowed to invoke.`}
            </p>
          </div>

          <Button
            size="sm"
            variant="outline"
            onClick={() => devicesQuery.refresh()}
            disabled={devicesQuery.isPending}
          >
            <RefreshCwIcon />
            <span>{gt`Refresh`}</span>
          </Button>
        </div>

        {devicesQuery.error !== null && devicesQuery.data === null ? (
          <Alert variant="error">
            <AlertTitle>{gt`Could not load paired phone devices`}</AlertTitle>
            <AlertDescription>
              <span>{devicesQuery.error}</span>
              <div>
                <Button size="xs" variant="outline" onClick={() => devicesQuery.refresh()}>
                  <RefreshCwIcon />
                  {gt`Retry`}
                </Button>
              </div>
            </AlertDescription>
          </Alert>
        ) : devicesQuery.data === null ? (
          <div
            className="flex items-center gap-2 rounded-xl border bg-card p-6 text-sm text-muted-foreground"
            role="status"
          >
            <Spinner className="size-4" />
            <span>{gt`Loading paired devices…`}</span>
          </div>
        ) : devices.length === 0 ? (
          <div className="rounded-xl border bg-card p-6">
            <Empty size="compact">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <SmartphoneIcon />
                </EmptyMedia>
                <EmptyTitle>{gt`No paired phone devices`}</EmptyTitle>
                <EmptyDescription>
                  {gt`Open T3 Code on your Android or iOS device and connect to this server to register capabilities.`}
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          </div>
        ) : (
          <div className="space-y-3">
            {devices.map((device) => {
              const displayLabel = device.label.trim() || device.deviceId;
              const lastSeenLabel = formatPersonalIsoTimestamp(device.lastSeenAt);

              return (
                <div key={device.deviceId} className="space-y-3 rounded-xl border bg-card p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <span
                        aria-hidden
                        className={cn(
                          "size-2 shrink-0 rounded-full",
                          device.online ? "bg-success" : "bg-muted-foreground/40",
                        )}
                      />
                      <span className="truncate text-sm font-semibold text-foreground">
                        {displayLabel}
                      </span>
                      <Badge size="sm" variant="outline">
                        {device.platform === "android" ? gt`Android` : gt`iOS`}
                      </Badge>
                      <Badge size="sm" variant={device.online ? "success" : "secondary"}>
                        {device.online ? gt`Online` : gt`Offline`}
                      </Badge>
                    </div>

                    <div className="flex items-center gap-3 text-xs text-muted-foreground">
                      {device.calendars.length > 0 ? (
                        <span>{gt`${{ count: device.calendars.length }} calendars`}</span>
                      ) : null}
                      {lastSeenLabel ? (
                        <span>{gt`Last seen ${{ time: lastSeenLabel }}`}</span>
                      ) : null}
                    </div>
                  </div>

                  <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                    {ALL_PHONE_CAPABILITIES.map((capability) => {
                      const supported = device.capabilities.includes(capability);
                      const granted =
                        supported && !device.disabledCapabilities.includes(capability);
                      const key = `${device.deviceId}:${capability}`;
                      const isBusy = busyGrantKey === key;

                      return (
                        <div
                          key={capability}
                          className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2"
                        >
                          <div className="min-w-0">
                            <p className="truncate text-xs font-medium text-foreground">
                              {capabilityLabel(capability)}
                            </p>
                            <p className="truncate font-mono text-xs text-muted-foreground">
                              {supported ? capability : gt`${{ cap: capability }} (unavailable)`}
                            </p>
                          </div>

                          <Switch
                            size="sm"
                            checked={granted}
                            disabled={!canOperate || !supported || busyGrantKey !== null || isBusy}
                            aria-label={gt`Allow ${{ cap: capability }} on ${{ device: displayLabel }}`}
                            onCheckedChange={(checked) =>
                              void handleToggleDeviceCapability(device, capability, checked)
                            }
                          />
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <div className="flex items-center gap-2">
              <h2 className="text-lg font-semibold text-foreground">{gt`24h Tool Audit Log`}</h2>
              {auditLogsQuery.data !== null ? (
                <Badge variant="outline">{auditEntries.length}</Badge>
              ) : null}
            </div>
            <p className="text-xs text-muted-foreground">
              {gt`Recent mobile tool invocations routed through this server over the last 24 hours.`}
            </p>
          </div>

          <Button
            size="sm"
            variant="outline"
            onClick={() => auditLogsQuery.refresh()}
            disabled={auditLogsQuery.isPending}
          >
            <RefreshCwIcon />
            <span>{gt`Refresh`}</span>
          </Button>
        </div>

        {auditLogsQuery.error !== null && auditLogsQuery.data === null ? (
          <Alert variant="error">
            <AlertTitle>{gt`Could not load audit logs`}</AlertTitle>
            <AlertDescription>
              <span>{auditLogsQuery.error}</span>
              <div>
                <Button size="xs" variant="outline" onClick={() => auditLogsQuery.refresh()}>
                  <RefreshCwIcon />
                  {gt`Retry`}
                </Button>
              </div>
            </AlertDescription>
          </Alert>
        ) : auditLogsQuery.data === null ? (
          <div
            className="flex items-center gap-2 rounded-xl border bg-card p-6 text-sm text-muted-foreground"
            role="status"
          >
            <Spinner className="size-4" />
            <span>{gt`Loading audit logs…`}</span>
          </div>
        ) : auditEntries.length === 0 ? (
          <div className="rounded-xl border bg-card p-6">
            <Empty size="compact">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <ClipboardListIcon />
                </EmptyMedia>
                <EmptyTitle>{gt`No phone tool activity in the last 24h`}</EmptyTitle>
                <EmptyDescription>
                  {gt`Calendar, contact, location, alarm, and clipboard calls will be logged here.`}
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          </div>
        ) : (
          <div className="overflow-hidden rounded-xl border bg-card">
            <ul className="divide-y divide-border/70">
              {auditEntries.map((entry) => {
                const deviceName = deviceLabelById.get(entry.deviceId) ?? entry.deviceId;
                const timeLabel = formatPersonalIsoTimestamp(entry.createdAt);
                const durationLabel = formatPersonalDuration(entry.durationMs);

                return (
                  <li key={entry.id} className="space-y-1 px-4 py-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <span className="font-mono text-xs font-medium text-foreground">
                          {entry.action}
                        </span>
                        <Badge size="sm" variant={auditStatusBadgeVariant(entry.status)}>
                          {auditStatusLabel(entry.status)}
                        </Badge>
                        <span className="truncate text-xs text-muted-foreground">{deviceName}</span>
                      </div>

                      <div className="flex shrink-0 items-center gap-3 text-xs text-muted-foreground tabular-nums">
                        <span>{durationLabel}</span>
                        {timeLabel ? <span>{timeLabel}</span> : null}
                      </div>
                    </div>

                    {entry.error ? <p className="text-xs text-destructive">{entry.error}</p> : null}
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </section>
    </div>
  );
}
