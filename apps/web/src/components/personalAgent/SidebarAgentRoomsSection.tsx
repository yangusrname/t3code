import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, HermesRoomRouting } from "@t3tools/contracts";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import { PlusIcon, UsersIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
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
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";

export function SidebarAgentRoomsSection({
  environmentId,
  canOperate,
  onNavigate,
}: {
  readonly environmentId: EnvironmentId;
  readonly canOperate: boolean;
  readonly onNavigate?: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (state) => state.location.pathname });

  const roomsQuery = useEnvironmentQuery(
    serverEnvironment.hermesRooms({
      environmentId,
      input: { limit: 20 },
    }),
  );
  const profilesQuery = useEnvironmentQuery(
    serverEnvironment.hermesProfiles({
      environmentId,
      input: {},
    }),
  );
  const createRoom = useAtomCommand(serverEnvironment.createHermesRoom, {
    reportFailure: false,
  });

  const [dialogOpen, setDialogOpen] = useState(false);
  const [name, setName] = useState("");
  const [routing, setRouting] = useState<HermesRoomRouting>("lead");
  const [selectedMembers, setSelectedMembers] = useState<ReadonlyArray<string>>([]);
  const [leadMember, setLeadMember] = useState<string>("");
  const [purpose, setPurpose] = useState("");
  const [creating, setCreating] = useState(false);

  const rooms = roomsQuery.data?.rooms ?? [];
  const profiles = profilesQuery.data?.profiles ?? [];

  const openDialog = () => {
    const initialMembers = profiles.slice(0, 2).map((p) => p.name);
    setName("");
    setRouting("lead");
    setSelectedMembers(initialMembers);
    setLeadMember(initialMembers[0] ?? "");
    setPurpose("");
    setDialogOpen(true);
  };

  const toggleMember = (profileName: string, checked: boolean) => {
    setSelectedMembers((current) => {
      const next = checked
        ? current.includes(profileName)
          ? current
          : [...current, profileName]
        : current.filter((entry) => entry !== profileName);
      if (!next.includes(leadMember)) {
        setLeadMember(next[0] ?? "");
      }
      return next;
    });
  };

  const handleCreate = async () => {
    if (!canOperate || creating) return;
    const trimmedName = name.trim();
    if (!trimmedName || selectedMembers.length === 0) {
      toastManager.add({
        type: "warning",
        title: gt`Room name and at least one member are required`,
      });
      return;
    }

    setCreating(true);
    const result = await createRoom({
      environmentId,
      input: {
        name: trimmedName,
        members: [...selectedMembers],
        routing,
        ...(routing === "lead" && leadMember ? { leadMemberId: leadMember } : {}),
        ...(purpose.trim() ? { purpose: purpose.trim() } : {}),
      },
    });
    setCreating(false);

    if (result._tag !== "Success") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Failed to create agent room`,
          description: thrownErrorMessage(error, m) ?? gt`Please try again.`,
        });
      }
      return;
    }

    setDialogOpen(false);
    roomsQuery.refresh();
    onNavigate?.();
    void navigate({
      to: "/rooms/$environmentId/$roomId",
      params: { environmentId, roomId: result.value.room.roomId },
    });
  };

  return (
    <div className="mt-2 space-y-1">
      <div className="flex items-center justify-between gap-2 px-1">
        <span className="flex items-center gap-1.5 text-2xs font-semibold uppercase tracking-wide text-sidebar-muted-foreground">
          <UsersIcon aria-hidden className="size-3" />
          <span>{gt`Agent Rooms`}</span>
          {rooms.length > 0 ? <span className="tabular-nums">({rooms.length})</span> : null}
        </span>
        {canOperate ? (
          <Button size="xs" variant="ghost" onClick={openDialog}>
            <PlusIcon />
            <span>{gt`New Agent Room`}</span>
          </Button>
        ) : null}
      </div>

      {rooms.length > 0 ? (
        <ul className="flex flex-col gap-0.5">
          {rooms.map((room) => {
            const targetPath = `/rooms/${environmentId}/${room.roomId}`;
            const isActive = pathname === targetPath;
            return (
              <li key={room.roomId}>
                <button
                  type="button"
                  onClick={() => {
                    onNavigate?.();
                    void navigate({
                      to: "/rooms/$environmentId/$roomId",
                      params: { environmentId, roomId: room.roomId },
                    });
                  }}
                  className={cn(
                    "flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    isActive
                      ? "bg-sidebar-row-active font-medium text-sidebar-foreground"
                      : "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
                  )}
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <UsersIcon aria-hidden className="size-3.5 shrink-0" />
                    <span className="truncate">{room.name || room.roomId}</span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1">
                    {room.routing === "lead" ? (
                      <Badge size="sm" variant="info">
                        {gt`Lead`}
                      </Badge>
                    ) : null}
                    <span className="text-2xs tabular-nums opacity-75">{room.members.length}</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>{gt`New Agent Room`}</DialogTitle>
            <DialogDescription>
              {gt`Collaborate with multiple Hermes profiles in a shared room.`}
            </DialogDescription>
          </DialogHeader>

          <DialogPanel>
            <label className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-foreground">{gt`Room name`}</span>
              <Input
                value={name}
                disabled={creating}
                placeholder={gt`Launch readiness`}
                onChange={(event) => setName(event.target.value)}
              />
            </label>

            <label className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-foreground">{gt`Routing mode`}</span>
              <Select
                value={routing}
                disabled={creating}
                onValueChange={(value) => {
                  if (value === "lead" || value === "everyone") setRouting(value);
                }}
              >
                <SelectTrigger>
                  <SelectValue>
                    {routing === "lead" ? gt`Lead-routed (recommended)` : gt`Broadcast to everyone`}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value="lead">{gt`Lead-routed (recommended)`}</SelectItem>
                  <SelectItem value="everyone">{gt`Broadcast to everyone`}</SelectItem>
                </SelectPopup>
              </Select>
            </label>

            <div className="space-y-1.5">
              <span className="text-xs font-medium text-foreground">{gt`Members`}</span>
              {profiles.length === 0 ? (
                <p className="rounded-lg border border-dashed p-3 text-xs text-muted-foreground">
                  {gt`No Hermes profiles found. Create profiles in Personal Agent Hub first.`}
                </p>
              ) : (
                <div className="grid gap-1.5 rounded-lg border p-2.5 sm:grid-cols-2">
                  {profiles.map((profile) => {
                    const checked = selectedMembers.includes(profile.name);
                    return (
                      <label
                        key={profile.name}
                        className="flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-xs hover:bg-accent/50"
                      >
                        <Checkbox
                          checked={checked}
                          disabled={creating}
                          onCheckedChange={(value) => toggleMember(profile.name, value === true)}
                        />
                        <span className="truncate font-medium">
                          {profile.displayName.trim() || profile.name}
                        </span>
                        <span className="font-mono text-2xs text-muted-foreground">
                          @{profile.name}
                        </span>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>

            {routing === "lead" && selectedMembers.length > 0 ? (
              <label className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-foreground">{gt`Lead profile`}</span>
                <Select
                  value={leadMember || selectedMembers[0] || ""}
                  disabled={creating}
                  onValueChange={(value) => {
                    if (value !== null) setLeadMember(value);
                  }}
                >
                  <SelectTrigger>
                    <SelectValue>{leadMember || selectedMembers[0]}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {selectedMembers.map((memberName) => (
                      <SelectItem key={memberName} value={memberName}>
                        @{memberName}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </label>
            ) : null}

            <label className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-foreground">{gt`Purpose (optional)`}</span>
              <Textarea
                rows={2}
                value={purpose}
                disabled={creating}
                placeholder={gt`Coordinate research, engineering review, and release ops.`}
                onChange={(event) => setPurpose(event.target.value)}
              />
            </label>
          </DialogPanel>

          <DialogFooter>
            <Button
              size="sm"
              variant="outline"
              disabled={creating}
              onClick={() => setDialogOpen(false)}
            >
              {gt`Cancel`}
            </Button>
            <Button
              size="sm"
              disabled={creating || !name.trim() || selectedMembers.length === 0}
              onClick={() => void handleCreate()}
            >
              {creating ? <Spinner className="size-3.5" /> : null}
              <span>{creating ? gt`Creating…` : gt`Create Room`}</span>
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </div>
  );
}
