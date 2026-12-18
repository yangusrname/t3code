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
  type PersonalSkillSource,
  type PersonalSkillSummary,
} from "@t3tools/contracts";
import { themeColorWithAlpha } from "@t3tools/shared/mobileTheme";
import { AsyncResult } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { msg } from "gt-i18n";
import { useState } from "react";
import { Text, TextInput, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { commandError, formatQueryError } from "../../state/forge.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { dismissKeyboard, impactHaptic } from "../../ui/uikit.ts";
import { Note, SettingsPage, Switch, ToggleRow } from "../settings/controls.tsx";
import { BadgePill, Hairline, HubErrorCard, HubLoadingCard } from "./PersonalAgentHubShared.tsx";

type SkillSourceFilter = "all" | PersonalSkillSource;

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
  const mutating = saving || toggling || locking;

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
        input: { id: props.skill.id, enabled: nextEnabled },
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
        input: { id: props.skill.id, locked: nextLocked },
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
        <Button
          key="save"
          label={saving ? m(msg("Saving…")) : m(msg("Save SKILL.md"))}
          tone="primary"
          fullWidth
          disabled={!isDirty || mutating}
          onPress={handleSave}
        />
      )}
    </SettingsPage>
  );
}

function SkillDetailView(props: {
  readonly environmentId: EnvironmentId;
  readonly skillId: string;
  readonly canOperate: boolean;
  readonly onBack: () => void;
  readonly onSkillsChanged: () => void;
}) {
  const m = useMessages();
  const detailAtom = serverEnvironment.personalAgentSkillDetail({
    environmentId: props.environmentId,
    input: { id: props.skillId },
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
      skill={skill}
      waiting={detailResult.waiting}
      canOperate={props.canOperate}
      onBack={props.onBack}
      onRefresh={refresh}
      onSkillsChanged={props.onSkillsChanged}
    />
  );
}

export function PersonalAgentSkillsTab(props: {
  readonly environmentId: EnvironmentId;
  readonly canOperate: boolean;
}) {
  const theme = useTheme();
  const m = useMessages();
  const skillsAtom = serverEnvironment.personalAgentSkills({
    environmentId: props.environmentId,
    input: {},
  });
  const skillsResult = useAtomValue(skillsAtom);
  const listData = AsyncResult.getOrElse(skillsResult, () => null);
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
        skillId={selectedSkillId}
        canOperate={props.canOperate}
        onBack={() => setSelectedSkillId(null)}
        onSkillsChanged={refresh}
      />
    );
  }

  if (skillsResult._tag === "Failure" && listData === null) {
    return (
      <SettingsPage>
        <HubErrorCard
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
        <HubLoadingCard label={m(msg("Loading skills…"))} />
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
        input: { id: skill.id, enabled },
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
        input: { id: skill.id, locked: !skill.locked },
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
