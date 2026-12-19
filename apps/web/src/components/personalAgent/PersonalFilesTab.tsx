import type { EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import {
  ArrowUpIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  DownloadIcon,
  FileIcon,
  FolderIcon,
  FolderOpenIcon,
  RefreshCwIcon,
} from "lucide-react";
import { useState } from "react";

import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { formatPersonalFileSize, formatPersonalTimestamp } from "./personalAgentHub.logic";
import { usePersonalAssetDownload } from "./usePersonalAssetDownload";

const PAGE_LIMIT = 100;

export function PersonalFilesTab({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const [directory, setDirectory] = useState<string | undefined>(undefined);
  const [offset, setOffset] = useState(0);

  const filesQuery = useEnvironmentQuery(
    serverEnvironment.personalAgentFiles({
      environmentId,
      input: {
        ...(directory !== undefined ? { directory } : {}),
        limit: PAGE_LIMIT,
        offset,
      },
    }),
  );
  const { downloadingKey, download } = usePersonalAssetDownload(environmentId);

  const data = filesQuery.data;

  const navigateTo = (nextDirectory: string) => {
    setDirectory(nextDirectory);
    setOffset(0);
  };

  if (filesQuery.error !== null && data === null) {
    return (
      <div className="p-6">
        <Alert variant="error">
          <AlertTitle>{gt`Could not list personal files`}</AlertTitle>
          <AlertDescription>
            <span>{filesQuery.error}</span>
            <div className="flex items-center gap-2">
              {directory !== undefined ? (
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    setDirectory(undefined);
                    setOffset(0);
                  }}
                >
                  {gt`Reset to default root`}
                </Button>
              ) : null}
              <Button size="xs" variant="outline" onClick={() => filesQuery.refresh()}>
                <RefreshCwIcon />
                {gt`Retry`}
              </Button>
            </div>
          </AlertDescription>
        </Alert>
      </div>
    );
  }

  if (data === null) {
    return (
      <div className="flex items-center gap-2 p-6 text-sm text-muted-foreground" role="status">
        <Spinner className="size-4" />
        <span>{gt`Loading files…`}</span>
      </div>
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-0.5">
          <h2 className="text-lg font-semibold text-foreground">{gt`Files & Deliverables`}</h2>
          <p className="text-xs text-muted-foreground">
            {gt`Browse allowed host roots and download files through signed asset links.`}
          </p>
        </div>

        <Button
          size="sm"
          variant="outline"
          onClick={() => filesQuery.refresh()}
          disabled={filesQuery.isPending}
        >
          <RefreshCwIcon />
          <span>{gt`Refresh`}</span>
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-2 rounded-xl border bg-card p-3">
        <span className="text-xs font-medium text-muted-foreground">{gt`Roots:`}</span>
        {data.roots.map((root) => {
          const isActive =
            data.currentDir === root || (directory === undefined && data.roots[0] === root);
          return (
            <Button
              key={root}
              size="xs"
              variant={isActive ? "secondary" : "outline"}
              onClick={() => navigateTo(root)}
            >
              <FolderOpenIcon />
              <span className="font-mono">{root}</span>
            </Button>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-card px-3 py-2">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <Button
            size="xs"
            variant="outline"
            disabled={data.parentDir === null}
            onClick={() => {
              if (data.parentDir !== null) {
                navigateTo(data.parentDir);
              }
            }}
          >
            <ArrowUpIcon />
            <span>{gt`Up`}</span>
          </Button>
          <span className="min-w-0 flex-1 truncate font-mono text-xs text-foreground">
            {data.currentDir}
          </span>
        </div>

        <Badge variant="outline">{data.entries.length}</Badge>
      </div>

      {filesQuery.error !== null ? (
        <Alert variant="warning" size="compact">
          <AlertDescription>{filesQuery.error}</AlertDescription>
        </Alert>
      ) : null}

      <div className="overflow-hidden rounded-xl border bg-card">
        {data.entries.length === 0 ? (
          <div className="px-4 py-10 text-center text-sm text-muted-foreground">
            {gt`This directory is empty or contains no accessible items.`}
          </div>
        ) : (
          <ul className="divide-y divide-border/70">
            {data.entries.map((entry) => {
              const isDir = entry.kind === "directory";
              const modifiedLabel = formatPersonalTimestamp(entry.mtimeMs);
              const sizeLabel = isDir ? "-" : formatPersonalFileSize(entry.sizeBytes);
              const isDownloading = downloadingKey === entry.path;

              return (
                <li
                  key={entry.path}
                  className="flex items-center justify-between gap-3 px-4 py-2.5 transition-colors hover:bg-accent/35"
                >
                  {isDir ? (
                    <button
                      type="button"
                      onClick={() => navigateTo(entry.path)}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-left outline-none focus-visible:underline"
                    >
                      <FolderIcon className="size-4 shrink-0 text-info" />
                      <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                        {entry.name}
                      </span>
                    </button>
                  ) : (
                    <div className="flex min-w-0 flex-1 items-center gap-3">
                      <FileIcon className="size-4 shrink-0 text-muted-foreground" />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm text-foreground">{entry.name}</p>
                        {entry.mimeType ? (
                          <p className="truncate text-xs text-muted-foreground">{entry.mimeType}</p>
                        ) : null}
                      </div>
                    </div>
                  )}

                  <div className="flex shrink-0 items-center gap-4">
                    <span className="hidden text-xs text-muted-foreground tabular-nums sm:inline">
                      {sizeLabel}
                    </span>
                    <span className="hidden w-32 text-right text-xs text-muted-foreground tabular-nums md:inline">
                      {modifiedLabel}
                    </span>
                    {isDir ? (
                      <Button size="xs" variant="ghost" onClick={() => navigateTo(entry.path)}>
                        {gt`Open`}
                      </Button>
                    ) : (
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={downloadingKey !== null}
                        onClick={() =>
                          void download(
                            {
                              _tag: "personal-file",
                              path: entry.path,
                              disposition: "attachment",
                            },
                            entry.name,
                            entry.path,
                          )
                        }
                      >
                        {isDownloading ? <Spinner className="size-3.5" /> : <DownloadIcon />}
                        <span>{isDownloading ? gt`Downloading…` : gt`Download`}</span>
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {offset > 0 || data.hasMore ? (
        <div className="flex items-center justify-between gap-2">
          <Button
            size="xs"
            variant="outline"
            disabled={offset === 0}
            onClick={() => setOffset((current) => Math.max(0, current - PAGE_LIMIT))}
          >
            <ChevronLeftIcon />
            <span>{gt`Previous`}</span>
          </Button>
          <span className="text-xs text-muted-foreground tabular-nums">
            {gt`Showing ${{ start: offset + 1 }}–${{ end: offset + data.entries.length }}`}
          </span>
          <Button
            size="xs"
            variant="outline"
            disabled={!data.hasMore}
            onClick={() => setOffset((current) => current + PAGE_LIMIT)}
          >
            <span>{gt`Next`}</span>
            <ChevronRightIcon />
          </Button>
        </div>
      ) : null}
    </div>
  );
}
