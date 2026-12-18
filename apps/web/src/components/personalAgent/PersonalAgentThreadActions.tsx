import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { BotIcon, SlidersHorizontalIcon } from "lucide-react";

import { Button } from "../ui/button";
import { DistillMemoryDialog } from "./DistillMemoryDialog";
import { ThreadDeliverablesPopover } from "./ThreadDeliverablesPopover";

export function PersonalAgentThreadActions({
  environmentId,
  threadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const gt = useGT();
  const navigate = useNavigate();

  return (
    <div className="flex shrink-0 items-center gap-1.5 [-webkit-app-region:no-drag]">
      <Button
        size="xs"
        variant="outline"
        aria-label={gt`Open Personal Agent Hub`}
        onClick={() =>
          void navigate({
            to: "/personal-agent",
            search: { env: environmentId },
          })
        }
      >
        <SlidersHorizontalIcon />
        <span className="hidden md:inline">{gt`Hub`}</span>
      </Button>

      <ThreadDeliverablesPopover environmentId={environmentId} threadId={threadId} />

      <DistillMemoryDialog
        environmentId={environmentId}
        threadId={threadId}
        trigger={
          <Button size="xs" variant="outline" aria-label={gt`Distill thread to memory`}>
            <BotIcon />
            <span className="hidden md:inline">{gt`Distill to memory`}</span>
          </Button>
        }
      />
    </div>
  );
}
