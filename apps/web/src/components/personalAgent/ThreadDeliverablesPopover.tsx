import type {
  AssetResource,
  EnvironmentId,
  PersonalDeliverableItem,
  ThreadId,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { DownloadIcon, FileIcon, PackageIcon, RefreshCwIcon } from "lucide-react";
import { useState } from "react";

import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { Spinner } from "../ui/spinner";
import { formatPersonalFileSize } from "./personalAgentHub.logic";
import { usePersonalAssetDownload } from "./usePersonalAssetDownload";

function deliverableResource(item: PersonalDeliverableItem): AssetResource {
  if (item.source === "attachment" && item.attachmentId !== undefined) {
    return {
      _tag: "attachment",
      attachmentId: item.attachmentId,
      fileName: item.name,
      disposition: "attachment",
    };
  }
  return {
    _tag: "personal-file",
    path: item.path,
    disposition: "attachment",
  };
}

export function ThreadDeliverablesPopover({
  environmentId,
  threadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const query = useEnvironmentQuery(
    open
      ? serverEnvironment.personalAgentThreadDeliverables({
          environmentId,
          input: { threadId },
        })
      : null,
  );
  const { downloadingKey, download } = usePersonalAssetDownload(environmentId);

  const items = query.data?.items ?? [];

  const sourceLabel = (source: PersonalDeliverableItem["source"]) => {
    if (source === "attachment") return gt`Attachment`;
    if (source === "tool_write") return gt`Tool output`;
    return gt`File path`;
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={<Button size="xs" variant="outline" aria-label={gt`Thread deliverables`} />}
      >
        <PackageIcon />
        <span className="hidden md:inline">{gt`Deliverables`}</span>
      </PopoverTrigger>
      <PopoverPopup align="end" width="lg" padding="compact">
        <div className="flex flex-col gap-3 p-1">
          <div className="flex items-center justify-between gap-2 border-b pb-2">
            <div className="min-w-0">
              <PopoverTitle>{gt`Thread deliverables`}</PopoverTitle>
              <p className="text-xs text-muted-foreground">
                {gt`Attachments and generated files referenced in this conversation.`}
              </p>
            </div>
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt`Refresh deliverables`}
              disabled={query.isPending}
              onClick={() => query.refresh()}
            >
              <RefreshCwIcon />
            </Button>
          </div>

          {query.error !== null ? (
            <p className="py-3 text-xs text-destructive-foreground">{query.error}</p>
          ) : query.isPending && query.data === null ? (
            <div className="flex items-center gap-2 py-4 text-xs text-muted-foreground">
              <Spinner className="size-3.5" />
              <span>{gt`Scanning deliverables…`}</span>
            </div>
          ) : items.length === 0 ? (
            <p className="py-4 text-center text-xs text-muted-foreground">
              {gt`No deliverables found in this thread yet.`}
            </p>
          ) : (
            <ul className="flex max-h-80 flex-col gap-1.5 overflow-y-auto">
              {items.map((item) => {
                const isDownloading = downloadingKey === item.id;
                return (
                  <li
                    key={item.id}
                    className="flex items-center justify-between gap-2 rounded-lg border bg-background/60 px-2.5 py-2"
                  >
                    <div className="flex min-w-0 flex-1 items-start gap-2">
                      <FileIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <p className="truncate text-xs font-medium text-foreground">{item.name}</p>
                        <p className="truncate font-mono text-2xs text-muted-foreground">
                          {item.path}
                        </p>
                        <div className="flex items-center gap-1.5">
                          <Badge size="sm" variant="outline">
                            {sourceLabel(item.source)}
                          </Badge>
                          <span className="text-2xs text-muted-foreground tabular-nums">
                            {formatPersonalFileSize(item.sizeBytes)}
                          </span>
                        </div>
                      </div>
                    </div>

                    <Button
                      size="xs"
                      variant="outline"
                      disabled={downloadingKey !== null}
                      aria-label={gt`Download ${{ file: item.name }}`}
                      onClick={() => void download(deliverableResource(item), item.name, item.id)}
                    >
                      {isDownloading ? <Spinner className="size-3" /> : <DownloadIcon />}
                      <span>{gt`Download`}</span>
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </PopoverPopup>
    </Popover>
  );
}
