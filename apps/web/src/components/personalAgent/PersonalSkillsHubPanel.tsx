import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  type EnvironmentId,
  type PersonalSkillHubItem,
  type PersonalSkillHubScanResult,
  type PersonalSkillScanRiskLevel,
} from "@t3tools/contracts";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  DownloadIcon,
  RefreshCwIcon,
  SearchIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  ShieldIcon,
} from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";

function riskBadgeVariant(
  riskLevel: PersonalSkillScanRiskLevel,
): "success" | "warning" | "destructive" {
  if (riskLevel === "low") return "success";
  if (riskLevel === "medium") return "warning";
  return "destructive";
}

function findingBadgeVariant(
  severity: PersonalSkillScanRiskLevel,
): "secondary" | "warning" | "error" {
  if (severity === "high") return "error";
  if (severity === "medium") return "warning";
  return "secondary";
}

export function PersonalSkillsHubPanel({
  environmentId,
  profileId,
  canOperate,
  supportsSkillHub,
  overviewLoading,
  onInstalled,
}: {
  readonly environmentId: EnvironmentId;
  readonly profileId?: string | undefined;
  readonly canOperate: boolean;
  readonly supportsSkillHub: boolean;
  readonly overviewLoading: boolean;
  readonly onInstalled: () => void;
}) {
  const gt = useGT();
  const m = useMessages();

  const searchHub = useAtomCommand(serverEnvironment.searchPersonalAgentSkillHub, {
    reportFailure: false,
  });
  const scanHub = useAtomCommand(serverEnvironment.scanPersonalAgentSkillHub, {
    reportFailure: false,
  });
  const installHub = useAtomCommand(serverEnvironment.installPersonalAgentSkillHub, {
    reportFailure: false,
  });

  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [results, setResults] = useState<ReadonlyArray<PersonalSkillHubItem>>([]);

  const [selectedItem, setSelectedItem] = useState<PersonalSkillHubItem | null>(null);
  const [scanningIdentifier, setScanningIdentifier] = useState<string | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const [scanResult, setScanResult] = useState<PersonalSkillHubScanResult | null>(null);
  const [highRiskConfirmed, setHighRiskConfirmed] = useState(false);
  const [installing, setInstalling] = useState(false);

  if (overviewLoading) {
    return (
      <div
        className="flex items-center gap-2 rounded-xl border bg-card p-6 text-sm text-muted-foreground"
        role="status"
      >
        <Spinner className="size-4" />
        <span>{gt`Checking Skills Hub availability…`}</span>
      </div>
    );
  }

  if (!supportsSkillHub) {
    return (
      <div className="rounded-xl border bg-card p-6">
        <Empty size="compact">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <ShieldIcon />
            </EmptyMedia>
            <EmptyTitle>{gt`Skills Hub unavailable`}</EmptyTitle>
            <EmptyDescription>
              {gt`Skills Hub search, security scanning, and installation require the Hermes adapter on this environment.`}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      </div>
    );
  }

  const handleSearch = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = query.trim();
    if (!trimmed || searching) return;

    setSearching(true);
    setSearchError(null);
    const result = await searchHub({
      environmentId,
      input: { ...(profileId ? { profileId } : {}), query: trimmed, limit: 25 },
    });
    setSearching(false);
    setHasSearched(true);

    if (result._tag !== "Success") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        setSearchError(thrownErrorMessage(error, m) ?? gt`Could not search Skills Hub.`);
      }
      return;
    }

    setResults(result.value.items);
  };

  const handleScanItem = async (item: PersonalSkillHubItem) => {
    if (scanningIdentifier !== null || installing) return;

    setSelectedItem(item);
    setScanningIdentifier(item.identifier);
    setScanError(null);
    setScanResult(null);
    setHighRiskConfirmed(false);

    const result = await scanHub({
      environmentId,
      input: { ...(profileId ? { profileId } : {}), identifier: item.identifier },
    });
    setScanningIdentifier(null);

    if (result._tag !== "Success") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        setScanError(thrownErrorMessage(error, m) ?? gt`Could not scan skill.`);
      }
      return;
    }

    setScanResult(result.value);
  };

  const activeScan =
    scanResult !== null &&
    selectedItem !== null &&
    scanResult.identifier === selectedItem.identifier
      ? scanResult
      : null;

  const handleInstall = async () => {
    if (!canOperate || installing || selectedItem === null || activeScan === null) return;
    if (activeScan.riskLevel === "high" && !highRiskConfirmed) return;

    setInstalling(true);
    const result = await installHub({
      environmentId,
      input: {
        ...(profileId ? { profileId } : {}),
        identifier: selectedItem.identifier,
        ...(selectedItem.category ? { category: selectedItem.category } : {}),
        ...(activeScan.riskLevel === "high" ? { force: true } : {}),
      },
    });
    setInstalling(false);

    if (result._tag !== "Success") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Failed to install skill`,
          description: thrownErrorMessage(error, m) ?? gt`Please try again.`,
        });
      }
      return;
    }

    if (!result.value.ok) {
      toastManager.add({
        type: "error",
        title: gt`Could not install ${{ name: selectedItem.name }}`,
        description: result.value.detail,
      });
      return;
    }

    onInstalled();
    toastManager.add({
      type: "success",
      title: gt`Installed ${{ name: selectedItem.name }}`,
      description: result.value.detail,
    });
  };

  const riskLabel =
    activeScan?.riskLevel === "low"
      ? gt`Low risk`
      : activeScan?.riskLevel === "medium"
        ? gt`Medium risk`
        : gt`High risk`;

  return (
    <div className="space-y-5">
      <form
        onSubmit={(event) => void handleSearch(event)}
        className="flex flex-wrap items-center gap-2 rounded-xl border bg-card p-3"
      >
        <div className="min-w-56 flex-1">
          <Input
            size="sm"
            type="search"
            maxLength={160}
            value={query}
            disabled={searching}
            placeholder={gt`Search Skills Hub (e.g. git, docker, research)…`}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
        <Button type="submit" size="sm" disabled={searching || query.trim().length === 0}>
          {searching ? <Spinner className="size-3.5" /> : <SearchIcon />}
          <span>{searching ? gt`Searching…` : gt`Search`}</span>
        </Button>
      </form>

      {searchError !== null ? (
        <Alert variant="error" size="compact">
          <AlertTitle>{gt`Hub search failed`}</AlertTitle>
          <AlertDescription>{searchError}</AlertDescription>
        </Alert>
      ) : null}

      <div className="grid items-start gap-5 lg:grid-cols-12">
        <div className="overflow-hidden rounded-xl border bg-card lg:col-span-5">
          {!hasSearched ? (
            <div className="p-6">
              <Empty size="compact">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <SearchIcon />
                  </EmptyMedia>
                  <EmptyTitle>{gt`Search Skills Hub`}</EmptyTitle>
                  <EmptyDescription>
                    {gt`Enter a keyword above to discover skills and scan them before installing.`}
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            </div>
          ) : searching ? (
            <div
              className="flex items-center gap-2 p-6 text-sm text-muted-foreground"
              role="status"
            >
              <Spinner className="size-4" />
              <span>{gt`Searching Skills Hub…`}</span>
            </div>
          ) : results.length === 0 ? (
            <div className="p-6">
              <Empty size="compact">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <SearchIcon />
                  </EmptyMedia>
                  <EmptyTitle>{gt`No matching skills`}</EmptyTitle>
                  <EmptyDescription>{gt`Try another keyword or broader query.`}</EmptyDescription>
                </EmptyHeader>
              </Empty>
            </div>
          ) : (
            <ul className="divide-y divide-border/70">
              {results.map((item) => {
                const isSelected = selectedItem?.identifier === item.identifier;
                const isScanningThis = scanningIdentifier === item.identifier;

                return (
                  <li
                    key={item.identifier}
                    className={cn(
                      "flex flex-col gap-2.5 px-4 py-3 transition-colors",
                      isSelected ? "bg-accent/55" : "hover:bg-accent/30",
                    )}
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-sm font-medium text-foreground">
                          {item.name}
                        </span>
                        <Badge size="sm" variant="info">
                          {item.source}
                        </Badge>
                        {item.category ? (
                          <Badge size="sm" variant="outline">
                            {item.category}
                          </Badge>
                        ) : null}
                      </div>
                      <p className="truncate font-mono text-xs text-muted-foreground">
                        {item.identifier}
                      </p>
                      {item.description ? (
                        <p className="line-clamp-2 text-xs text-muted-foreground">
                          {item.description}
                        </p>
                      ) : null}
                    </div>

                    <div className="flex items-center justify-end">
                      <Button
                        size="xs"
                        variant={isSelected ? "secondary" : "outline"}
                        disabled={scanningIdentifier !== null || installing}
                        onClick={() => void handleScanItem(item)}
                      >
                        {isScanningThis ? <Spinner className="size-3.5" /> : <ShieldIcon />}
                        <span>{isScanningThis ? gt`Scanning…` : gt`Scan & Preview`}</span>
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="lg:col-span-7">
          {selectedItem === null ? (
            <div className="rounded-xl border bg-card p-6">
              <Empty size="compact">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <ShieldCheckIcon />
                  </EmptyMedia>
                  <EmptyTitle>{gt`Security Scan & Preview`}</EmptyTitle>
                  <EmptyDescription>
                    <T>
                      Select a result and click Scan &amp; Preview to inspect its{" "}
                      <Var>SKILL.md</Var> and security report before installing.
                    </T>
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            </div>
          ) : scanningIdentifier === selectedItem.identifier ? (
            <div
              className="flex items-center gap-2 rounded-xl border bg-card p-6 text-sm text-muted-foreground"
              role="status"
            >
              <Spinner className="size-4" />
              <span>{gt`Running security scan for ${{ name: selectedItem.name }}…`}</span>
            </div>
          ) : scanError !== null ? (
            <div className="rounded-xl border bg-card p-5">
              <Alert variant="error">
                <AlertTitle>{gt`Security scan failed`}</AlertTitle>
                <AlertDescription>
                  <span>{scanError}</span>
                  <div>
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() => void handleScanItem(selectedItem)}
                    >
                      <RefreshCwIcon />
                      <span>{gt`Retry scan`}</span>
                    </Button>
                  </div>
                </AlertDescription>
              </Alert>
            </div>
          ) : activeScan !== null ? (
            <section className="flex flex-col gap-4 rounded-xl border bg-card p-5">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b pb-3">
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="truncate text-base font-semibold text-foreground">
                      {selectedItem.name}
                    </h3>
                    <Badge size="sm" variant={riskBadgeVariant(activeScan.riskLevel)}>
                      {riskLabel}
                    </Badge>
                    <Badge size="sm" variant="info">
                      {selectedItem.source}
                    </Badge>
                    {selectedItem.category ? (
                      <Badge size="sm" variant="outline">
                        {selectedItem.category}
                      </Badge>
                    ) : null}
                  </div>
                  <p className="truncate font-mono text-xs text-muted-foreground">
                    {selectedItem.identifier}
                  </p>
                </div>

                <Button
                  size="xs"
                  variant="outline"
                  disabled={scanningIdentifier !== null || installing}
                  onClick={() => void handleScanItem(selectedItem)}
                >
                  <RefreshCwIcon />
                  <span>{gt`Rescan`}</span>
                </Button>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs font-medium text-foreground">
                  <span>{gt`Security Findings`}</span>
                  <Badge size="sm" variant="outline">
                    {activeScan.findings.length}
                  </Badge>
                </div>

                {activeScan.findings.length === 0 ? (
                  <Alert variant="success" size="compact">
                    <ShieldCheckIcon />
                    <AlertDescription>
                      {gt`No static security issues detected in SKILL.md.`}
                    </AlertDescription>
                  </Alert>
                ) : (
                  <ul className="space-y-2">
                    {activeScan.findings.map((finding, index) => (
                      <li
                        key={`${finding.rule}-${String(index)}`}
                        className="space-y-1 rounded-lg border bg-background/60 p-3"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge size="sm" variant={findingBadgeVariant(finding.severity)}>
                            {finding.severity}
                          </Badge>
                          <span className="font-mono text-xs font-medium text-foreground">
                            {finding.rule}
                          </span>
                        </div>
                        <p className="text-xs text-muted-foreground">{finding.detail}</p>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="space-y-2">
                <div className="text-xs font-medium text-foreground">
                  <T>
                    <Var>SKILL.md</Var> preview
                  </T>
                </div>
                <pre className="max-h-80 overflow-auto rounded-lg border bg-muted/30 p-3.5 font-mono text-xs leading-relaxed whitespace-pre-wrap text-foreground">
                  {activeScan.preview.trim().length > 0 ? activeScan.preview : gt`(Empty preview)`}
                </pre>
              </div>

              {activeScan.riskLevel === "high" ? (
                <div className="space-y-3 rounded-lg border border-destructive/30 bg-destructive/5 p-3.5">
                  <div className="flex items-start gap-2 text-xs text-destructive-foreground">
                    <ShieldAlertIcon className="mt-0.5 size-4 shrink-0 text-destructive" />
                    <span>
                      {gt`High-risk patterns were detected in this skill. Review every finding and the full SKILL.md preview before forcing installation.`}
                    </span>
                  </div>
                  <label className="flex cursor-pointer items-start gap-2.5 text-xs text-foreground">
                    <Checkbox
                      checked={highRiskConfirmed}
                      disabled={!canOperate || installing}
                      onCheckedChange={(checked) => setHighRiskConfirmed(Boolean(checked))}
                    />
                    <span>
                      {gt`I have reviewed the high-risk findings and want to install this skill anyway.`}
                    </span>
                  </label>
                </div>
              ) : null}

              <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
                <span className="text-xs text-muted-foreground">
                  {!canOperate
                    ? gt`Read-only permission`
                    : activeScan.riskLevel === "high" && !highRiskConfirmed
                      ? gt`Confirm high-risk acknowledgement above to enable installation.`
                      : gt`Ready to install to Hermes skills directory.`}
                </span>
                <Button
                  size="sm"
                  variant={activeScan.riskLevel === "high" ? "destructive" : "default"}
                  disabled={
                    !canOperate ||
                    installing ||
                    (activeScan.riskLevel === "high" && !highRiskConfirmed)
                  }
                  onClick={() => void handleInstall()}
                >
                  {installing ? <Spinner className="size-3.5" /> : <DownloadIcon />}
                  <span>
                    {installing
                      ? gt`Installing…`
                      : activeScan.riskLevel === "high"
                        ? gt`Force install skill`
                        : gt`Install skill`}
                  </span>
                </Button>
              </div>
            </section>
          ) : null}
        </div>
      </div>
    </div>
  );
}
