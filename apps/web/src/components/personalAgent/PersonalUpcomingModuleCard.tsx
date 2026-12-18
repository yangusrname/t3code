import type { PersonalAgentCapabilities, PersonalAgentHubOverview } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { CalendarClockIcon, SmartphoneIcon, WrenchIcon } from "lucide-react";

import { Badge } from "../ui/badge";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";

export type UpcomingPersonalAgentTab = "skills" | "automations" | "devices";

export function PersonalUpcomingModuleCard({
  tab,
  capabilities,
  overview,
}: {
  readonly tab: UpcomingPersonalAgentTab;
  readonly capabilities: PersonalAgentCapabilities | null;
  readonly overview: PersonalAgentHubOverview | null;
}) {
  const gt = useGT();

  if (tab === "skills") {
    return (
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 p-6">
        <div className="rounded-xl border bg-card p-6">
          <Empty size="compact">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <WrenchIcon />
              </EmptyMedia>
              <EmptyTitle>{gt`Skills Manager`}</EmptyTitle>
              <EmptyDescription>
                {gt`Browse installed agent skills, inspect SKILL.md definitions, and install from skills hubs in the upcoming Batch 2 update.`}
              </EmptyDescription>
            </EmptyHeader>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
              <Badge variant="outline">{gt`Batch 2 module`}</Badge>
              {capabilities ? (
                <>
                  <Badge variant={capabilities.supportsSkills ? "success" : "secondary"}>
                    {capabilities.supportsSkills ? gt`Skills supported` : gt`Skills unavailable`}
                  </Badge>
                  <Badge variant={capabilities.supportsSkillHub ? "info" : "secondary"}>
                    {capabilities.supportsSkillHub
                      ? gt`Skill hub supported`
                      : gt`Skill hub unavailable`}
                  </Badge>
                </>
              ) : null}
            </div>
          </Empty>
        </div>
      </div>
    );
  }

  if (tab === "automations") {
    return (
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 p-6">
        <div className="rounded-xl border bg-card p-6">
          <Empty size="compact">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <CalendarClockIcon />
              </EmptyMedia>
              <EmptyTitle>{gt`Automations & Briefings`}</EmptyTitle>
              <EmptyDescription>
                {gt`Schedule recurring digests, morning briefings, and Hermes or T3 cron jobs from this tab in Batch 2.`}
              </EmptyDescription>
            </EmptyHeader>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
              <Badge variant="outline">{gt`Batch 2 module`}</Badge>
              {capabilities ? (
                <>
                  <Badge variant={capabilities.supportsHermesCron ? "success" : "secondary"}>
                    {capabilities.supportsHermesCron
                      ? gt`Hermes cron ready`
                      : gt`Hermes cron unavailable`}
                  </Badge>
                  <Badge variant={capabilities.supportsHostTasks ? "info" : "secondary"}>
                    {capabilities.supportsHostTasks
                      ? gt`Host tasks ready`
                      : gt`Host tasks unavailable`}
                  </Badge>
                </>
              ) : null}
            </div>
          </Empty>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 p-6">
      <div className="rounded-xl border bg-card p-6">
        <Empty size="compact">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <SmartphoneIcon />
            </EmptyMedia>
            <EmptyTitle>{gt`Devices & Push Notifications`}</EmptyTitle>
            <EmptyDescription>
              {gt`Manage paired mobile devices, direct push routing, and quiet-hours policies in Batch 2.`}
            </EmptyDescription>
          </EmptyHeader>
          <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
            <Badge variant="outline">{gt`Batch 2 module`}</Badge>
            {overview ? (
              <>
                <Badge variant="secondary">
                  {gt`${{ count: overview.onlinePhoneDevicesCount }} phones online`}
                </Badge>
                <Badge variant={overview.directPushConfigured ? "success" : "secondary"}>
                  {overview.directPushConfigured
                    ? gt`Direct push active`
                    : gt`Direct push not configured`}
                </Badge>
              </>
            ) : null}
          </div>
        </Empty>
      </div>
    </div>
  );
}
