import { EnvironmentId, hasEnabledHermesProvider } from "@t3tools/contracts";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import {
  BotIcon,
  BrainIcon,
  CalendarClockIcon,
  FolderOpenIcon,
  MessageSquareIcon,
  SlidersHorizontalIcon,
  SmartphoneIcon,
  UsersIcon,
  WrenchIcon,
} from "lucide-react";

import { isElectron } from "~/env";
import { cn } from "~/lib/utils";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { useServerConfigs } from "~/state/entities";
import {
  useConnectedEnvironmentIds,
  useEnvironments,
  usePrimaryEnvironmentId,
} from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import hermesLogo from "../mcp/logos/hermes.png";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SidebarInset } from "../ui/sidebar";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
  WorkspaceBreadcrumbText,
} from "../WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { PersonalAutomationsTab } from "./PersonalAutomationsTab";
import { PersonalDevicesTab } from "./PersonalDevicesTab";
import { PersonalFilesTab } from "./PersonalFilesTab";
import { PersonalMemoryTab } from "./PersonalMemoryTab";
import { PersonalOverviewTab } from "./PersonalOverviewTab";
import { PersonalProfilesRoutingTab } from "./PersonalProfilesRoutingTab";
import { PersonalSkillsTab } from "./PersonalSkillsTab";
import { PersonalSoulTab } from "./PersonalSoulTab";
import type { PersonalAgentHubSearch, PersonalAgentHubTab } from "./personalAgentHub.logic";

export function PersonalAgentHubPage() {
  const search = useSearch({ from: "/_chat/personal-agent" });
  const navigate = useNavigate();
  const gt = useGT();

  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const connectedIds = useConnectedEnvironmentIds();
  const { environments } = useEnvironments();
  const serverConfigs = useServerConfigs();

  const connected = environments.filter((environment) =>
    connectedIds.includes(environment.environmentId),
  );
  const asked = search.env === undefined ? null : EnvironmentId.make(search.env);

  const preferredConnectedId = (() => {
    for (const environment of connected) {
      const config = serverConfigs.get(environment.environmentId);
      if (config?.settings.personalAgent.enabled) return environment.environmentId;
    }
    for (const environment of connected) {
      const config = serverConfigs.get(environment.environmentId);
      if (config && hasEnabledHermesProvider(config.settings.providerInstances)) {
        return environment.environmentId;
      }
    }
    if (
      primaryEnvironmentId !== null &&
      connected.some((environment) => environment.environmentId === primaryEnvironmentId)
    ) {
      return primaryEnvironmentId;
    }
    return connected[0]?.environmentId ?? null;
  })();

  const environmentId =
    asked !== null
      ? (connected.find((environment) => environment.environmentId === asked)?.environmentId ??
        null)
      : preferredConnectedId;

  const away =
    asked !== null && environmentId === null
      ? (environments.find((environment) => environment.environmentId === asked)?.label ?? asked)
      : null;

  const activeTab: PersonalAgentHubTab = search.tab ?? "overview";
  const activeProfileId = search.profile;

  const updateSearch = (next: PersonalAgentHubSearch, replace = false) => {
    void navigate({
      to: "/personal-agent",
      search: next,
      replace,
    });
  };

  const setTab = (tab: PersonalAgentHubTab) => {
    updateSearch({
      ...(environmentId !== null
        ? { env: environmentId }
        : search.env !== undefined
          ? { env: search.env }
          : {}),
      ...(tab === "overview" ? {} : { tab }),
      ...(activeProfileId !== undefined ? { profile: activeProfileId } : {}),
    });
  };

  const setProfile = (profile: string | undefined) => {
    updateSearch(
      {
        ...(environmentId !== null
          ? { env: environmentId }
          : search.env !== undefined
            ? { env: search.env }
            : {}),
        ...(activeTab === "overview" ? {} : { tab: activeTab }),
        ...(profile !== undefined ? { profile } : {}),
      },
      true,
    );
  };

  const overviewQuery = useEnvironmentQuery(
    environmentId !== null
      ? serverEnvironment.personalAgentHubOverview({ environmentId, input: {} })
      : null,
  );
  const profilesQuery = useEnvironmentQuery(
    environmentId !== null ? serverEnvironment.hermesProfiles({ environmentId, input: {} }) : null,
  );
  const profiles = profilesQuery.data?.profiles ?? [];
  const defaultProfileName = profiles.find((entry) => entry.isDefault)?.name ?? null;
  const selectedProfileValue = activeProfileId ?? defaultProfileName ?? "__default__";
  const profileTabKey = `${environmentId ?? "none"}:${activeProfileId ?? "default"}`;

  const navItems: ReadonlyArray<{
    readonly id: PersonalAgentHubTab;
    readonly label: string;
    readonly icon: typeof SlidersHorizontalIcon;
  }> = [
    { id: "overview", label: gt`Overview & Settings`, icon: SlidersHorizontalIcon },
    { id: "profiles", label: gt`Profiles & Routing`, icon: UsersIcon },
    { id: "soul", label: gt`Soul (SOUL.md)`, icon: BotIcon },
    { id: "memory", label: gt`Memory & Profile`, icon: BrainIcon },
    { id: "files", label: gt`Files & Deliverables`, icon: FolderOpenIcon },
    { id: "skills", label: gt`Skills`, icon: WrenchIcon },
    { id: "automations", label: gt`Automations`, icon: CalendarClockIcon },
    { id: "devices", label: gt`Devices & Push`, icon: SmartphoneIcon },
  ];

  const activeNavItem = navItems.find((item) => item.id === activeTab) ?? navItems[0]!;
  const activeThreadId = overviewQuery.data?.activeThreadId ?? null;

  return (
    <SidebarInset
      {...workspaceAreaProps("personal-agent", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} className="border-b">
          <WorkspaceBreadcrumb ariaLabel={gt`Personal Agent Hub breadcrumb`} className="flex-1">
            <WorkspaceBreadcrumbItem>
              <button
                type="button"
                onClick={() => setTab("overview")}
                className="inline-flex min-w-0 max-w-full cursor-pointer items-center gap-2 rounded-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <img
                  src={hermesLogo}
                  alt=""
                  aria-hidden
                  draggable={false}
                  className="size-4 shrink-0 rounded-sm object-cover"
                />
                <WorkspaceBreadcrumbText>
                  <T>Personal Agent Hub</T>
                </WorkspaceBreadcrumbText>
              </button>
            </WorkspaceBreadcrumbItem>
            <WorkspaceBreadcrumbSeparator>
              <WorkspaceBreadcrumbText>/</WorkspaceBreadcrumbText>
            </WorkspaceBreadcrumbSeparator>
            <WorkspaceBreadcrumbItem current>
              <h1 className="truncate">
                <WorkspaceBreadcrumbText>{activeNavItem.label}</WorkspaceBreadcrumbText>
              </h1>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>

          {(connected.length > 1 && environmentId !== null) ||
          (away !== null && connected.length > 0) ? (
            <Select
              value={environmentId ?? asked}
              onValueChange={(value) => {
                if (value !== null) {
                  updateSearch(
                    {
                      env: value,
                      ...(activeTab === "overview" ? {} : { tab: activeTab }),
                    },
                    true,
                  );
                }
              }}
            >
              <SelectTrigger
                size="sm"
                className="w-auto max-w-72"
                aria-label={gt({ context: "a T3 Code server to pick" })`Environment`}
              >
                <SelectValue>
                  {away ??
                    connected.find((environment) => environment.environmentId === environmentId)
                      ?.label ??
                    environmentId}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {connected.map((environment) => (
                  <SelectItem key={environment.environmentId} value={environment.environmentId}>
                    {environment.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : null}

          {environmentId !== null && profiles.length > 0 ? (
            <Select
              value={selectedProfileValue}
              onValueChange={(value) => {
                if (value === null) return;
                const matched = profiles.find((entry) => entry.name === value);
                setProfile(matched?.isDefault || value === "__default__" ? undefined : value);
              }}
            >
              <SelectTrigger
                size="sm"
                className="w-auto max-w-52"
                aria-label={gt({ context: "a Hermes persona profile to pick" })`Profile`}
              >
                <SelectValue>
                  {activeProfileId
                    ? `@${activeProfileId}`
                    : defaultProfileName
                      ? `@${defaultProfileName}`
                      : gt`Default`}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {profiles.map((profile) => (
                  <SelectItem key={profile.name} value={profile.name}>
                    {profile.displayName.trim() || profile.name}
                    {profile.isDefault ? ` (${gt`default`})` : ""}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : null}

          {environmentId !== null && activeThreadId !== null ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                void navigate({
                  to: "/threads/$environmentId/$threadId",
                  params: { environmentId, threadId: activeThreadId },
                })
              }
            >
              <MessageSquareIcon />
              <span className="hidden sm:inline">{gt`Open chat`}</span>
            </Button>
          ) : null}
        </WorkspacePageHeader>

        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
          <nav
            aria-label={gt`Personal Agent sections`}
            className="w-full shrink-0 border-b bg-muted/20 p-2 md:w-60 md:border-r md:border-b-0 md:p-3"
          >
            <ul className="flex gap-1 overflow-x-auto md:flex-col">
              {navItems.map((item) => {
                const Icon = item.icon;
                const isActive = item.id === activeTab;
                return (
                  <li key={item.id} className="shrink-0">
                    <button
                      type="button"
                      aria-current={isActive ? "page" : undefined}
                      onClick={() => setTab(item.id)}
                      className={cn(
                        "flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-sm transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                        isActive
                          ? "bg-accent font-medium text-accent-foreground"
                          : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
                      )}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <Icon aria-hidden className="size-4 shrink-0" />
                        <span className="truncate">{item.label}</span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </nav>

          <main className="min-h-0 min-w-0 flex-1 overflow-y-auto">
            {away !== null ? (
              <Empty size="compact">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <SlidersHorizontalIcon />
                  </EmptyMedia>
                  <EmptyTitle>{gt`${{ name: away }} is not connected`}</EmptyTitle>
                  <EmptyDescription>
                    {gt`Reconnect this environment or pick another connected server above.`}
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : environmentId === null ? (
              <Empty size="compact">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <SlidersHorizontalIcon />
                  </EmptyMedia>
                  <EmptyTitle>{gt`No environment connected`}</EmptyTitle>
                  <EmptyDescription>
                    {gt`Connect an environment to configure and inspect your personal agent.`}
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : activeTab === "overview" ? (
              <PersonalOverviewTab
                key={environmentId}
                environmentId={environmentId}
                overviewQuery={overviewQuery}
                onNavigateTab={setTab}
              />
            ) : activeTab === "profiles" ? (
              <PersonalProfilesRoutingTab
                key={profileTabKey}
                environmentId={environmentId}
                profileId={activeProfileId}
                onSelectProfile={setProfile}
              />
            ) : activeTab === "soul" ? (
              <PersonalSoulTab
                key={profileTabKey}
                environmentId={environmentId}
                profileId={activeProfileId}
              />
            ) : activeTab === "memory" ? (
              <PersonalMemoryTab
                key={profileTabKey}
                environmentId={environmentId}
                profileId={activeProfileId}
              />
            ) : activeTab === "files" ? (
              <PersonalFilesTab key={environmentId} environmentId={environmentId} />
            ) : activeTab === "skills" ? (
              <PersonalSkillsTab
                key={profileTabKey}
                environmentId={environmentId}
                profileId={activeProfileId}
              />
            ) : activeTab === "automations" ? (
              <PersonalAutomationsTab
                key={profileTabKey}
                environmentId={environmentId}
                profileId={activeProfileId}
              />
            ) : (
              <PersonalDevicesTab key={environmentId} environmentId={environmentId} />
            )}
          </main>
        </div>
      </div>
    </SidebarInset>
  );
}
