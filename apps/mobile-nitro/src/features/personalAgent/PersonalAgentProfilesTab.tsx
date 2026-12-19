import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  HermesProfileRouteEntry,
  HermesProfileSummary,
} from "@t3tools/contracts";
import { themeColorWithAlpha } from "@t3tools/shared/mobileTheme";
import { AsyncResult } from "effect/reactivity";
import { msg } from "gt-i18n";
import { useState } from "react";
import { Text, TextInput, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { commandError, formatQueryError } from "../../state/forge.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert, dismissKeyboard, impactHaptic } from "../../ui/uikit.ts";
import { Note, SettingsPage } from "../settings/controls.tsx";
import { BadgePill, Hairline, HubErrorCard, HubLoadingCard } from "./PersonalAgentHubShared.tsx";

interface EditableRouteRow {
  readonly key: string;
  readonly name: string;
  readonly description: string;
}

function parseJsonArray(text: string): ReadonlyArray<unknown> | null {
  const trimmed = text.trim();
  if (!trimmed) return [];
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function getDelegationBackendOptions(
  configured: string,
  backends: ReadonlyArray<unknown>,
): ReadonlyArray<string> {
  const seen = new Set<string>();
  const options: Array<string> = [];
  const add = (value: string) => {
    const trimmed = value.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    options.push(trimmed);
  };
  for (const entry of backends) {
    if (typeof entry === "string") {
      add(entry);
    } else if (entry !== null && typeof entry === "object" && !Array.isArray(entry)) {
      const record = entry as Record<string, unknown>;
      if (typeof record.name === "string") add(record.name);
      else if (typeof record.id === "string") add(record.id);
    }
  }
  add(configured);
  if (options.length === 0) add("default");
  return options;
}

export function PersonalAgentProfilesTab(props: {
  readonly environmentId: EnvironmentId;
  readonly profileId?: string | undefined;
  readonly canOperate: boolean;
  readonly onSelectProfile: (nextProfileId: string | undefined) => void;
}) {
  const theme = useTheme();
  const m = useMessages();

  const profilesAtom = serverEnvironment.hermesProfiles({
    environmentId: props.environmentId,
    input: {},
  });
  const routingAtom = serverEnvironment.hermesDelegationRouting({
    environmentId: props.environmentId,
    input: props.profileId ? { profileId: props.profileId } : {},
  });
  const profilesResult = useAtomValue(profilesAtom);
  const routingResult = useAtomValue(routingAtom);

  const profilesData = AsyncResult.getOrElse(profilesResult, () => null);
  const routingData = AsyncResult.getOrElse(routingResult, () => null);

  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newDescription, setNewDescription] = useState("");
  const [newProvider, setNewProvider] = useState("");
  const [newModel, setNewModel] = useState("");
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const routingSignature = routingData ? JSON.stringify(routingData) : "";
  const [loadedSignature, setLoadedSignature] = useState("");
  const [loadedFormState, setLoadedFormState] = useState<{
    readonly backend: string;
    readonly modelMapDefault: string;
    readonly modelMapOptionsText: string;
    readonly routeDefault: string;
    readonly routesJson: string;
  } | null>(null);
  const [routingRevision, setRoutingRevision] = useState(0);
  const [backend, setBackend] = useState("default");
  const [modelMapDefault, setModelMapDefault] = useState("");
  const [modelMapOptionsText, setModelMapOptionsText] = useState("[]");
  const [routeDefault, setRouteDefault] = useState("");
  const [routeRows, setRouteRows] = useState<ReadonlyArray<EditableRouteRow>>([]);
  const [newRouteRevision, setNewRouteRevision] = useState(0);
  const [newRouteName, setNewRouteName] = useState("");
  const [newRouteDesc, setNewRouteDesc] = useState("");
  const [savingRouting, setSavingRouting] = useState(false);
  const [routingError, setRoutingError] = useState<string | null>(null);

  const currentRoutesJson = JSON.stringify(
    routeRows.map((row) => ({ name: row.name, description: row.description })),
  );
  const isRoutingDirty =
    loadedFormState !== null &&
    (backend !== loadedFormState.backend ||
      modelMapDefault !== loadedFormState.modelMapDefault ||
      modelMapOptionsText !== loadedFormState.modelMapOptionsText ||
      routeDefault !== loadedFormState.routeDefault ||
      currentRoutesJson !== loadedFormState.routesJson);

  if (
    routingData !== null &&
    routingSignature !== loadedSignature &&
    (loadedFormState === null || !isRoutingDirty)
  ) {
    const nextBackend = routingData.configured.trim() || "default";
    const nextModelMapDefault = routingData.modelMap.default ?? "";
    const nextModelMapOptionsText = JSON.stringify(routingData.modelMap.options, null, 2);
    const nextRouteDefault = routingData.profileRoutes.default ?? "";
    const nextRows = routingData.profileRoutes.profiles.map((entry, idx) => ({
      key: `${entry.name}-${idx}`,
      name: entry.name,
      description: entry.description ?? "",
    }));
    const nextRoutesJson = JSON.stringify(
      nextRows.map((row) => ({ name: row.name, description: row.description })),
    );
    setLoadedSignature(routingSignature);
    setLoadedFormState({
      backend: nextBackend,
      modelMapDefault: nextModelMapDefault,
      modelMapOptionsText: nextModelMapOptionsText,
      routeDefault: nextRouteDefault,
      routesJson: nextRoutesJson,
    });
    setBackend(nextBackend);
    setModelMapDefault(nextModelMapDefault);
    setModelMapOptionsText(nextModelMapOptionsText);
    setRouteDefault(nextRouteDefault);
    setRouteRows(nextRows);
    setRoutingRevision((rev) => rev + 1);
  }

  const backendOptions = routingData
    ? getDelegationBackendOptions(routingData.configured, routingData.backends)
    : [];

  const profiles: ReadonlyArray<HermesProfileSummary> = profilesData?.profiles ?? [];
  const activeProfileName = props.profileId ?? profiles.find((p) => p.isDefault)?.name ?? null;

  const refresh = () => {
    appAtomRegistry.refresh(profilesAtom);
    appAtomRegistry.refresh(routingAtom);
  };

  const handleCreateProfile = () => {
    if (!props.canOperate || creating) return;
    const name = newName.trim();
    if (!name) {
      setCreateError(m(msg("Profile name is required.")));
      return;
    }
    dismissKeyboard();
    setCreating(true);
    setCreateError(null);
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.createHermesProfile,
      {
        environmentId: props.environmentId,
        input: {
          name,
          ...(newDescription.trim() ? { description: newDescription.trim() } : {}),
          ...(newProvider.trim() ? { provider: newProvider.trim() } : {}),
          ...(newModel.trim() ? { model: newModel.trim() } : {}),
          shareAuth: true,
          mirrorCredentials: true,
        },
      },
      { reportFailure: false },
    ).then((result) => {
      setCreating(false);
      const failure = commandError(result, m);
      if (failure !== null || result._tag !== "Success") {
        setCreateError(failure ?? m(msg("Could not create profile.")));
        return;
      }
      impactHaptic();
      setNewName("");
      setNewDescription("");
      setNewProvider("");
      setNewModel("");
      setCreateOpen(false);
      refresh();
      props.onSelectProfile(result.value.name);
    });
  };

  const handleAddRoute = () => {
    const name = newRouteName.trim();
    if (!name) return;
    if (routeRows.some((r) => r.name === name)) return;
    setRouteRows((current) => [
      ...current,
      { key: `${name}-${Date.now()}`, name, description: newRouteDesc.trim() },
    ]);
    setNewRouteName("");
    setNewRouteDesc("");
    setNewRouteRevision((rev) => rev + 1);
  };

  const handleSaveRouting = () => {
    if (!props.canOperate || savingRouting) return;
    const options = parseJsonArray(modelMapOptionsText);
    if (options === null) {
      setRoutingError(m(msg("model_map.options must be a valid JSON array.")));
      return;
    }
    dismissKeyboard();
    setSavingRouting(true);
    setRoutingError(null);
    const sanitizedRoutes: Array<HermesProfileRouteEntry> = [];
    for (const row of routeRows) {
      const name = row.name.trim();
      if (!name) continue;
      const description = row.description.trim();
      sanitizedRoutes.push(description ? { name, description } : { name });
    }
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.updateHermesDelegationRouting,
      {
        environmentId: props.environmentId,
        input: {
          ...(props.profileId ? { profileId: props.profileId } : {}),
          ...(backend.trim() && backend !== loadedFormState?.backend
            ? { backend: backend.trim() }
            : {}),
          modelMap: {
            options: [...options],
            default: modelMapDefault.trim() || null,
          },
          profileRoutes: {
            profiles: sanitizedRoutes,
            default: routeDefault.trim() || null,
          },
        },
      },
      { reportFailure: false },
    ).then((result) => {
      setSavingRouting(false);
      const failure = commandError(result, m);
      if (failure !== null) {
        setRoutingError(failure);
        return;
      }
      impactHaptic();
      setLoadedFormState({
        backend,
        modelMapDefault,
        modelMapOptionsText,
        routeDefault,
        routesJson: currentRoutesJson,
      });
      alert(m(msg("Saved")), m(msg("Delegation routing updated.")));
      appAtomRegistry.refresh(routingAtom);
    });
  };

  const refreshing = profilesResult.waiting || routingResult.waiting;

  return (
    <SettingsPage lazy refreshControl={{ refreshing, onRefresh: refresh }}>
      {profilesResult._tag === "Failure" && profilesData === null ? (
        <HubErrorCard
          key="profiles-error"
          title={m(msg("Could not load profiles"))}
          detail={formatQueryError(profilesResult.cause, m)}
          onRetry={() => appAtomRegistry.refresh(profilesAtom)}
        />
      ) : (
        <GroupedSection key="profiles" title={`${m(msg("Profiles"))} (${profiles.length})`}>
          {profilesData === null ? (
            <HubLoadingCard label={m(msg("Loading profiles…"))} />
          ) : profiles.length === 0 ? (
            <View layout={{ padding: 16 }}>
              <Text fontSize={14} color={theme.secondary}>
                {m(msg("No Hermes profiles found yet."))}
              </Text>
            </View>
          ) : (
            profiles.map((profile, index) => {
              const selected = activeProfileName === profile.name;
              return (
                <View key={profile.name}>
                  {index > 0 ? <Hairline /> : null}
                  <Pressable
                    onPress={() =>
                      props.onSelectProfile(profile.isDefault ? undefined : profile.name)
                    }
                    layout={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 10,
                      paddingLeft: 16,
                      paddingRight: 16,
                      paddingTop: 12,
                      paddingBottom: 12,
                    }}
                    style={
                      selected
                        ? { background: themeColorWithAlpha(theme.primary, 0.08) }
                        : undefined
                    }
                  >
                    <View layout={{ flex: 1, gap: 4 }}>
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
                          color={theme.foreground}
                          numberOfLines={1}
                        >
                          {profile.displayName.trim() || profile.name}
                        </Text>
                        <Text fontSize={12} color={theme.muted}>
                          @{profile.name}
                        </Text>
                        {profile.isDefault ? (
                          <BadgePill
                            label={m(msg("Default"))}
                            color={theme.secondary}
                            background={theme.subtle}
                          />
                        ) : null}
                        {selected ? (
                          <BadgePill label={m(msg("Active"))} color={theme.primaryText} />
                        ) : null}
                      </View>
                      {profile.description.trim() !== "" ? (
                        <Text fontSize={13} color={theme.secondary} numberOfLines={2}>
                          {profile.description}
                        </Text>
                      ) : null}
                      <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                        {profile.model.trim() !== "" ? (
                          <BadgePill
                            label={profile.model}
                            color={theme.secondary}
                            background={theme.subtle}
                          />
                        ) : null}
                        <BadgePill
                          label={m(msg`${{ count: profile.skillCount }} skills`)}
                          color={theme.muted}
                          background={theme.subtle}
                        />
                      </View>
                    </View>
                    {selected ? (
                      <Icon name="checkmark" size={16} color={theme.primaryText} />
                    ) : null}
                  </Pressable>
                </View>
              );
            })
          )}

          {props.canOperate ? (
            <>
              <Hairline />
              {createOpen ? (
                <View layout={{ padding: 14, gap: 10 }}>
                  <View
                    layout={{ paddingLeft: 12, paddingRight: 12, paddingTop: 6, paddingBottom: 6 }}
                    style={{ background: theme.inputBackground, cornerRadius: 10 }}
                  >
                    <TextInput
                      defaultValue={newName}
                      placeholder={m(msg("Profile name (e.g. researcher)"))}
                      onTextChanged={(c) => setNewName(c.text)}
                      layout={{ height: 34 }}
                    />
                  </View>
                  <View
                    layout={{ paddingLeft: 12, paddingRight: 12, paddingTop: 6, paddingBottom: 6 }}
                    style={{ background: theme.inputBackground, cornerRadius: 10 }}
                  >
                    <TextInput
                      defaultValue={newDescription}
                      placeholder={m(msg("Description (optional)"))}
                      onTextChanged={(c) => setNewDescription(c.text)}
                      layout={{ height: 34 }}
                    />
                  </View>
                  <View
                    layout={{ paddingLeft: 12, paddingRight: 12, paddingTop: 6, paddingBottom: 6 }}
                    style={{ background: theme.inputBackground, cornerRadius: 10 }}
                  >
                    <TextInput
                      defaultValue={newProvider}
                      placeholder={m(msg("Provider (optional)"))}
                      onTextChanged={(c) => setNewProvider(c.text)}
                      layout={{ height: 34 }}
                    />
                  </View>
                  <View
                    layout={{ paddingLeft: 12, paddingRight: 12, paddingTop: 6, paddingBottom: 6 }}
                    style={{ background: theme.inputBackground, cornerRadius: 10 }}
                  >
                    <TextInput
                      defaultValue={newModel}
                      placeholder={m(msg("Model (optional)"))}
                      onTextChanged={(c) => setNewModel(c.text)}
                      layout={{ height: 34 }}
                    />
                  </View>
                  {createError !== null ? (
                    <Text fontSize={13} color={theme.danger} numberOfLines={0}>
                      {createError}
                    </Text>
                  ) : null}
                  <View layout={{ flexDirection: "row", gap: 8 }}>
                    <View layout={{ flex: 1 }}>
                      <Button
                        label={m(msg("Cancel"))}
                        tone="secondary"
                        compact
                        fullWidth
                        disabled={creating}
                        onPress={() => {
                          setCreateOpen(false);
                          setCreateError(null);
                        }}
                      />
                    </View>
                    <View layout={{ flex: 1 }}>
                      <Button
                        label={creating ? m(msg("Creating…")) : m(msg("Create profile"))}
                        tone="primary"
                        compact
                        fullWidth
                        disabled={creating || !newName.trim()}
                        onPress={handleCreateProfile}
                      />
                    </View>
                  </View>
                </View>
              ) : (
                <View layout={{ padding: 14 }}>
                  <Button
                    label={m(msg("New Profile"))}
                    icon="plus"
                    tone="secondary"
                    compact
                    fullWidth
                    onPress={() => setCreateOpen(true)}
                  />
                </View>
              )}
            </>
          ) : null}
        </GroupedSection>
      )}

      {routingResult._tag === "Failure" && routingData === null ? (
        <HubErrorCard
          key="routing-error"
          title={m(msg("Could not load delegation routing"))}
          detail={formatQueryError(routingResult.cause, m)}
          onRetry={() => appAtomRegistry.refresh(routingAtom)}
        />
      ) : (
        <GroupedSection key="routing" title={m(msg("Delegation Routing"))}>
          {routingData === null ? (
            <HubLoadingCard label={m(msg("Loading routing…"))} />
          ) : (
            <View layout={{ padding: 14, gap: 12 }}>
              {routingData.blockedReason !== null && routingData.blockedReason.trim() !== "" ? (
                <View
                  layout={{ padding: 10, borderWidth: 1 }}
                  style={{
                    background: themeColorWithAlpha(theme.warning, 0.12),
                    borderColor: themeColorWithAlpha(theme.warning, 0.35),
                    cornerRadius: 10,
                  }}
                >
                  <Text fontSize={13} color={theme.warning} numberOfLines={0}>
                    {routingData.blockedReason}
                  </Text>
                </View>
              ) : null}

              <View layout={{ gap: 6 }}>
                <Text fontSize={13} fontWeight="semibold" color={theme.foreground}>
                  {m(msg("Active backend"))}
                </Text>
                <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  {backendOptions.map((option) => {
                    const selected = backend === option;
                    return (
                      <Pressable
                        key={option}
                        disabled={!props.canOperate || savingRouting}
                        onPress={() => setBackend(option)}
                        layout={{
                          height: 30,
                          flexDirection: "row",
                          alignItems: "center",
                          paddingLeft: 12,
                          paddingRight: 12,
                        }}
                        style={{
                          background: selected ? theme.primary : theme.subtle,
                          cornerRadius: 15,
                        }}
                      >
                        <Text
                          fontSize={12}
                          fontWeight={selected ? "semibold" : "medium"}
                          color={selected ? theme.primaryForeground : theme.foreground}
                        >
                          {option}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>

              <View layout={{ gap: 6 }}>
                <Text fontSize={13} fontWeight="semibold" color={theme.foreground}>
                  {m(msg("Default model_map option"))}
                </Text>
                <View
                  layout={{ paddingLeft: 12, paddingRight: 12, paddingTop: 6, paddingBottom: 6 }}
                  style={{ background: theme.inputBackground, cornerRadius: 10 }}
                >
                  <TextInput
                    key={`model-map-default-${routingRevision}`}
                    defaultValue={modelMapDefault}
                    placeholder="fast"
                    onTextChanged={(c) => setModelMapDefault(c.text)}
                    onBeforeTextChange={(e) => (props.canOperate ? e.proposedText : e.text)}
                    layout={{ height: 34 }}
                  />
                </View>
              </View>

              <View layout={{ gap: 6 }}>
                <Text fontSize={13} fontWeight="semibold" color={theme.foreground}>
                  {m(msg("model_map.options (JSON array)"))}
                </Text>
                <View
                  layout={{ paddingLeft: 12, paddingRight: 12, paddingTop: 8, paddingBottom: 8 }}
                  style={{ background: theme.inputBackground, cornerRadius: 10 }}
                >
                  <TextInput
                    key={`model-map-options-${routingRevision}`}
                    defaultValue={modelMapOptionsText}
                    multiline
                    onTextChanged={(c) => setModelMapOptionsText(c.text)}
                    onBeforeTextChange={(e) => (props.canOperate ? e.proposedText : e.text)}
                    layout={{ minHeight: 80, maxHeight: 200 }}
                  />
                </View>
              </View>

              <View layout={{ gap: 6 }}>
                <Text fontSize={13} fontWeight="semibold" color={theme.foreground}>
                  {m(msg("Default profile route"))}
                </Text>
                <View
                  layout={{ paddingLeft: 12, paddingRight: 12, paddingTop: 6, paddingBottom: 6 }}
                  style={{ background: theme.inputBackground, cornerRadius: 10 }}
                >
                  <TextInput
                    key={`route-default-${routingRevision}`}
                    defaultValue={routeDefault}
                    placeholder={m(msg("e.g. researcher"))}
                    onTextChanged={(c) => setRouteDefault(c.text)}
                    onBeforeTextChange={(e) => (props.canOperate ? e.proposedText : e.text)}
                    layout={{ height: 34 }}
                  />
                </View>
              </View>

              <View layout={{ gap: 8 }}>
                <Text fontSize={13} fontWeight="semibold" color={theme.foreground}>
                  {`${m(msg("Profile Routes"))} (${routeRows.length})`}
                </Text>
                {routeRows.map((row) => (
                  <View
                    key={row.key}
                    layout={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 8,
                      paddingLeft: 12,
                      paddingRight: 10,
                      paddingTop: 8,
                      paddingBottom: 8,
                    }}
                    style={{ background: theme.subtle, cornerRadius: 10 }}
                  >
                    <View layout={{ flex: 1, gap: 2 }}>
                      <Text fontSize={13} fontWeight="semibold" color={theme.foreground}>
                        @{row.name}
                      </Text>
                      {row.description !== "" ? (
                        <Text fontSize={12} color={theme.secondary} numberOfLines={2}>
                          {row.description}
                        </Text>
                      ) : null}
                    </View>
                    {props.canOperate ? (
                      <Pressable
                        onPress={() =>
                          setRouteRows((current) => current.filter((e) => e.key !== row.key))
                        }
                        layout={{
                          paddingLeft: 6,
                          paddingRight: 6,
                          paddingTop: 4,
                          paddingBottom: 4,
                        }}
                      >
                        <Icon name="trash" size={14} color={theme.danger} />
                      </Pressable>
                    ) : null}
                  </View>
                ))}

                {props.canOperate ? (
                  <View layout={{ gap: 8 }}>
                    <View
                      layout={{
                        paddingLeft: 12,
                        paddingRight: 12,
                        paddingTop: 6,
                        paddingBottom: 6,
                      }}
                      style={{ background: theme.inputBackground, cornerRadius: 10 }}
                    >
                      <TextInput
                        key={`new-route-name-${newRouteRevision}`}
                        defaultValue={newRouteName}
                        placeholder={m(msg("Route profile name"))}
                        onTextChanged={(c) => setNewRouteName(c.text)}
                        layout={{ height: 34 }}
                      />
                    </View>
                    <View
                      layout={{
                        paddingLeft: 12,
                        paddingRight: 12,
                        paddingTop: 6,
                        paddingBottom: 6,
                      }}
                      style={{ background: theme.inputBackground, cornerRadius: 10 }}
                    >
                      <TextInput
                        key={`new-route-desc-${newRouteRevision}`}
                        defaultValue={newRouteDesc}
                        placeholder={m(msg("When to route tasks here"))}
                        onTextChanged={(c) => setNewRouteDesc(c.text)}
                        layout={{ height: 34 }}
                      />
                    </View>
                    <Button
                      label={m(msg("Add route"))}
                      icon="plus"
                      tone="secondary"
                      compact
                      fullWidth
                      disabled={!newRouteName.trim()}
                      onPress={handleAddRoute}
                    />
                  </View>
                ) : null}
              </View>

              {routingError !== null ? <Note tone="danger">{routingError}</Note> : null}

              {props.canOperate ? (
                <Button
                  label={savingRouting ? m(msg("Saving…")) : m(msg("Save Routing"))}
                  tone="primary"
                  fullWidth
                  disabled={savingRouting}
                  onPress={handleSaveRouting}
                />
              ) : null}
            </View>
          )}
        </GroupedSection>
      )}
    </SettingsPage>
  );
}
