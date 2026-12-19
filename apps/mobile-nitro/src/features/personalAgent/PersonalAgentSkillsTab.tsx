import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  type EnvironmentId,
  PersonalAgentHubError,
  type PersonalSkillDetail,
  type PersonalSkillHubItem,
  type PersonalSkillHubScanResult,
  type PersonalSkillScanRiskLevel,
  type PersonalSkillSource,
  type PersonalSkillSummary,
} from "@t3tools/contracts";
import { themeColorWithAlpha } from "@t3tools/shared/mobileTheme";
import { AsyncResult } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { msg } from "gt-i18n";
import { useRef, useState } from "react";
import { Text, TextInput, type TextInputRef, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { commandError, formatQueryError } from "../../state/forge.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { ActivityIndicator } from "../../ui/ActivityIndicator.tsx";
import { Button } from "../../ui/Button.tsx";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { SegmentedControl } from "../../ui/SegmentedControl.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert, confirmAlert, dismissKeyboard, impactHaptic } from "../../ui/uikit.ts";
import { Note, SettingsPage, Switch, ToggleRow } from "../settings/controls.tsx";
import { BadgePill, Hairline, HubErrorCard, HubLoadingCard } from "./PersonalAgentHubShared.tsx";

type SkillsTabMode = "installed" | "hub";
type SkillSourceFilter = "all" | PersonalSkillSource;

const MAX_SCAN_PREVIEW_CHARS = 500;

function truncateScanPreview(preview: string): string {
  const trimmed = preview.trim();
  if (trimmed.length <= MAX_SCAN_PREVIEW_CHARS) return trimmed;
  return `${trimmed.slice(0, MAX_SCAN_PREVIEW_CHARS)}…`;
}

function riskLevelLabel(
  riskLevel: PersonalSkillScanRiskLevel,
  m: ReturnType<typeof useMessages>,
): string {
  switch (riskLevel) {
    case "low":
      return m(msg("Low risk"));
    case "medium":
      return m(msg("Medium risk"));
    case "high":
      return m(msg("High risk"));
  }
}

function riskLevelColor(
  riskLevel: PersonalSkillScanRiskLevel,
  theme: ReturnType<typeof useTheme>,
): string {
  switch (riskLevel) {
    case "low":
      return theme.online;
    case "medium":
      return theme.warning;
    case "high":
      return theme.danger;
  }
}

function riskLevelIcon(riskLevel: PersonalSkillScanRiskLevel): string {
  switch (riskLevel) {
    case "low":
      return "checkmark.shield";
    case "medium":
      return "exclamationmark.shield";
    case "high":
      return "exclamationmark.triangle";
  }
}

const isPersonalAgentHubError = Schema.is(PersonalAgentHubError);

function skillSourceLabel(source: PersonalSkillSource, m: ReturnType<typeof useMessages>): string {
  switch (source) {
    case "hermes":
      return m(msg("Hermes"));
    case "project":
      return m(msg("Project"));
    case "user":
      return m(msg("User"));
  }
}

function skillSourceColor(source: PersonalSkillSource, theme: ReturnType<typeof useTheme>): string {
  switch (source) {
    case "hermes":
      return theme.online;
    case "project":
      return theme.primaryText;
    case "user":
      return theme.secondary;
  }
}

function SkillMarkdownEditor(props: {
  readonly environmentId: EnvironmentId;
  readonly profileId?: string | undefined;
  readonly skill: PersonalSkillDetail;
  readonly waiting: boolean;
  readonly canOperate: boolean;
  readonly onBack: () => void;
  readonly onRefresh: () => void;
  readonly onSkillsChanged: () => void;
}) {
  const theme = useTheme();
  const m = useMessages();
  const [loadedEtag, setLoadedEtag] = useState(props.skill.etag);
  const [loadedContent, setLoadedContent] = useState(props.skill.content);
  const [draftContent, setDraftContent] = useState(props.skill.content);
  const [editorRevision, setEditorRevision] = useState(0);
  const [conflictMessage, setConflictMessage] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [toggling, setToggling] = useState(false);
  const [locking, setLocking] = useState(false);
  const [uninstalling, setUninstalling] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (props.skill.etag !== loadedEtag) {
    const isLocallyDirty = draftContent !== loadedContent;
    if (!isLocallyDirty) {
      setLoadedEtag(props.skill.etag);
      setLoadedContent(props.skill.content);
      setDraftContent(props.skill.content);
      setEditorRevision((prev) => prev + 1);
      setConflictMessage(null);
    }
  }

  const isDirty = draftContent !== loadedContent;
  const staleOnServer = props.skill.etag !== loadedEtag;
  const canEditMarkdown = props.canOperate && !props.skill.locked;
  const canUninstall = props.canOperate && props.skill.source === "hermes" && !props.skill.locked;
  const mutating = saving || toggling || locking || uninstalling;

  const handleReload = () => {
    setConflictMessage(null);
    setError(null);
    setLoadedEtag(props.skill.etag);
    setLoadedContent(props.skill.content);
    setDraftContent(props.skill.content);
    setEditorRevision((prev) => prev + 1);
    props.onRefresh();
  };

  const handleToggleEnabled = (nextEnabled: boolean) => {
    if (!props.canOperate || mutating) return;
    setToggling(true);
    setError(null);
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.togglePersonalAgentSkill,
      {
        environmentId: props.environmentId,
        input: {
          ...(props.profileId ? { profileId: props.profileId } : {}),
          id: props.skill.id,
          enabled: nextEnabled,
        },
      },
      { reportFailure: false },
    ).then((result) => {
      setToggling(false);
      const failure = commandError(result, m);
      if (failure !== null) {
        setError(failure);
        return;
      }
      impactHaptic();
      props.onRefresh();
      props.onSkillsChanged();
    });
  };

  const handleToggleLock = (nextLocked: boolean) => {
    if (!props.canOperate || mutating) return;
    setLocking(true);
    setError(null);
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.setPersonalAgentSkillLock,
      {
        environmentId: props.environmentId,
        input: {
          ...(props.profileId ? { profileId: props.profileId } : {}),
          id: props.skill.id,
          locked: nextLocked,
        },
      },
      { reportFailure: false },
    ).then((result) => {
      setLocking(false);
      const failure = commandError(result, m);
      if (failure !== null) {
        setError(failure);
        return;
      }
      impactHaptic();
      props.onRefresh();
      props.onSkillsChanged();
    });
  };

  const handleSave = () => {
    if (!canEditMarkdown || !isDirty || mutating) return;
    dismissKeyboard();
    setSaving(true);
    setError(null);
    setConflictMessage(null);
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.savePersonalAgentSkill,
      {
        environmentId: props.environmentId,
        input: {
          ...(props.profileId ? { profileId: props.profileId } : {}),
          id: props.skill.id,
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
        const detail = commandError(result, m) ?? m(msg("Could not save SKILL.md."));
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
      props.onSkillsChanged();
    });
  };

  const handleUninstall = () => {
    if (!canUninstall || mutating) return;
    void confirmAlert({
      title: m(msg("Uninstall skill?")),
      message: m(msg`Remove "${{ name: props.skill.name }}" from Hermes skills?`),
      confirmTitle: m(msg("Uninstall")),
      destructive: true,
    }).then((confirmed) => {
      if (!confirmed) return;
      setUninstalling(true);
      setError(null);
      void runAtomCommand(
        appAtomRegistry,
        serverEnvironment.uninstallPersonalAgentSkill,
        {
          environmentId: props.environmentId,
          input: {
            ...(props.profileId ? { profileId: props.profileId } : {}),
            name: props.skill.name,
          },
        },
        { reportFailure: false },
      ).then((result) => {
        setUninstalling(false);
        const failure = commandError(result, m);
        if (failure !== null || result._tag !== "Success") {
          setError(failure ?? m(msg("Could not uninstall skill.")));
          return;
        }
        if (!result.value.ok) {
          setError(result.value.detail);
          return;
        }
        impactHaptic();
        props.onSkillsChanged();
        props.onBack();
      });
    });
  };

  const sourceColor = skillSourceColor(props.skill.source, theme);

  return (
    <SettingsPage lazy refreshControl={{ refreshing: props.waiting, onRefresh: props.onRefresh }}>
      <GroupedSection key="back">
        <GroupedRow icon="arrow.left" title={m(msg("Back to skills"))} onPress={props.onBack} />
      </GroupedSection>

      <GroupedSection key="summary" title={props.skill.name} footer={props.skill.path}>
        <View layout={{ padding: 16, gap: 10 }}>
          <View layout={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
            <BadgePill label={skillSourceLabel(props.skill.source, m)} color={sourceColor} />
            {props.skill.category.trim() !== "" ? (
              <BadgePill
                label={props.skill.category}
                color={theme.secondary}
                background={theme.subtle}
              />
            ) : null}
            {props.skill.usageCount > 0 ? (
              <BadgePill
                label={m(msg`${{ count: props.skill.usageCount }} uses`)}
                color={theme.muted}
                background={theme.subtle}
              />
            ) : null}
          </View>
          {props.skill.description.trim() !== "" ? (
            <Text fontSize={14} color={theme.secondary} numberOfLines={0} lineHeight={20}>
              {props.skill.description}
            </Text>
          ) : null}
        </View>
        <Hairline />
        <ToggleRow
          title={m(msg("Enabled"))}
          description={m(msg("Allow the personal agent to invoke this skill."))}
          value={props.skill.enabled}
          disabled={!props.canOperate || mutating}
          onChange={handleToggleEnabled}
        />
        <Hairline />
        <ToggleRow
          title={m(msg("Locked"))}
          description={m(msg("Prevent edits to SKILL.md while locked."))}
          value={props.skill.locked}
          disabled={!props.canOperate || mutating}
          onChange={handleToggleLock}
        />
      </GroupedSection>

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
                {m(msg("SKILL.md changed on the server"))}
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

      <GroupedSection key="editor" title={m(msg("SKILL.md"))}>
        <View layout={{ paddingLeft: 14, paddingRight: 14, paddingTop: 10, paddingBottom: 10 }}>
          <TextInput
            key={`skill-editor:${props.skill.id}:${editorRevision}`}
            defaultValue={draftContent}
            placeholder={m(msg("Write skill instructions in Markdown…"))}
            multiline
            onTextChanged={(change) => setDraftContent(change.text)}
            onBeforeTextChange={(edit) => (canEditMarkdown ? edit.proposedText : edit.text)}
            layout={{ minHeight: 240, maxHeight: 420 }}
          />
        </View>
      </GroupedSection>

      {error === null ? null : (
        <Note key="error" tone="danger">
          {error}
        </Note>
      )}

      {!props.canOperate ? (
        <Note key="readonly">{m(msg("You have read-only access on this environment."))}</Note>
      ) : props.skill.locked ? (
        <Note key="locked">
          {m(msg("This skill is locked. Unlock it above to edit SKILL.md."))}
        </Note>
      ) : (
        <View key="actions" layout={{ gap: 10 }}>
          <Button
            label={saving ? m(msg("Saving…")) : m(msg("Save SKILL.md"))}
            tone="primary"
            fullWidth
            disabled={!isDirty || mutating}
            onPress={handleSave}
          />
          {canUninstall ? (
            <Button
              label={uninstalling ? m(msg("Uninstalling…")) : m(msg("Uninstall skill"))}
              icon="trash"
              tone="danger"
              fullWidth
              disabled={mutating}
              onPress={handleUninstall}
            />
          ) : null}
        </View>
      )}
    </SettingsPage>
  );
}

function SkillDetailView(props: {
  readonly environmentId: EnvironmentId;
  readonly profileId?: string | undefined;
  readonly skillId: string;
  readonly canOperate: boolean;
  readonly onBack: () => void;
  readonly onSkillsChanged: () => void;
}) {
  const m = useMessages();
  const detailAtom = serverEnvironment.personalAgentSkillDetail({
    environmentId: props.environmentId,
    input: { ...(props.profileId ? { profileId: props.profileId } : {}), id: props.skillId },
  });
  const detailResult = useAtomValue(detailAtom);
  const skill = AsyncResult.getOrElse(detailResult, () => null);
  const refresh = () => {
    appAtomRegistry.refresh(detailAtom);
  };

  if (detailResult._tag === "Failure" && skill === null) {
    return (
      <SettingsPage>
        <GroupedSection key="back">
          <GroupedRow icon="arrow.left" title={m(msg("Back to skills"))} onPress={props.onBack} />
        </GroupedSection>
        <HubErrorCard
          key="error"
          title={m(msg("Could not load skill"))}
          detail={formatQueryError(detailResult.cause, m)}
          onRetry={refresh}
        />
      </SettingsPage>
    );
  }

  if (skill === null) {
    return (
      <SettingsPage>
        <GroupedSection key="back">
          <GroupedRow icon="arrow.left" title={m(msg("Back to skills"))} onPress={props.onBack} />
        </GroupedSection>
        <HubLoadingCard key="loading" label={m(msg("Loading SKILL.md…"))} />
      </SettingsPage>
    );
  }

  return (
    <SkillMarkdownEditor
      environmentId={props.environmentId}
      profileId={props.profileId}
      skill={skill}
      waiting={detailResult.waiting}
      canOperate={props.canOperate}
      onBack={props.onBack}
      onRefresh={refresh}
      onSkillsChanged={props.onSkillsChanged}
    />
  );
}

function SkillHubMarketView(props: {
  readonly environmentId: EnvironmentId;
  readonly profileId?: string | undefined;
  readonly canOperate: boolean;
  readonly onInstalled: () => void;
}) {
  const theme = useTheme();
  const m = useMessages();
  const searchInputRef = useRef<TextInputRef | null>(null);
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [items, setItems] = useState<ReadonlyArray<PersonalSkillHubItem>>([]);
  const [scanningId, setScanningId] = useState<string | null>(null);
  const [scanResults, setScanResults] = useState<
    Readonly<Record<string, PersonalSkillHubScanResult>>
  >({});
  const [scanErrors, setScanErrors] = useState<Readonly<Record<string, string>>>({});
  const [installingId, setInstallingId] = useState<string | null>(null);
  const [installError, setInstallError] = useState<string | null>(null);

  const handleSearch = () => {
    const trimmed = query.trim();
    if (trimmed.length === 0 || searching) return;
    dismissKeyboard();
    setSearching(true);
    setSearchError(null);
    setInstallError(null);
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.searchPersonalAgentSkillHub,
      {
        environmentId: props.environmentId,
        input: {
          ...(props.profileId ? { profileId: props.profileId } : {}),
          query: trimmed,
          limit: 20,
        },
      },
      { reportFailure: false },
    ).then((result) => {
      setSearching(false);
      setHasSearched(true);
      const failure = commandError(result, m);
      if (failure !== null || result._tag !== "Success") {
        setSearchError(failure ?? m(msg("Could not search Skills Hub.")));
        return;
      }
      setItems(result.value.items);
    });
  };

  const handleScan = (item: PersonalSkillHubItem) => {
    if (scanningId !== null || installingId !== null) return;
    setScanningId(item.identifier);
    setInstallError(null);
    setScanErrors((prev) => {
      const next = { ...prev };
      delete next[item.identifier];
      return next;
    });
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.scanPersonalAgentSkillHub,
      {
        environmentId: props.environmentId,
        input: {
          ...(props.profileId ? { profileId: props.profileId } : {}),
          identifier: item.identifier,
        },
      },
      { reportFailure: false },
    ).then((result) => {
      setScanningId(null);
      const failure = commandError(result, m);
      if (failure !== null || result._tag !== "Success") {
        const message = failure ?? m(msg("Could not scan skill."));
        setScanErrors((prev) => ({ ...prev, [item.identifier]: message }));
        return;
      }
      impactHaptic();
      setScanResults((prev) => ({ ...prev, [item.identifier]: result.value }));
    });
  };

  const performInstall = (item: PersonalSkillHubItem) => {
    setInstallingId(item.identifier);
    setInstallError(null);
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.installPersonalAgentSkillHub,
      {
        environmentId: props.environmentId,
        input: {
          ...(props.profileId ? { profileId: props.profileId } : {}),
          identifier: item.identifier,
          ...(item.category !== null && item.category.trim() !== ""
            ? { category: item.category.trim() }
            : {}),
        },
      },
      { reportFailure: false },
    ).then((result) => {
      setInstallingId(null);
      const failure = commandError(result, m);
      if (failure !== null || result._tag !== "Success") {
        setInstallError(failure ?? m(msg("Could not install skill.")));
        return;
      }
      if (!result.value.ok) {
        setInstallError(result.value.detail);
        return;
      }
      impactHaptic();
      alert(m(msg("Skill installed")), result.value.detail);
      props.onInstalled();
    });
  };

  const handleInstall = (item: PersonalSkillHubItem) => {
    const scanResult = scanResults[item.identifier];
    if (
      !props.canOperate ||
      scanResult === undefined ||
      scanningId !== null ||
      installingId !== null
    ) {
      return;
    }
    if (scanResult.riskLevel === "high") {
      void confirmAlert({
        title: m(msg("High-risk skill detected")),
        message: m(
          msg`Security scan found ${{ count: scanResult.findings.length }} finding(s) in "${{ name: item.name || item.identifier }}". Install anyway?`,
        ),
        confirmTitle: m(msg("Install anyway")),
        destructive: true,
      }).then((confirmed) => {
        if (!confirmed) return;
        performInstall(item);
      });
      return;
    }
    performInstall(item);
  };

  return (
    <>
      <GroupedSection key="hub-search" title={m(msg("Search Skills Hub"))}>
        <View layout={{ padding: 14, gap: 10 }}>
          <View
            layout={{ paddingLeft: 12, paddingRight: 12, paddingTop: 6, paddingBottom: 6 }}
            style={{ background: theme.inputBackground, cornerRadius: 10 }}
          >
            <TextInput
              ref={searchInputRef}
              defaultValue={query}
              placeholder={m(msg("Search Hermes skills hub…"))}
              onTextChanged={(change) => setQuery(change.text)}
              layout={{ height: 34 }}
            />
          </View>
          <Button
            label={searching ? m(msg("Searching…")) : m(msg("Search"))}
            icon="magnifyingglass"
            tone="primary"
            compact
            fullWidth
            disabled={query.trim().length === 0 || searching}
            onPress={handleSearch}
          />
        </View>
      </GroupedSection>

      {searchError === null ? null : (
        <Note key="hub-search-error" tone="danger">
          {searchError}
        </Note>
      )}

      {installError === null ? null : (
        <Note key="hub-install-error" tone="danger">
          {installError}
        </Note>
      )}

      <GroupedSection key="hub-results" title={`${m(msg("Results"))} (${items.length})`}>
        {searching && items.length === 0 ? (
          <HubLoadingCard label={m(msg("Searching Skills Hub…"))} />
        ) : !hasSearched ? (
          <View layout={{ padding: 18 }}>
            <Text fontSize={14} color={theme.secondary}>
              {m(msg("Enter a keyword above to search the Hermes Skills Hub."))}
            </Text>
          </View>
        ) : items.length === 0 ? (
          <View layout={{ padding: 18 }}>
            <Text fontSize={14} color={theme.secondary}>
              {m(msg("No matching skills found in the hub."))}
            </Text>
          </View>
        ) : (
          items.map((item, index) => {
            const scanResult = scanResults[item.identifier];
            const scanError = scanErrors[item.identifier];
            const isScanning = scanningId === item.identifier;
            const isInstalling = installingId === item.identifier;
            const rowBusy = scanningId !== null || installingId !== null;
            const installDisabled = !props.canOperate || scanResult === undefined || rowBusy;
            const displayName = item.name.trim() || item.identifier;
            const previewText = scanResult ? truncateScanPreview(scanResult.preview) : "";
            const riskColor = scanResult
              ? riskLevelColor(scanResult.riskLevel, theme)
              : theme.muted;

            return (
              <View key={item.identifier}>
                {index > 0 ? <Hairline /> : null}
                <View layout={{ padding: 16, gap: 10 }}>
                  <View layout={{ gap: 4 }}>
                    <View
                      layout={{
                        flexDirection: "row",
                        flexWrap: "wrap",
                        alignItems: "center",
                        gap: 6,
                      }}
                    >
                      <Text fontSize={15} fontWeight="semibold" color={theme.foreground}>
                        {displayName}
                      </Text>
                      {item.source.trim() !== "" ? (
                        <BadgePill label={item.source} color={theme.primaryText} />
                      ) : null}
                      {item.category !== null && item.category.trim() !== "" ? (
                        <BadgePill
                          label={item.category}
                          color={theme.secondary}
                          background={theme.subtle}
                        />
                      ) : null}
                    </View>
                    {displayName !== item.identifier ? (
                      <Text fontSize={12} color={theme.muted} numberOfLines={1}>
                        {item.identifier}
                      </Text>
                    ) : null}
                    {item.description.trim() !== "" ? (
                      <Text fontSize={13} color={theme.secondary} numberOfLines={3} lineHeight={18}>
                        {item.description}
                      </Text>
                    ) : null}
                  </View>

                  {scanError === undefined ? null : (
                    <Text fontSize={12} color={theme.danger} numberOfLines={0}>
                      {scanError}
                    </Text>
                  )}

                  {scanResult === undefined ? null : (
                    <View
                      layout={{ padding: 12, gap: 8 }}
                      style={{ background: theme.subtle, cornerRadius: 12 }}
                    >
                      <View
                        layout={{
                          flexDirection: "row",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                        }}
                      >
                        <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                          <Icon
                            name={riskLevelIcon(scanResult.riskLevel)}
                            size={15}
                            color={riskColor}
                          />
                          <Text fontSize={13} fontWeight="semibold" color={theme.foreground}>
                            {m(msg("Security scan"))}
                          </Text>
                        </View>
                        <BadgePill
                          label={riskLevelLabel(scanResult.riskLevel, m)}
                          color={riskColor}
                        />
                      </View>

                      {scanResult.findings.length === 0 ? (
                        <Text fontSize={12} color={theme.online}>
                          {m(msg("No security findings detected."))}
                        </Text>
                      ) : (
                        <View layout={{ gap: 6 }}>
                          {scanResult.findings.map((finding) => {
                            const findingColor = riskLevelColor(finding.severity, theme);
                            return (
                              <View
                                key={`${finding.severity}:${finding.rule}:${finding.detail}`}
                                layout={{ gap: 2 }}
                              >
                                <View
                                  layout={{
                                    flexDirection: "row",
                                    flexWrap: "wrap",
                                    alignItems: "center",
                                    gap: 6,
                                  }}
                                >
                                  <BadgePill
                                    label={riskLevelLabel(finding.severity, m)}
                                    color={findingColor}
                                  />
                                  <Text
                                    fontSize={12}
                                    fontWeight="semibold"
                                    color={theme.foreground}
                                  >
                                    {finding.rule}
                                  </Text>
                                </View>
                                <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
                                  {finding.detail}
                                </Text>
                              </View>
                            );
                          })}
                        </View>
                      )}

                      {previewText !== "" ? (
                        <View
                          layout={{ padding: 10 }}
                          style={{ background: theme.inputBackground, cornerRadius: 8 }}
                        >
                          <Text fontSize={11} color={theme.secondary} numberOfLines={8}>
                            {previewText}
                          </Text>
                        </View>
                      ) : null}
                    </View>
                  )}

                  <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <Pressable
                      onPress={() => handleScan(item)}
                      disabled={rowBusy}
                      layout={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 6,
                        paddingLeft: 12,
                        paddingRight: 12,
                        paddingTop: 7,
                        paddingBottom: 7,
                      }}
                      style={{
                        background: themeColorWithAlpha(theme.primary, 0.14),
                        cornerRadius: 999,
                        ...(rowBusy && !isScanning ? { opacity: 0.5 } : {}),
                      }}
                    >
                      {isScanning ? (
                        <ActivityIndicator layout={{ width: 12, height: 12 }} />
                      ) : (
                        <Icon name="checkmark.shield" size={13} color={theme.primaryText} />
                      )}
                      <Text fontSize={13} fontWeight="semibold" color={theme.primaryText}>
                        {isScanning
                          ? m(msg("Scanning…"))
                          : scanResult
                            ? m(msg("Rescan"))
                            : m(msg("Scan"))}
                      </Text>
                    </Pressable>

                    <Pressable
                      onPress={() => handleInstall(item)}
                      disabled={installDisabled}
                      layout={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 6,
                        paddingLeft: 12,
                        paddingRight: 12,
                        paddingTop: 7,
                        paddingBottom: 7,
                      }}
                      style={{
                        background: installDisabled
                          ? theme.subtleStrong
                          : scanResult?.riskLevel === "high"
                            ? theme.dangerBackground
                            : theme.primary,
                        cornerRadius: 999,
                        ...(installDisabled ? { opacity: 0.5 } : {}),
                      }}
                    >
                      {isInstalling ? (
                        <ActivityIndicator layout={{ width: 12, height: 12 }} />
                      ) : (
                        <Icon
                          name="tray.and.arrow.down"
                          size={13}
                          color={
                            installDisabled
                              ? theme.muted
                              : scanResult?.riskLevel === "high"
                                ? theme.danger
                                : theme.primaryForeground
                          }
                        />
                      )}
                      <Text
                        fontSize={13}
                        fontWeight="semibold"
                        color={
                          installDisabled
                            ? theme.muted
                            : scanResult?.riskLevel === "high"
                              ? theme.danger
                              : theme.primaryForeground
                        }
                      >
                        {isInstalling ? m(msg("Installing…")) : m(msg("Install"))}
                      </Text>
                    </Pressable>
                  </View>

                  {scanResult === undefined ? (
                    <Text fontSize={12} color={theme.muted}>
                      {m(msg("Scan required before installing."))}
                    </Text>
                  ) : null}
                </View>
              </View>
            );
          })
        )}
      </GroupedSection>
    </>
  );
}

export function PersonalAgentSkillsTab(props: {
  readonly environmentId: EnvironmentId;
  readonly profileId?: string | undefined;
  readonly canOperate: boolean;
}) {
  const theme = useTheme();
  const m = useMessages();
  const skillsAtom = serverEnvironment.personalAgentSkills({
    environmentId: props.environmentId,
    input: props.profileId ? { profileId: props.profileId } : {},
  });
  const skillsResult = useAtomValue(skillsAtom);
  const listData = AsyncResult.getOrElse(skillsResult, () => null);
  const [mode, setMode] = useState<SkillsTabMode>("installed");
  const [sourceFilter, setSourceFilter] = useState<SkillSourceFilter>("all");
  const [selectedSkillId, setSelectedSkillId] = useState<string | null>(null);
  const [busySkillId, setBusySkillId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = () => {
    appAtomRegistry.refresh(skillsAtom);
  };

  if (selectedSkillId !== null) {
    return (
      <SkillDetailView
        environmentId={props.environmentId}
        profileId={props.profileId}
        skillId={selectedSkillId}
        canOperate={props.canOperate}
        onBack={() => setSelectedSkillId(null)}
        onSkillsChanged={refresh}
      />
    );
  }

  const modeToggle = (
    <SegmentedControl
      key="mode-toggle"
      compact
      options={[
        { value: "installed" as const, label: m(msg("Installed")) },
        { value: "hub" as const, label: m(msg("Hub Market")) },
      ]}
      selected={mode}
      onSelect={(next) => {
        setMode(next);
        setError(null);
      }}
    />
  );

  if (mode === "hub") {
    return (
      <SettingsPage lazy>
        {modeToggle}
        <SkillHubMarketView
          environmentId={props.environmentId}
          profileId={props.profileId}
          canOperate={props.canOperate}
          onInstalled={refresh}
        />
        {props.canOperate ? null : (
          <Note key="readonly">{m(msg("You have read-only access on this environment."))}</Note>
        )}
      </SettingsPage>
    );
  }

  if (skillsResult._tag === "Failure" && listData === null) {
    return (
      <SettingsPage>
        {modeToggle}
        <HubErrorCard
          key="skills-error"
          title={m(msg("Could not load skills"))}
          detail={formatQueryError(skillsResult.cause, m)}
          onRetry={refresh}
        />
      </SettingsPage>
    );
  }

  if (listData === null) {
    return (
      <SettingsPage>
        {modeToggle}
        <HubLoadingCard key="skills-loading" label={m(msg("Loading skills…"))} />
      </SettingsPage>
    );
  }

  const handleToggleSkill = (skill: PersonalSkillSummary, enabled: boolean) => {
    if (!props.canOperate || busySkillId !== null) return;
    setBusySkillId(skill.id);
    setError(null);
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.togglePersonalAgentSkill,
      {
        environmentId: props.environmentId,
        input: {
          ...(props.profileId ? { profileId: props.profileId } : {}),
          id: skill.id,
          enabled,
        },
      },
      { reportFailure: false },
    ).then((result) => {
      setBusySkillId(null);
      const failure = commandError(result, m);
      if (failure !== null) {
        setError(failure);
        return;
      }
      impactHaptic();
      refresh();
    });
  };

  const handleToggleLock = (skill: PersonalSkillSummary) => {
    if (!props.canOperate || busySkillId !== null) return;
    setBusySkillId(skill.id);
    setError(null);
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.setPersonalAgentSkillLock,
      {
        environmentId: props.environmentId,
        input: {
          ...(props.profileId ? { profileId: props.profileId } : {}),
          id: skill.id,
          locked: !skill.locked,
        },
      },
      { reportFailure: false },
    ).then((result) => {
      setBusySkillId(null);
      const failure = commandError(result, m);
      if (failure !== null) {
        setError(failure);
        return;
      }
      impactHaptic();
      refresh();
    });
  };

  const handleUninstallSkill = (skill: PersonalSkillSummary) => {
    if (!props.canOperate || skill.source !== "hermes" || skill.locked || busySkillId !== null) {
      return;
    }
    void confirmAlert({
      title: m(msg("Uninstall skill?")),
      message: m(msg`Remove "${{ name: skill.name }}" from Hermes skills?`),
      confirmTitle: m(msg("Uninstall")),
      destructive: true,
    }).then((confirmed) => {
      if (!confirmed) return;
      setBusySkillId(skill.id);
      setError(null);
      void runAtomCommand(
        appAtomRegistry,
        serverEnvironment.uninstallPersonalAgentSkill,
        {
          environmentId: props.environmentId,
          input: {
            ...(props.profileId ? { profileId: props.profileId } : {}),
            name: skill.name,
          },
        },
        { reportFailure: false },
      ).then((result) => {
        setBusySkillId(null);
        const failure = commandError(result, m);
        if (failure !== null || result._tag !== "Success") {
          setError(failure ?? m(msg("Could not uninstall skill.")));
          return;
        }
        if (!result.value.ok) {
          setError(result.value.detail);
          return;
        }
        impactHaptic();
        refresh();
      });
    });
  };

  const filterOptions: ReadonlyArray<{
    readonly value: SkillSourceFilter;
    readonly label: string;
  }> = [
    { value: "all", label: m(msg("All")) },
    { value: "hermes", label: m(msg("Hermes")) },
    { value: "project", label: m(msg("Project")) },
    { value: "user", label: m(msg("User")) },
  ];

  const filteredSkills =
    sourceFilter === "all"
      ? listData.skills
      : listData.skills.filter((skill) => skill.source === sourceFilter);

  return (
    <SettingsPage lazy refreshControl={{ refreshing: skillsResult.waiting, onRefresh: refresh }}>
      {modeToggle}

      <View key="filters" layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {filterOptions.map((option) => {
          const active = sourceFilter === option.value;
          return (
            <Pressable
              key={option.value}
              onPress={() => setSourceFilter(option.value)}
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
                {option.label}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {error === null ? null : (
        <Note key="error" tone="danger">
          {error}
        </Note>
      )}

      <GroupedSection key="skills-list" title={`${m(msg("Skills"))} (${filteredSkills.length})`}>
        {filteredSkills.length === 0 ? (
          <View layout={{ padding: 18 }}>
            <Text fontSize={14} color={theme.secondary}>
              {m(msg("No skills found for this filter."))}
            </Text>
          </View>
        ) : (
          filteredSkills.map((skill, index) => {
            const sourceColor = skillSourceColor(skill.source, theme);
            const rowBusy = busySkillId === skill.id;
            const controlsDisabled = !props.canOperate || busySkillId !== null;
            const canUninstall = props.canOperate && skill.source === "hermes" && !skill.locked;
            return (
              <View key={skill.id}>
                {index > 0 ? <Hairline /> : null}
                <View
                  layout={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 10,
                    paddingLeft: 16,
                    paddingRight: 14,
                    paddingTop: 12,
                    paddingBottom: 12,
                  }}
                >
                  <Pressable
                    onPress={() => setSelectedSkillId(skill.id)}
                    layout={{ flex: 1, gap: 6 }}
                  >
                    <View
                      layout={{
                        flexDirection: "row",
                        flexWrap: "wrap",
                        alignItems: "center",
                        gap: 6,
                      }}
                    >
                      <Text
                        fontSize={15}
                        fontWeight="semibold"
                        color={skill.enabled ? theme.foreground : theme.muted}
                        numberOfLines={1}
                      >
                        {skill.name}
                      </Text>
                      <BadgePill label={skillSourceLabel(skill.source, m)} color={sourceColor} />
                      {skill.category.trim() !== "" ? (
                        <BadgePill
                          label={skill.category}
                          color={theme.secondary}
                          background={theme.subtle}
                        />
                      ) : null}
                    </View>
                    {skill.description.trim() !== "" ? (
                      <Text fontSize={13} color={theme.secondary} numberOfLines={2} lineHeight={18}>
                        {skill.description}
                      </Text>
                    ) : null}
                    <View layout={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                      <Text fontSize={12} color={theme.primaryText}>
                        {m(msg("View SKILL.md"))}
                      </Text>
                      <Icon name="chevron.right" size={12} color={theme.primaryText} />
                    </View>
                  </Pressable>

                  <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    {canUninstall ? (
                      <Pressable
                        onPress={() => handleUninstallSkill(skill)}
                        disabled={controlsDisabled}
                        layout={{
                          width: 34,
                          height: 34,
                          alignItems: "center",
                          justifyContent: "center",
                        }}
                        style={{
                          background: theme.dangerBackground,
                          cornerRadius: 10,
                          ...(rowBusy ? { opacity: 0.5 } : {}),
                        }}
                      >
                        <Icon name="trash" size={16} color={theme.danger} />
                      </Pressable>
                    ) : null}
                    <Pressable
                      onPress={() => handleToggleLock(skill)}
                      disabled={controlsDisabled}
                      layout={{
                        width: 34,
                        height: 34,
                        alignItems: "center",
                        justifyContent: "center",
                      }}
                      style={{
                        background: skill.locked
                          ? themeColorWithAlpha(theme.warning, 0.16)
                          : theme.subtle,
                        cornerRadius: 10,
                        ...(rowBusy ? { opacity: 0.5 } : {}),
                      }}
                    >
                      <Icon
                        name={skill.locked ? "lock.fill" : "lock.open"}
                        size={16}
                        color={skill.locked ? theme.warning : theme.muted}
                      />
                    </Pressable>
                    <Switch
                      value={skill.enabled}
                      disabled={controlsDisabled}
                      onChange={(nextEnabled) => handleToggleSkill(skill, nextEnabled)}
                    />
                  </View>
                </View>
              </View>
            );
          })
        )}
      </GroupedSection>

      {props.canOperate ? null : (
        <Note key="readonly">{m(msg("You have read-only access on this environment."))}</Note>
      )}
    </SettingsPage>
  );
}
