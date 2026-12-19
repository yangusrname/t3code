import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type HermesProfileRouteEntry,
  type HermesProfileSummary,
} from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import {
  PlusIcon,
  RefreshCwIcon,
  RouteIcon,
  SaveIcon,
  Trash2Icon,
  UserPlusIcon,
  UsersIcon,
} from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";

interface ProfileDraft {
  readonly name: string;
  readonly description: string;
  readonly provider: string;
  readonly model: string;
  readonly soul: string;
  readonly cloneFrom: string;
  readonly cloneAll: boolean;
  readonly noSkills: boolean;
  readonly mirrorCredentials: boolean;
  readonly shareAuth: boolean;
}

const EMPTY_PROFILE_DRAFT: ProfileDraft = {
  name: "",
  description: "",
  provider: "",
  model: "",
  soul: "",
  cloneFrom: "",
  cloneAll: false,
  noSkills: false,
  mirrorCredentials: true,
  shareAuth: true,
};

interface EditableRouteRow {
  readonly key: string;
  readonly name: string;
  readonly description: string;
}

function safeStringifyOptions(options: ReadonlyArray<unknown>): string {
  return JSON.stringify(options, null, 2);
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

export function PersonalProfilesRoutingTab({
  environmentId,
  profileId,
  onSelectProfile,
}: {
  readonly environmentId: EnvironmentId;
  readonly profileId?: string | undefined;
  readonly onSelectProfile: (nextProfileId: string | undefined) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);

  const profilesQuery = useEnvironmentQuery(
    serverEnvironment.hermesProfiles({ environmentId, input: {} }),
  );
  const routingQuery = useEnvironmentQuery(
    serverEnvironment.hermesDelegationRouting({
      environmentId,
      input: profileId ? { profileId } : {},
    }),
  );

  const createProfile = useAtomCommand(serverEnvironment.createHermesProfile, {
    reportFailure: false,
  });
  const updateRouting = useAtomCommand(serverEnvironment.updateHermesDelegationRouting, {
    reportFailure: false,
  });

  const [createOpen, setCreateOpen] = useState(false);
  const [profileDraft, setProfileDraft] = useState<ProfileDraft>(EMPTY_PROFILE_DRAFT);
  const [creating, setCreating] = useState(false);

  const routing = routingQuery.data;
  const routingSignature = routing ? JSON.stringify(routing) : "";
  const [loadedSignature, setLoadedSignature] = useState<string>("");
  const [loadedFormState, setLoadedFormState] = useState<{
    readonly backend: string;
    readonly modelMapDefault: string;
    readonly modelMapOptionsText: string;
    readonly routeDefault: string;
    readonly routesJson: string;
  } | null>(null);
  const [backend, setBackend] = useState<string>("default");
  const [modelMapDefault, setModelMapDefault] = useState<string>("");
  const [modelMapOptionsText, setModelMapOptionsText] = useState<string>("[]");
  const [routeDefault, setRouteDefault] = useState<string>("");
  const [routeRows, setRouteRows] = useState<ReadonlyArray<EditableRouteRow>>([]);
  const [savingRouting, setSavingRouting] = useState(false);
  const [newRouteName, setNewRouteName] = useState("");
  const [newRouteDescription, setNewRouteDescription] = useState("");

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
    routing !== null &&
    routingSignature !== loadedSignature &&
    (loadedFormState === null || !isRoutingDirty)
  ) {
    const nextBackend = routing.configured.trim() || "default";
    const nextModelMapDefault = routing.modelMap.default ?? "";
    const nextModelMapOptionsText = safeStringifyOptions(routing.modelMap.options);
    const nextRouteDefault = routing.profileRoutes.default ?? "";
    const nextRows = routing.profileRoutes.profiles.map((entry, idx) => ({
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
  }

  const backendOptions = routing
    ? getDelegationBackendOptions(routing.configured, routing.backends)
    : [];

  const routeSelectOptions: Array<string> = [];
  const seenRouteOption = new Set<string>();
  for (const row of routeRows) {
    const trimmedName = row.name.trim();
    if (!trimmedName || seenRouteOption.has(trimmedName)) continue;
    seenRouteOption.add(trimmedName);
    routeSelectOptions.push(trimmedName);
  }

  const profiles: ReadonlyArray<HermesProfileSummary> = profilesQuery.data?.profiles ?? [];
  const activeProfileName = profileId ?? profiles.find((p) => p.isDefault)?.name ?? null;

  const handleCreateProfile = async () => {
    if (!canOperate || creating) return;
    const name = profileDraft.name.trim();
    if (!name) {
      toastManager.add({
        type: "warning",
        title: gt`Profile name is required`,
      });
      return;
    }

    setCreating(true);
    const result = await createProfile({
      environmentId,
      input: {
        name,
        ...(profileDraft.description.trim()
          ? { description: profileDraft.description.trim() }
          : {}),
        ...(profileDraft.provider.trim() ? { provider: profileDraft.provider.trim() } : {}),
        ...(profileDraft.model.trim() ? { model: profileDraft.model.trim() } : {}),
        ...(profileDraft.soul.trim() ? { soul: profileDraft.soul.trim() } : {}),
        ...(profileDraft.cloneFrom.trim() ? { cloneFrom: profileDraft.cloneFrom.trim() } : {}),
        cloneAll: profileDraft.cloneAll,
        noSkills: profileDraft.noSkills,
        mirrorCredentials: profileDraft.mirrorCredentials,
        shareAuth: profileDraft.shareAuth,
      },
    });
    setCreating(false);

    if (result._tag !== "Success") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Failed to create profile`,
          description: thrownErrorMessage(error, m) ?? gt`Please try again.`,
        });
      }
      return;
    }

    setCreateOpen(false);
    setProfileDraft(EMPTY_PROFILE_DRAFT);
    profilesQuery.refresh();
    routingQuery.refresh();
    toastManager.add({
      type: "success",
      title: gt`Created profile ${{ name: result.value.name }}`,
    });
    onSelectProfile(result.value.name);
  };

  const handleAddRouteRow = () => {
    const name = newRouteName.trim();
    if (!name) return;
    if (routeRows.some((row) => row.name === name)) {
      toastManager.add({
        type: "warning",
        title: gt`Profile route already exists`,
      });
      return;
    }
    setRouteRows((current) => [
      ...current,
      {
        key: `${name}-${Date.now()}`,
        name,
        description: newRouteDescription.trim(),
      },
    ]);
    setNewRouteName("");
    setNewRouteDescription("");
  };

  const handleSaveRouting = async () => {
    if (!canOperate || savingRouting) return;
    const parsedOptions = parseJsonArray(modelMapOptionsText);
    if (parsedOptions === null) {
      toastManager.add({
        type: "warning",
        title: gt`Invalid model_map JSON`,
        description: gt`Provide a valid JSON array for model map options.`,
      });
      return;
    }

    const sanitizedRoutes: Array<HermesProfileRouteEntry> = [];
    for (const row of routeRows) {
      const name = row.name.trim();
      if (!name) continue;
      const description = row.description.trim();
      sanitizedRoutes.push(description ? { name, description } : { name });
    }

    setSavingRouting(true);
    const result = await updateRouting({
      environmentId,
      input: {
        ...(profileId ? { profileId } : {}),
        ...(backend.trim() && backend !== loadedFormState?.backend
          ? { backend: backend.trim() }
          : {}),
        modelMap: {
          options: [...parsedOptions],
          default: modelMapDefault.trim() || null,
        },
        profileRoutes: {
          profiles: sanitizedRoutes,
          default: routeDefault.trim() || null,
        },
      },
    });
    setSavingRouting(false);

    if (result._tag !== "Success") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Failed to update routing`,
          description: thrownErrorMessage(error, m) ?? gt`Please try again.`,
        });
      }
      return;
    }

    setLoadedFormState({
      backend,
      modelMapDefault,
      modelMapOptionsText,
      routeDefault,
      routesJson: currentRoutesJson,
    });
    routingQuery.refresh();
    toastManager.add({
      type: "success",
      title: gt`Delegation routing saved`,
    });
  };

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 p-6">
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <div className="flex items-center gap-2">
              <h2 className="text-lg font-semibold text-foreground">{gt`Profiles`}</h2>
              {profilesQuery.data !== null ? (
                <Badge variant="outline">{profiles.length}</Badge>
              ) : null}
              {profilesQuery.data?.source ? (
                <Badge variant="secondary" size="sm">
                  {profilesQuery.data.source === "gateway" ? gt`Gateway` : gt`Filesystem`}
                </Badge>
              ) : null}
              {!canOperate ? <Badge variant="outline">{gt`Read-only`}</Badge> : null}
            </div>
            <p className="text-xs text-muted-foreground">
              {gt`Switch between isolated Hermes personas or create a new profile with its own soul, memory, and skills.`}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={profilesQuery.isPending}
              onClick={() => profilesQuery.refresh()}
            >
              <RefreshCwIcon />
              <span>{gt`Refresh`}</span>
            </Button>
            <Button
              size="sm"
              disabled={!canOperate}
              onClick={() => {
                setProfileDraft(EMPTY_PROFILE_DRAFT);
                setCreateOpen(true);
              }}
            >
              <UserPlusIcon />
              <span>{gt`New Profile`}</span>
            </Button>
          </div>
        </div>

        {profilesQuery.error !== null && profilesQuery.data === null ? (
          <Alert variant="error">
            <AlertTitle>{gt`Could not load profiles`}</AlertTitle>
            <AlertDescription>
              <span>{profilesQuery.error}</span>
              <div>
                <Button size="xs" variant="outline" onClick={() => profilesQuery.refresh()}>
                  <RefreshCwIcon />
                  {gt`Retry`}
                </Button>
              </div>
            </AlertDescription>
          </Alert>
        ) : profilesQuery.data === null ? (
          <div
            className="flex items-center gap-2 rounded-xl border bg-card p-6 text-sm text-muted-foreground"
            role="status"
          >
            <Spinner className="size-4" />
            <span>{gt`Loading profiles…`}</span>
          </div>
        ) : profiles.length === 0 ? (
          <div className="rounded-xl border bg-card p-6">
            <Empty size="compact">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <UsersIcon />
                </EmptyMedia>
                <EmptyTitle>{gt`No Hermes profiles found`}</EmptyTitle>
                <EmptyDescription>
                  {gt`Create a profile to run specialized personas in Agent Rooms and delegation routes.`}
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          </div>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {profiles.map((profile) => {
              const isSelected = activeProfileName === profile.name;
              return (
                <button
                  key={profile.name}
                  type="button"
                  onClick={() => onSelectProfile(profile.isDefault ? undefined : profile.name)}
                  className={cn(
                    "flex cursor-pointer flex-col gap-2 rounded-xl border bg-card p-4 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    isSelected
                      ? "border-primary bg-accent/40"
                      : "border-border hover:border-foreground/25 hover:bg-accent/25",
                  )}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold text-foreground">
                        {profile.displayName.trim() || profile.name}
                      </p>
                      <p className="truncate font-mono text-xs text-muted-foreground">
                        @{profile.name}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      {profile.isDefault ? (
                        <Badge size="sm" variant="secondary">
                          {gt`Default`}
                        </Badge>
                      ) : null}
                      {isSelected ? (
                        <Badge size="sm" variant="info">
                          {gt`Active`}
                        </Badge>
                      ) : null}
                    </div>
                  </div>
                  {profile.description ? (
                    <p className="line-clamp-2 text-xs text-muted-foreground">
                      {profile.description}
                    </p>
                  ) : null}
                  <div className="mt-auto flex flex-wrap items-center gap-1.5 pt-1">
                    {profile.provider ? (
                      <Badge size="sm" variant="outline">
                        {profile.provider}
                      </Badge>
                    ) : null}
                    {profile.model ? (
                      <Badge size="sm" variant="outline">
                        <span className="max-w-36 truncate font-mono">{profile.model}</span>
                      </Badge>
                    ) : null}
                    <Badge size="sm" variant="outline">
                      {gt`${{ count: profile.skillCount }} skills`}
                    </Badge>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </section>

      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <div className="flex items-center gap-2">
              <RouteIcon aria-hidden className="size-4 text-muted-foreground" />
              <h2 className="text-lg font-semibold text-foreground">{gt`Delegation Routing`}</h2>
              {profileId ? (
                <Badge size="sm" variant="outline">
                  @{profileId}
                </Badge>
              ) : null}
            </div>
            <p className="text-xs text-muted-foreground">
              {gt`Configure advanced-delegation model_map and profile_routes for automatic sub-agent dispatch.`}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={routingQuery.isPending}
              onClick={() => routingQuery.refresh()}
            >
              <RefreshCwIcon />
              <span>{gt`Refresh`}</span>
            </Button>
            <Button
              size="sm"
              disabled={!canOperate || savingRouting || routing === null}
              onClick={() => void handleSaveRouting()}
            >
              {savingRouting ? <Spinner className="size-3.5" /> : <SaveIcon />}
              <span>{savingRouting ? gt`Saving…` : gt`Save Routing`}</span>
            </Button>
          </div>
        </div>

        {routingQuery.error !== null && routing === null ? (
          <Alert variant="error">
            <AlertTitle>{gt`Could not load delegation routing`}</AlertTitle>
            <AlertDescription>
              <span>{routingQuery.error}</span>
              <div>
                <Button size="xs" variant="outline" onClick={() => routingQuery.refresh()}>
                  <RefreshCwIcon />
                  {gt`Retry`}
                </Button>
              </div>
            </AlertDescription>
          </Alert>
        ) : routing === null ? (
          <div
            className="flex items-center gap-2 rounded-xl border bg-card p-6 text-sm text-muted-foreground"
            role="status"
          >
            <Spinner className="size-4" />
            <span>{gt`Loading routing configuration…`}</span>
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            {routing.blockedReason ? (
              <Alert variant="warning">
                <AlertTitle>{gt`Delegation routing notice`}</AlertTitle>
                <AlertDescription>{routing.blockedReason}</AlertDescription>
              </Alert>
            ) : null}

            <div className="space-y-4 rounded-xl border bg-card p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-foreground">{gt`Model Map`}</h3>
                  <p className="text-xs text-muted-foreground">
                    {gt`Default backend: ${{ backend: routing.configured || "default" }}`}
                  </p>
                </div>
                <label className="flex items-center gap-2 text-xs text-muted-foreground">
                  <span>{gt`Active backend`}</span>
                  <Select
                    value={backend}
                    disabled={!canOperate || savingRouting}
                    onValueChange={(value) => {
                      if (value !== null) setBackend(value);
                    }}
                  >
                    <SelectTrigger size="sm" className="w-40">
                      <SelectValue>{backend}</SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      {backendOptions.map((option) => (
                        <SelectItem key={option} value={option}>
                          {option}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </label>
              </div>

              <label className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-foreground">
                  {gt`Default model_map option`}
                </span>
                <Input
                  font="mono"
                  value={modelMapDefault}
                  disabled={!canOperate || savingRouting}
                  placeholder={gt`e.g. fast`}
                  onChange={(event) => setModelMapDefault(event.target.value)}
                />
              </label>

              <label className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-foreground">
                  {gt`model_map.options (JSON array)`}
                </span>
                <div className="font-mono text-xs">
                  <Textarea
                    rows={6}
                    value={modelMapOptionsText}
                    disabled={!canOperate || savingRouting}
                    onChange={(event) => setModelMapOptionsText(event.target.value)}
                  />
                </div>
              </label>
            </div>

            <div className="space-y-4 rounded-xl border bg-card p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold text-foreground">{gt`Profile Routes`}</h3>
                  <p className="text-xs text-muted-foreground">
                    {gt`Assign specialist profiles that the lead agent can delegate subtasks to.`}
                  </p>
                </div>
                <label className="flex items-center gap-2 text-xs text-muted-foreground">
                  <span>{gt`Default route`}</span>
                  <Select
                    value={routeDefault || "__none__"}
                    disabled={!canOperate || savingRouting}
                    onValueChange={(value) =>
                      setRouteDefault(value === null || value === "__none__" ? "" : value)
                    }
                  >
                    <SelectTrigger size="sm" className="w-40">
                      <SelectValue>{routeDefault || gt`None`}</SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      <SelectItem value="__none__">{gt`None`}</SelectItem>
                      {routeSelectOptions.map((name) => (
                        <SelectItem key={name} value={name}>
                          {name}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </label>
              </div>

              {routeRows.length === 0 ? (
                <p className="rounded-lg border border-dashed p-4 text-xs text-muted-foreground">
                  {gt`No profile routes configured yet. Add a profile below.`}
                </p>
              ) : (
                <ul className="divide-y divide-border/70 rounded-lg border">
                  {routeRows.map((row) => (
                    <li
                      key={row.key}
                      className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center"
                    >
                      <Input
                        font="mono"
                        value={row.name}
                        disabled={!canOperate || savingRouting}
                        onChange={(event) =>
                          setRouteRows((current) =>
                            current.map((entry) =>
                              entry.key === row.key
                                ? { ...entry, name: event.target.value }
                                : entry,
                            ),
                          )
                        }
                        className="sm:w-44"
                      />
                      <Input
                        value={row.description}
                        disabled={!canOperate || savingRouting}
                        placeholder={gt`When to route tasks to this profile`}
                        onChange={(event) =>
                          setRouteRows((current) =>
                            current.map((entry) =>
                              entry.key === row.key
                                ? { ...entry, description: event.target.value }
                                : entry,
                            ),
                          )
                        }
                        className="flex-1"
                      />
                      <Button
                        size="icon-xs"
                        variant="ghost-destructive"
                        disabled={!canOperate || savingRouting}
                        aria-label={gt`Remove route ${{ name: row.name }}`}
                        onClick={() =>
                          setRouteRows((current) =>
                            current.filter((entry) => entry.key !== row.key),
                          )
                        }
                      >
                        <Trash2Icon />
                      </Button>
                    </li>
                  ))}
                </ul>
              )}

              {canOperate ? (
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                  <Input
                    font="mono"
                    value={newRouteName}
                    placeholder={gt`Profile name (e.g. researcher)`}
                    onChange={(event) => setNewRouteName(event.target.value)}
                    className="sm:w-48"
                  />
                  <Input
                    value={newRouteDescription}
                    placeholder={gt`Routing description`}
                    onChange={(event) => setNewRouteDescription(event.target.value)}
                    className="flex-1"
                  />
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!newRouteName.trim()}
                    onClick={handleAddRouteRow}
                  >
                    <PlusIcon />
                    <span>{gt`Add route`}</span>
                  </Button>
                </div>
              ) : null}
            </div>
          </div>
        )}
      </section>

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>{gt`New Hermes Profile`}</DialogTitle>
            <DialogDescription>
              {gt`Create a dedicated persona with isolated soul, memory, skills, and routing.`}
            </DialogDescription>
          </DialogHeader>

          <DialogPanel>
            <label className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-foreground">{gt`Name`}</span>
              <Input
                font="mono"
                value={profileDraft.name}
                disabled={creating}
                placeholder="researcher"
                onChange={(event) =>
                  setProfileDraft((current) => ({ ...current, name: event.target.value }))
                }
              />
            </label>

            <label className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-foreground">{gt`Description`}</span>
              <Input
                value={profileDraft.description}
                disabled={creating}
                placeholder={gt`Deep research and citation synthesis`}
                onChange={(event) =>
                  setProfileDraft((current) => ({ ...current, description: event.target.value }))
                }
              />
            </label>

            <div className="grid gap-3 sm:grid-cols-2">
              <label className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-foreground">{gt`Provider (optional)`}</span>
                <Input
                  font="mono"
                  value={profileDraft.provider}
                  disabled={creating}
                  placeholder="anthropic"
                  onChange={(event) =>
                    setProfileDraft((current) => ({ ...current, provider: event.target.value }))
                  }
                />
              </label>

              <label className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-foreground">{gt`Model (optional)`}</span>
                <Input
                  font="mono"
                  value={profileDraft.model}
                  disabled={creating}
                  placeholder="claude-sonnet-4"
                  onChange={(event) =>
                    setProfileDraft((current) => ({ ...current, model: event.target.value }))
                  }
                />
              </label>
            </div>

            {profiles.length > 0 ? (
              <label className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-foreground">
                  {gt`Clone from (optional)`}
                </span>
                <Select
                  value={profileDraft.cloneFrom || "__none__"}
                  disabled={creating}
                  onValueChange={(value) =>
                    setProfileDraft((current) => ({
                      ...current,
                      cloneFrom: value === null || value === "__none__" ? "" : value,
                    }))
                  }
                >
                  <SelectTrigger>
                    <SelectValue>{profileDraft.cloneFrom || gt`None`}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value="__none__">{gt`None`}</SelectItem>
                    {profiles.map((profile) => (
                      <SelectItem key={profile.name} value={profile.name}>
                        {profile.name}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </label>
            ) : null}

            <label className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-foreground">
                {gt`Initial SOUL.md (optional)`}
              </span>
              <Textarea
                rows={4}
                value={profileDraft.soul}
                disabled={creating}
                placeholder={gt`You are a focused research assistant…`}
                onChange={(event) =>
                  setProfileDraft((current) => ({ ...current, soul: event.target.value }))
                }
              />
            </label>

            <div className="grid gap-2 sm:grid-cols-2">
              <label className="flex items-center gap-2 text-xs text-foreground">
                <Checkbox
                  checked={profileDraft.shareAuth}
                  disabled={creating}
                  onCheckedChange={(checked) =>
                    setProfileDraft((current) => ({ ...current, shareAuth: checked === true }))
                  }
                />
                <span>{gt`Share auth`}</span>
              </label>
              <label className="flex items-center gap-2 text-xs text-foreground">
                <Checkbox
                  checked={profileDraft.mirrorCredentials}
                  disabled={creating}
                  onCheckedChange={(checked) =>
                    setProfileDraft((current) => ({
                      ...current,
                      mirrorCredentials: checked === true,
                    }))
                  }
                />
                <span>{gt`Mirror credentials`}</span>
              </label>
              <label className="flex items-center gap-2 text-xs text-foreground">
                <Checkbox
                  checked={profileDraft.cloneAll}
                  disabled={creating}
                  onCheckedChange={(checked) =>
                    setProfileDraft((current) => ({ ...current, cloneAll: checked === true }))
                  }
                />
                <span>{gt`Clone all files`}</span>
              </label>
              <label className="flex items-center gap-2 text-xs text-foreground">
                <Checkbox
                  checked={profileDraft.noSkills}
                  disabled={creating}
                  onCheckedChange={(checked) =>
                    setProfileDraft((current) => ({ ...current, noSkills: checked === true }))
                  }
                />
                <span>{gt`Start without skills`}</span>
              </label>
            </div>
          </DialogPanel>

          <DialogFooter>
            <Button
              size="sm"
              variant="outline"
              disabled={creating}
              onClick={() => setCreateOpen(false)}
            >
              {gt`Cancel`}
            </Button>
            <Button
              size="sm"
              disabled={creating || !profileDraft.name.trim()}
              onClick={() => void handleCreateProfile()}
            >
              {creating ? gt`Creating…` : gt`Create Profile`}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </div>
  );
}
