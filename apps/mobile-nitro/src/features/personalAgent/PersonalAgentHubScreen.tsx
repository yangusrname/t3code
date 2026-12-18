import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  PersonalAgentHubError,
  type PersonalAgentMemoryScope,
  type PersonalAgentMemorySection,
  type PersonalAgentSettings,
  type PersonalAgentSoulDocument,
  type PersonalFileEntry,
} from "@t3tools/contracts";
import { formatBytes } from "@t3tools/shared/formatBytes";
import { themeColorWithAlpha } from "@t3tools/shared/mobileTheme";
import { AsyncResult } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { msg } from "gt-i18n";
import { useRef, useState } from "react";
import { useRoute } from "nitro-ui-navigation";
import {
  ScrollView,
  ScrollViewContent,
  Text,
  TextInput,
  type TextInputRef,
  View,
} from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { refreshAssetUrl } from "../../state/assets.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { commandError, formatQueryError } from "../../state/forge.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment, useEnvironmentScope } from "../../state/server.ts";
import { ActivityIndicator } from "../../ui/ActivityIndicator.tsx";
import { Button } from "../../ui/Button.tsx";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { fileIconName, Icon } from "../../ui/Icon.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { SegmentedControl } from "../../ui/SegmentedControl.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert, confirmAlert, dismissKeyboard, impactHaptic } from "../../ui/uikit.ts";
import { shareRemoteFileUrl } from "../files/FilePreviews.tsx";
import { Note, SettingsPage, ToggleRow } from "../settings/controls.tsx";
import { PersonalAgentAutomationsTab } from "./PersonalAgentAutomationsTab.tsx";
import { PersonalAgentDevicesTab } from "./PersonalAgentDevicesTab.tsx";
import { Hairline, HubErrorCard, HubLoadingCard } from "./PersonalAgentHubShared.tsx";
import { PersonalAgentSkillsTab } from "./PersonalAgentSkillsTab.tsx";

type HubTab = "overview" | "soul" | "memory" | "files" | "skills" | "automations" | "devices";

const isPersonalAgentHubError = Schema.is(PersonalAgentHubError);

function OverviewSettingsForm(props: {
  readonly environmentId: EnvironmentId;
  readonly settings: PersonalAgentSettings;
  readonly canOperate: boolean;
  readonly onSaved: () => void;
}) {
  const theme = useTheme();
  const m = useMessages();
  const [displayName, setDisplayName] = useState(props.settings.displayName);
  const [subtitle, setSubtitle] = useState(props.settings.subtitle);
  const [workspacePath, setWorkspacePath] = useState(props.settings.workspacePath);
  const [keepAlive, setKeepAlive] = useState(props.settings.keepAlive);
  const [quietPushWhileActive, setQuietPushWhileActive] = useState(
    props.settings.quietPushWhileActive,
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isDirty =
    displayName.trim() !== props.settings.displayName ||
    subtitle.trim() !== props.settings.subtitle ||
    workspacePath.trim() !== props.settings.workspacePath ||
    keepAlive !== props.settings.keepAlive ||
    quietPushWhileActive !== props.settings.quietPushWhileActive;

  const handleSave = () => {
    if (!props.canOperate || !isDirty || saving) return;
    dismissKeyboard();
    setSaving(true);
    setError(null);
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.updatePersonalAgentSettings,
      {
        environmentId: props.environmentId,
        input: {
          patch: {
            displayName: displayName.trim() || "Hermes",
            subtitle: subtitle.trim(),
            workspacePath: workspacePath.trim(),
            keepAlive,
            quietPushWhileActive,
          },
        },
      },
      { reportFailure: false },
    ).then((result) => {
      setSaving(false);
      const failure = commandError(result, m);
      if (failure !== null) {
        setError(failure);
        return;
      }
      impactHaptic();
      props.onSaved();
    });
  };

  return (
    <>
      <GroupedSection title={m(msg("Identity & Workspace"))}>
        <View
          layout={{ paddingLeft: 18, paddingRight: 18, paddingTop: 12, paddingBottom: 12, gap: 6 }}
        >
          <Text fontSize={13} color={theme.secondary}>
            {m(msg("Display name"))}
          </Text>
          <View
            layout={{ paddingLeft: 12, paddingRight: 12, paddingTop: 6, paddingBottom: 6 }}
            style={{ background: theme.inputBackground, cornerRadius: 10 }}
          >
            <TextInput
              defaultValue={props.settings.displayName}
              placeholder={m(msg("Hermes"))}
              onTextChanged={(change) => setDisplayName(change.text)}
              onBeforeTextChange={(edit) => (props.canOperate ? edit.proposedText : edit.text)}
              layout={{ height: 34 }}
            />
          </View>
        </View>
        <Hairline />
        <View
          layout={{ paddingLeft: 18, paddingRight: 18, paddingTop: 12, paddingBottom: 12, gap: 6 }}
        >
          <Text fontSize={13} color={theme.secondary}>
            {m(msg("Subtitle"))}
          </Text>
          <View
            layout={{ paddingLeft: 12, paddingRight: 12, paddingTop: 6, paddingBottom: 6 }}
            style={{ background: theme.inputBackground, cornerRadius: 10 }}
          >
            <TextInput
              defaultValue={props.settings.subtitle}
              placeholder={m(msg("Personal agent · Always on"))}
              onTextChanged={(change) => setSubtitle(change.text)}
              onBeforeTextChange={(edit) => (props.canOperate ? edit.proposedText : edit.text)}
              layout={{ height: 34 }}
            />
          </View>
        </View>
        <Hairline />
        <View
          layout={{ paddingLeft: 18, paddingRight: 18, paddingTop: 12, paddingBottom: 12, gap: 6 }}
        >
          <Text fontSize={13} color={theme.secondary}>
            {m(msg("Workspace path"))}
          </Text>
          <View
            layout={{ paddingLeft: 12, paddingRight: 12, paddingTop: 6, paddingBottom: 6 }}
            style={{ background: theme.inputBackground, cornerRadius: 10 }}
          >
            <TextInput
              defaultValue={props.settings.workspacePath}
              placeholder="~"
              onTextChanged={(change) => setWorkspacePath(change.text)}
              onBeforeTextChange={(edit) => (props.canOperate ? edit.proposedText : edit.text)}
              layout={{ height: 34 }}
            />
          </View>
        </View>
      </GroupedSection>

      <GroupedSection title={m(msg("Behavior"))}>
        <ToggleRow
          title={m(msg("Keep alive"))}
          description={m(msg("Keep the personal agent thread pinned and active."))}
          value={keepAlive}
          disabled={!props.canOperate}
          onChange={setKeepAlive}
        />
        <Hairline />
        <ToggleRow
          title={m(msg("Quiet push while active"))}
          description={m(msg("Suppress push alerts while you are viewing the thread."))}
          value={quietPushWhileActive}
          disabled={!props.canOperate}
          onChange={setQuietPushWhileActive}
        />
      </GroupedSection>

      {error === null ? null : <Note tone="danger">{error}</Note>}

      {props.canOperate ? (
        <Button
          label={saving ? m(msg("Saving…")) : m(msg("Save settings"))}
          tone="primary"
          fullWidth
          disabled={!isDirty || saving}
          onPress={handleSave}
        />
      ) : (
        <Note>{m(msg("You have read-only access on this environment."))}</Note>
      )}
    </>
  );
}

function OverviewTab({
  environmentId,
  canOperate,
}: {
  readonly environmentId: EnvironmentId;
  readonly canOperate: boolean;
}) {
  const theme = useTheme();
  const m = useMessages();
  const overviewAtom = serverEnvironment.personalAgentHubOverview({ environmentId, input: {} });
  const overviewResult = useAtomValue(overviewAtom);
  const overview = AsyncResult.getOrElse(overviewResult, () => null);
  const refresh = () => {
    appAtomRegistry.refresh(overviewAtom);
  };

  if (overviewResult._tag === "Failure" && overview === null) {
    return (
      <SettingsPage>
        <HubErrorCard
          title={m(msg("Could not load overview"))}
          detail={formatQueryError(overviewResult.cause, m)}
          onRetry={refresh}
        />
      </SettingsPage>
    );
  }

  if (overview === null) {
    return (
      <SettingsPage>
        <HubLoadingCard label={m(msg("Loading overview…"))} />
      </SettingsPage>
    );
  }

  const isHermes = overview.capabilities.adapterKind === "hermes";
  const adapterBadgeColor = isHermes ? theme.online : theme.primaryText;
  const settingsKey = JSON.stringify(overview.settings);

  return (
    <SettingsPage lazy refreshControl={{ refreshing: overviewResult.waiting, onRefresh: refresh }}>
      <GroupedSection key="status" title={m(msg("Status"))}>
        <GroupedRow
          icon="sparkles"
          title={m(msg("Adapter"))}
          {...(overview.capabilities.hermesHome === null
            ? {}
            : { subtitle: overview.capabilities.hermesHome })}
          accessory={
            <View
              layout={{ paddingLeft: 10, paddingRight: 10, paddingTop: 4, paddingBottom: 4 }}
              style={{
                background: themeColorWithAlpha(adapterBadgeColor, 0.14),
                cornerRadius: 999,
              }}
            >
              <Text fontSize={12} fontWeight="semibold" color={adapterBadgeColor}>
                {isHermes ? m(msg("Hermes")) : m(msg("Built-in"))}
              </Text>
            </View>
          }
        />
        <Hairline />
        <GroupedRow
          icon="bubble.left"
          title={m(msg("Active thread"))}
          detail={
            overview.activeThreadTitle?.trim() ||
            (overview.activeThreadId !== null ? m(msg("Active")) : m(msg("None")))
          }
        />
        <Hairline />
        <GroupedRow
          icon="iphone"
          title={m(msg("Online phone devices"))}
          detail={String(overview.onlinePhoneDevicesCount)}
        />
        <Hairline />
        <GroupedRow
          icon="bell"
          title={m(msg("Direct push"))}
          detail={overview.directPushConfigured ? m(msg("Configured")) : m(msg("Not configured"))}
          accessory={
            <Icon
              name={
                overview.directPushConfigured ? "checkmark.circle.fill" : "exclamationmark.triangle"
              }
              size={16}
              color={overview.directPushConfigured ? theme.online : theme.warning}
            />
          }
        />
        {overview.pendingApprovalsCount > 0 ? (
          <>
            <Hairline />
            <GroupedRow
              icon="exclamationmark.triangle"
              iconColor={theme.warning}
              title={m(msg("Pending approvals"))}
              detail={String(overview.pendingApprovalsCount)}
            />
          </>
        ) : null}
        {overview.runningSubagentsCount > 0 ? (
          <>
            <Hairline />
            <GroupedRow
              icon="sparkles"
              title={m(msg("Running subagents"))}
              detail={String(overview.runningSubagentsCount)}
            />
          </>
        ) : null}
      </GroupedSection>

      <OverviewSettingsForm
        key={settingsKey}
        environmentId={environmentId}
        settings={overview.settings}
        canOperate={canOperate}
        onSaved={refresh}
      />
    </SettingsPage>
  );
}

function SoulEditor(props: {
  readonly environmentId: EnvironmentId;
  readonly soul: PersonalAgentSoulDocument;
  readonly waiting: boolean;
  readonly canOperate: boolean;
  readonly onRefresh: () => void;
}) {
  const theme = useTheme();
  const m = useMessages();
  const [loadedEtag, setLoadedEtag] = useState(props.soul.etag);
  const [loadedContent, setLoadedContent] = useState(props.soul.content);
  const [draftContent, setDraftContent] = useState(props.soul.content);
  const [editorRevision, setEditorRevision] = useState(0);
  const [conflictMessage, setConflictMessage] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (props.soul.etag !== loadedEtag) {
    const isLocallyDirty = draftContent !== loadedContent;
    if (!isLocallyDirty) {
      setLoadedEtag(props.soul.etag);
      setLoadedContent(props.soul.content);
      setDraftContent(props.soul.content);
      setEditorRevision((prev) => prev + 1);
      setConflictMessage(null);
    }
  }

  const isDirty = draftContent !== loadedContent;
  const staleOnServer = props.soul.etag !== loadedEtag;

  const handleReload = () => {
    setConflictMessage(null);
    setError(null);
    setLoadedEtag(props.soul.etag);
    setLoadedContent(props.soul.content);
    setDraftContent(props.soul.content);
    setEditorRevision((prev) => prev + 1);
    props.onRefresh();
  };

  const handleSave = () => {
    if (!props.canOperate || saving || restoring) return;
    dismissKeyboard();
    setSaving(true);
    setError(null);
    setConflictMessage(null);
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.savePersonalAgentSoul,
      {
        environmentId: props.environmentId,
        input: {
          content: draftContent,
          expectedEtag: loadedEtag,
        },
      },
      { reportFailure: false },
    ).then((result) => {
      setSaving(false);
      if (result._tag !== "Success") {
        if (isAtomCommandInterrupted(result)) {
          setError(m(msg("The connection dropped before this finished.")));
          return;
        }
        const failure = squashAtomCommandFailure(result);
        const detail = commandError(result, m) ?? m(msg("Could not save SOUL.md."));
        if (isPersonalAgentHubError(failure) && failure.code === "conflict") {
          setConflictMessage(detail);
        } else {
          setError(detail);
        }
        return;
      }
      setLoadedEtag(result.value.etag);
      setLoadedContent(result.value.content);
      setDraftContent(result.value.content);
      if (result.value.content !== draftContent) {
        setEditorRevision((prev) => prev + 1);
      }
      impactHaptic();
      props.onRefresh();
    });
  };

  const handleRestoreBackup = () => {
    if (!props.canOperate || !props.soul.hasBackup || saving || restoring) return;
    void confirmAlert({
      title: m(msg("Restore SOUL.md backup?")),
      message: m(msg("Your current SOUL.md contents will be replaced with the saved backup.")),
      confirmTitle: m(msg("Restore")),
      destructive: true,
    }).then((confirmed) => {
      if (!confirmed) return;
      dismissKeyboard();
      setRestoring(true);
      setError(null);
      setConflictMessage(null);
      void runAtomCommand(
        appAtomRegistry,
        serverEnvironment.restorePersonalAgentSoulBackup,
        { environmentId: props.environmentId, input: {} },
        { reportFailure: false },
      ).then((result) => {
        setRestoring(false);
        const failure = commandError(result, m);
        if (failure !== null || result._tag !== "Success") {
          setError(failure ?? m(msg("Could not restore backup.")));
          return;
        }
        setLoadedEtag(result.value.etag);
        setLoadedContent(result.value.content);
        setDraftContent(result.value.content);
        setEditorRevision((prev) => prev + 1);
        impactHaptic();
        props.onRefresh();
      });
    });
  };

  return (
    <SettingsPage lazy refreshControl={{ refreshing: props.waiting, onRefresh: props.onRefresh }}>
      {conflictMessage !== null || staleOnServer ? (
        <GroupedSection key="conflict">
          <View layout={{ padding: 16, gap: 10 }}>
            <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <Icon name="exclamationmark.triangle" size={18} color={theme.warning} />
              <Text
                fontSize={15}
                fontWeight="semibold"
                color={theme.foreground}
                layout={{ flex: 1 }}
              >
                {m(msg("SOUL.md changed on the server"))}
              </Text>
            </View>
            <Text fontSize={13} color={theme.secondary} numberOfLines={0}>
              {conflictMessage ??
                m(msg("A newer version was saved elsewhere. Reload to inspect it before saving."))}
            </Text>
            <Button
              label={m(msg("Reload latest"))}
              icon="arrow.clockwise"
              tone="secondary"
              compact
              onPress={handleReload}
            />
          </View>
        </GroupedSection>
      ) : null}

      <GroupedSection key="editor" title={m(msg("SOUL.md"))} footer={props.soul.path}>
        <View layout={{ paddingLeft: 14, paddingRight: 14, paddingTop: 10, paddingBottom: 10 }}>
          <TextInput
            key={`soul-editor:${editorRevision}`}
            defaultValue={draftContent}
            placeholder={m(msg("Define your personal agent's persona, tone, and principles…"))}
            multiline
            onTextChanged={(change) => setDraftContent(change.text)}
            onBeforeTextChange={(edit) => (props.canOperate ? edit.proposedText : edit.text)}
            layout={{ minHeight: 240, maxHeight: 420 }}
          />
        </View>
      </GroupedSection>

      {error === null ? null : (
        <Note key="error" tone="danger">
          {error}
        </Note>
      )}

      {props.canOperate ? (
        <View key="actions" layout={{ gap: 10 }}>
          <Button
            label={saving ? m(msg("Saving…")) : m(msg("Save SOUL.md"))}
            tone="primary"
            fullWidth
            disabled={!isDirty || saving || restoring}
            onPress={handleSave}
          />
          {props.soul.hasBackup ? (
            <Button
              label={restoring ? m(msg("Restoring…")) : m(msg("Restore backup"))}
              icon="arrow.uturn.backward"
              tone="secondary"
              fullWidth
              disabled={saving || restoring}
              onPress={handleRestoreBackup}
            />
          ) : null}
        </View>
      ) : (
        <Note key="readonly">{m(msg("You have read-only access on this environment."))}</Note>
      )}
    </SettingsPage>
  );
}

function SoulTab({
  environmentId,
  canOperate,
}: {
  readonly environmentId: EnvironmentId;
  readonly canOperate: boolean;
}) {
  const m = useMessages();
  const soulAtom = serverEnvironment.personalAgentSoul({ environmentId, input: {} });
  const soulResult = useAtomValue(soulAtom);
  const soul = AsyncResult.getOrElse(soulResult, () => null);
  const refresh = () => {
    appAtomRegistry.refresh(soulAtom);
  };

  if (soulResult._tag === "Failure" && soul === null) {
    return (
      <SettingsPage>
        <HubErrorCard
          title={m(msg("Could not load SOUL.md"))}
          detail={formatQueryError(soulResult.cause, m)}
          onRetry={refresh}
        />
      </SettingsPage>
    );
  }

  if (soul === null) {
    return (
      <SettingsPage>
        <HubLoadingCard label={m(msg("Loading SOUL.md…"))} />
      </SettingsPage>
    );
  }

  return (
    <SoulEditor
      environmentId={environmentId}
      soul={soul}
      waiting={soulResult.waiting}
      canOperate={canOperate}
      onRefresh={refresh}
    />
  );
}

function MemoryBudgetCard({ section }: { readonly section: PersonalAgentMemorySection }) {
  const theme = useTheme();
  const m = useMessages();
  const ratio = section.charLimit > 0 ? section.charCount / section.charLimit : 0;
  const fillPercent = Math.min(100, Math.max(0, Math.round(ratio * 100)));
  const barColor = ratio > 1 ? theme.danger : ratio >= 0.85 ? theme.warning : theme.online;

  return (
    <GroupedSection
      title={section.scope === "memory" ? m(msg("MEMORY.md")) : m(msg("USER.md"))}
      footer={section.path}
    >
      <View layout={{ padding: 16, gap: 10 }}>
        <View
          layout={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}
        >
          <Text fontSize={14} fontWeight="medium" color={theme.foreground}>
            {m(msg("Character budget"))}
          </Text>
          <Text
            fontSize={14}
            fontWeight="semibold"
            color={ratio > 1 ? theme.danger : theme.secondary}
          >
            {`${section.charCount} / ${section.charLimit}`}
          </Text>
        </View>
        <View
          layout={{ flexDirection: "row", height: 6, overflow: "hidden" }}
          style={{ background: theme.subtleStrong, cornerRadius: 3 }}
        >
          {fillPercent > 0 ? (
            <View layout={{ flex: fillPercent }} style={{ background: barColor }} />
          ) : null}
          {fillPercent < 100 ? <View layout={{ flex: 100 - fillPercent }} /> : null}
        </View>
      </View>
    </GroupedSection>
  );
}

function MemoryTab({
  environmentId,
  canOperate,
}: {
  readonly environmentId: EnvironmentId;
  readonly canOperate: boolean;
}) {
  const theme = useTheme();
  const m = useMessages();
  const memoryAtom = serverEnvironment.personalAgentMemory({ environmentId, input: {} });
  const memoryResult = useAtomValue(memoryAtom);
  const snapshot = AsyncResult.getOrElse(memoryResult, () => null);
  const [scope, setScope] = useState<PersonalAgentMemoryScope>("memory");
  const [draftEntry, setDraftEntry] = useState("");
  const [adding, setAdding] = useState(false);
  const [deletingIndex, setDeletingIndex] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const addInputRef = useRef<TextInputRef | null>(null);

  const refresh = () => {
    appAtomRegistry.refresh(memoryAtom);
  };

  if (memoryResult._tag === "Failure" && snapshot === null) {
    return (
      <SettingsPage>
        <HubErrorCard
          title={m(msg("Could not load memory"))}
          detail={formatQueryError(memoryResult.cause, m)}
          onRetry={refresh}
        />
      </SettingsPage>
    );
  }

  if (snapshot === null) {
    return (
      <SettingsPage>
        <HubLoadingCard label={m(msg("Loading memory…"))} />
      </SettingsPage>
    );
  }

  const section = scope === "memory" ? snapshot.memory : snapshot.user;

  const handleAddEntry = () => {
    const trimmed = draftEntry.trim();
    if (!canOperate || trimmed.length === 0 || adding || deletingIndex !== null) return;
    dismissKeyboard();
    setAdding(true);
    setError(null);
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.upsertPersonalAgentMemoryEntry,
      {
        environmentId,
        input: {
          scope,
          content: trimmed,
          expectedEtag: section.etag,
        },
      },
      { reportFailure: false },
    ).then((result) => {
      setAdding(false);
      const failure = commandError(result, m);
      if (failure !== null) {
        setError(failure);
        return;
      }
      setDraftEntry("");
      addInputRef.current?.setText("");
      impactHaptic();
      refresh();
    });
  };

  const handleDeleteEntry = (index: number) => {
    if (!canOperate || adding || deletingIndex !== null) return;
    void confirmAlert({
      title: m(msg("Delete memory entry?")),
      message: m(msg("This entry will be removed from the agent's long-term memory.")),
      confirmTitle: m(msg({ context: "verb, confirms deleting an entry" })`Delete`),
      destructive: true,
    }).then((confirmed) => {
      if (!confirmed) return;
      setDeletingIndex(index);
      setError(null);
      void runAtomCommand(
        appAtomRegistry,
        serverEnvironment.deletePersonalAgentMemoryEntry,
        {
          environmentId,
          input: {
            scope,
            index,
            expectedEtag: section.etag,
          },
        },
        { reportFailure: false },
      ).then((result) => {
        setDeletingIndex(null);
        const failure = commandError(result, m);
        if (failure !== null) {
          setError(failure);
          return;
        }
        impactHaptic();
        refresh();
      });
    });
  };

  return (
    <SettingsPage lazy refreshControl={{ refreshing: memoryResult.waiting, onRefresh: refresh }}>
      <SegmentedControl
        key="scope-toggle"
        compact
        options={[
          { value: "memory" as const, label: m(msg("MEMORY.md")) },
          { value: "user" as const, label: m(msg("USER.md")) },
        ]}
        selected={scope}
        onSelect={(next) => {
          setScope(next);
          setError(null);
        }}
      />

      <MemoryBudgetCard key={`budget:${scope}`} section={section} />

      {canOperate ? (
        <GroupedSection key={`add:${scope}`} title={m(msg("Add entry"))}>
          <View layout={{ padding: 14, gap: 10 }}>
            <View
              layout={{ paddingLeft: 12, paddingRight: 12, paddingTop: 8, paddingBottom: 8 }}
              style={{ background: theme.inputBackground, cornerRadius: 10 }}
            >
              <TextInput
                ref={addInputRef}
                defaultValue={draftEntry}
                placeholder={
                  scope === "memory"
                    ? m(msg("Add a fact or preference to MEMORY.md…"))
                    : m(msg("Add a user profile detail to USER.md…"))
                }
                multiline
                onTextChanged={(change) => setDraftEntry(change.text)}
                layout={{ minHeight: 56, maxHeight: 140 }}
              />
            </View>
            <Button
              label={adding ? m(msg("Adding…")) : m(msg("Add entry"))}
              icon="plus"
              tone="primary"
              compact
              fullWidth
              disabled={draftEntry.trim().length === 0 || adding || deletingIndex !== null}
              onPress={handleAddEntry}
            />
          </View>
        </GroupedSection>
      ) : null}

      {error === null ? null : (
        <Note key="error" tone="danger">
          {error}
        </Note>
      )}

      <GroupedSection
        key={`entries:${scope}`}
        title={`${m(msg("Entries"))} (${section.entries.length})`}
      >
        {section.entries.length === 0 ? (
          <View layout={{ padding: 18 }}>
            <Text fontSize={14} color={theme.secondary}>
              {m(msg("No memory entries yet."))}
            </Text>
          </View>
        ) : (
          section.entries.map((entry, index) => (
            <View key={entry.id}>
              {index > 0 ? <Hairline /> : null}
              <View
                layout={{
                  flexDirection: "row",
                  alignItems: "flex-start",
                  gap: 12,
                  paddingLeft: 18,
                  paddingRight: 12,
                  paddingTop: 12,
                  paddingBottom: 12,
                }}
              >
                <View layout={{ flex: 1, gap: 4 }}>
                  <Text fontSize={14} color={theme.foreground} numberOfLines={0} lineHeight={20}>
                    {entry.content}
                  </Text>
                  <Text fontSize={12} color={theme.muted}>
                    {m(msg`${{ count: entry.charCount }} chars`)}
                  </Text>
                </View>
                {canOperate ? (
                  <Pressable
                    onPress={() => handleDeleteEntry(index)}
                    disabled={adding || deletingIndex !== null}
                    layout={{
                      width: 34,
                      height: 34,
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                    style={{
                      cornerRadius: 8,
                      ...(deletingIndex === index ? { opacity: 0.45 } : {}),
                    }}
                  >
                    <Icon name="trash" size={16} color={theme.danger} />
                  </Pressable>
                ) : null}
              </View>
            </View>
          ))
        )}
      </GroupedSection>
    </SettingsPage>
  );
}

function FilesTab({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const theme = useTheme();
  const m = useMessages();
  const [directory, setDirectory] = useState<string | undefined>(undefined);
  const [downloadingPath, setDownloadingPath] = useState<string | null>(null);
  const filesAtom = serverEnvironment.personalAgentFiles({
    environmentId,
    input: directory === undefined ? { limit: 200 } : { directory, limit: 200 },
  });
  const filesResult = useAtomValue(filesAtom);
  const fileList = AsyncResult.getOrElse(filesResult, () => null);

  const refresh = () => {
    appAtomRegistry.refresh(filesAtom);
  };

  const handleDownloadFile = (entry: PersonalFileEntry) => {
    if (downloadingPath !== null) return;
    setDownloadingPath(entry.path);
    void refreshAssetUrl(environmentId, {
      _tag: "personal-file",
      path: entry.path,
      disposition: "attachment",
    })
      .then((url) => {
        if (url === null) {
          alert(
            m(msg("Could not download file")),
            m(msg("Reconnect to this environment and try again.")),
          );
          return;
        }
        return shareRemoteFileUrl(url, entry.name, m);
      })
      .finally(() => {
        setDownloadingPath(null);
      });
  };

  if (filesResult._tag === "Failure" && fileList === null) {
    return (
      <SettingsPage>
        <HubErrorCard
          title={m(msg("Could not list files"))}
          detail={formatQueryError(filesResult.cause, m)}
          onRetry={refresh}
        />
      </SettingsPage>
    );
  }

  if (fileList === null) {
    return (
      <SettingsPage>
        <HubLoadingCard label={m(msg("Loading files…"))} />
      </SettingsPage>
    );
  }

  const roots = fileList.roots.length > 0 ? fileList.roots : ["~", "/tmp", "/data"];

  return (
    <SettingsPage lazy refreshControl={{ refreshing: filesResult.waiting, onRefresh: refresh }}>
      <View key="roots" layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {roots.map((root) => {
          const active =
            fileList.currentDir === root || (directory !== undefined && directory === root);
          return (
            <Pressable
              key={root}
              onPress={() => setDirectory(root)}
              layout={{
                paddingLeft: 12,
                paddingRight: 12,
                paddingTop: 7,
                paddingBottom: 7,
              }}
              style={{
                background: active ? theme.primary : theme.groupedCard,
                cornerRadius: 999,
              }}
            >
              <Text
                fontSize={13}
                fontWeight={active ? "semibold" : "medium"}
                color={active ? theme.primaryForeground : theme.foreground}
              >
                {root}
              </Text>
            </Pressable>
          );
        })}
      </View>

      <GroupedSection key="entries" title={fileList.currentDir}>
        {fileList.parentDir !== null ? (
          <>
            <GroupedRow
              icon="arrow.up"
              title={m(msg("Parent folder"))}
              subtitle={fileList.parentDir}
              onPress={() => setDirectory(fileList.parentDir ?? undefined)}
            />
            {fileList.entries.length > 0 ? <Hairline /> : null}
          </>
        ) : null}

        {fileList.entries.length === 0 ? (
          <View layout={{ padding: 18 }}>
            <Text fontSize={14} color={theme.secondary}>
              {m(msg("This folder is empty."))}
            </Text>
          </View>
        ) : (
          fileList.entries.map((entry, index) => {
            const isDirectory = entry.kind === "directory";
            const isDownloading = downloadingPath === entry.path;
            return (
              <View key={entry.path}>
                {index > 0 ? <Hairline /> : null}
                <GroupedRow
                  icon={isDirectory ? "folder.fill" : fileIconName(entry.path)}
                  iconColor={isDirectory ? theme.primaryText : theme.iconSubtle}
                  title={entry.name}
                  {...(isDirectory ? {} : { subtitle: formatBytes(entry.sizeBytes) })}
                  chevron={isDirectory}
                  disabled={!isDirectory && downloadingPath !== null && !isDownloading}
                  accessory={
                    isDirectory ? undefined : isDownloading ? (
                      <ActivityIndicator layout={{ width: 18, height: 18 }} />
                    ) : (
                      <Icon name="tray.and.arrow.down" size={16} color={theme.muted} />
                    )
                  }
                  onPress={() => {
                    if (isDirectory) {
                      setDirectory(entry.path);
                    } else {
                      handleDownloadFile(entry);
                    }
                  }}
                />
              </View>
            );
          })
        )}
      </GroupedSection>
      {fileList.hasMore ? (
        <Note key="has-more">{m(msg("Showing the first 200 items in this folder."))}</Note>
      ) : null}
    </SettingsPage>
  );
}

/** Personal Agent Hub detail screen: Overview, Soul, Memory, Files, Skills, Automations, Devices. */
export function PersonalAgentHubScreen() {
  const theme = useTheme();
  const m = useMessages();
  const params = useRoute().params as DetailRoutes["PersonalAgentHub"];
  const environmentId = params.environmentId;
  const [activeTab, setActiveTab] = useState<HubTab>(params.initialTab ?? "overview");
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const environmentLabel = useAtomValue(
    environmentPresentations.presentationsAtom,
    (map) => map.get(environmentId)?.entry.target.label ?? "",
  );

  const tabs: ReadonlyArray<{
    readonly value: HubTab;
    readonly label: string;
    readonly icon: string;
  }> = [
    { value: "overview", label: m(msg("Overview")), icon: "sparkles" },
    { value: "soul", label: m(msg("Soul")), icon: "doc.text" },
    { value: "memory", label: m(msg("Memory")), icon: "brain" },
    { value: "files", label: m(msg("Files")), icon: "folder" },
    { value: "skills", label: m(msg("Skills")), icon: "skill" },
    { value: "automations", label: m(msg("Automations")), icon: "clock" },
    { value: "devices", label: m(msg("Devices")), icon: "iphone" },
  ];

  return (
    <View layout={{ flex: 1 }} style={{ background: theme.screen }}>
      <NavigationBar
        title={{
          text: m(msg("Personal Agent")),
          ...(environmentLabel === "" ? {} : { subtitle: environmentLabel }),
        }}
      />
      <ScrollView
        showsHorizontalScrollIndicator={false}
        contentInsetAdjustmentBehavior="never"
        layout={{ flex: undefined, flexDirection: "row", height: 48 }}
      >
        <ScrollViewContent
          layout={{
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            paddingLeft: 16,
            paddingRight: 16,
            paddingTop: 8,
            paddingBottom: 6,
          }}
        >
          {tabs.map((tab) => {
            const active = activeTab === tab.value;
            return (
              <Pressable
                key={tab.value}
                onPress={() => setActiveTab(tab.value)}
                layout={{
                  height: 34,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
                  paddingLeft: 14,
                  paddingRight: 14,
                }}
                style={{
                  background: active ? theme.primary : theme.groupedCard,
                  cornerRadius: 17,
                }}
              >
                <Icon
                  name={tab.icon}
                  size={14}
                  color={active ? theme.primaryForeground : theme.muted}
                />
                <Text
                  fontSize={13}
                  fontWeight={active ? "semibold" : "medium"}
                  color={active ? theme.primaryForeground : theme.foreground}
                  numberOfLines={1}
                  iosRenderer="label"
                >
                  {tab.label}
                </Text>
              </Pressable>
            );
          })}
        </ScrollViewContent>
      </ScrollView>
      <View layout={{ flex: 1 }}>
        {activeTab === "overview" ? (
          <OverviewTab environmentId={environmentId} canOperate={canOperate} />
        ) : activeTab === "soul" ? (
          <SoulTab environmentId={environmentId} canOperate={canOperate} />
        ) : activeTab === "memory" ? (
          <MemoryTab environmentId={environmentId} canOperate={canOperate} />
        ) : activeTab === "files" ? (
          <FilesTab environmentId={environmentId} />
        ) : activeTab === "skills" ? (
          <PersonalAgentSkillsTab environmentId={environmentId} canOperate={canOperate} />
        ) : activeTab === "automations" ? (
          <PersonalAgentAutomationsTab environmentId={environmentId} canOperate={canOperate} />
        ) : (
          <PersonalAgentDevicesTab environmentId={environmentId} canOperate={canOperate} />
        )}
      </View>
    </View>
  );
}
