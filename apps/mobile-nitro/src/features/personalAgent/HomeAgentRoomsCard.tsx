import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, HermesRoomRouting } from "@t3tools/contracts";
import { themeColorWithAlpha } from "@t3tools/shared/mobileTheme";
import { AsyncResult } from "effect/reactivity";
import { msg } from "gt-i18n";
import { useState } from "react";
import { Text, TextInput, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { commandError } from "../../state/forge.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { SegmentedControl } from "../../ui/SegmentedControl.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert, dismissKeyboard, impactHaptic } from "../../ui/uikit.ts";
import { BadgePill, Hairline } from "./PersonalAgentHubShared.tsx";

export function HomeAgentRoomsCard(props: {
  readonly environmentId: EnvironmentId;
  readonly canOperate: boolean;
  readonly sidebarPane?: boolean;
  readonly onOpenRoom: (roomId: string, title: string) => void;
}) {
  const theme = useTheme();
  const m = useMessages();

  const roomsAtom = serverEnvironment.hermesRooms({
    environmentId: props.environmentId,
    input: { limit: 10 },
  });
  const profilesAtom = serverEnvironment.hermesProfiles({
    environmentId: props.environmentId,
    input: {},
  });
  const roomsResult = useAtomValue(roomsAtom);
  const profilesResult = useAtomValue(profilesAtom);

  const rooms = AsyncResult.getOrElse(roomsResult, () => null)?.rooms ?? [];
  const profiles = AsyncResult.getOrElse(profilesResult, () => null)?.profiles ?? [];

  const [creatingOpen, setCreatingOpen] = useState(false);
  const [roomName, setRoomName] = useState("");
  const [routing, setRouting] = useState<HermesRoomRouting>("lead");
  const [selectedMembers, setSelectedMembers] = useState<ReadonlyArray<string>>([]);
  const [creating, setCreating] = useState(false);

  const openCreator = () => {
    setRoomName("");
    setRouting("lead");
    setSelectedMembers(profiles.slice(0, 2).map((p) => p.name));
    setCreatingOpen(true);
  };

  const toggleMember = (name: string) => {
    setSelectedMembers((current) =>
      current.includes(name) ? current.filter((entry) => entry !== name) : [...current, name],
    );
  };

  const handleCreate = () => {
    const trimmed = roomName.trim();
    if (!props.canOperate || creating || !trimmed || selectedMembers.length === 0) return;
    dismissKeyboard();
    setCreating(true);
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.createHermesRoom,
      {
        environmentId: props.environmentId,
        input: {
          name: trimmed,
          members: [...selectedMembers],
          routing,
          ...(routing === "lead" && selectedMembers[0] ? { leadMemberId: selectedMembers[0] } : {}),
        },
      },
      { reportFailure: false },
    ).then((result) => {
      setCreating(false);
      const failure = commandError(result, m);
      if (failure !== null || result._tag !== "Success") {
        alert(m(msg("Could not create room")), failure ?? m(msg("Please try again.")));
        return;
      }
      impactHaptic();
      setCreatingOpen(false);
      appAtomRegistry.refresh(roomsAtom);
      props.onOpenRoom(result.value.room.roomId, result.value.room.name || trimmed);
    });
  };

  if (rooms.length === 0 && !props.canOperate) {
    return null;
  }

  return (
    <View
      layout={{
        paddingLeft: props.sidebarPane === true ? 12 : 16,
        paddingRight: props.sidebarPane === true ? 12 : 16,
        paddingTop: 4,
        paddingBottom: 6,
      }}
    >
      <View
        layout={{ borderWidth: 1, overflow: "hidden" }}
        style={{
          background:
            props.sidebarPane === true ? themeColorWithAlpha(theme.card, 0.82) : theme.card,
          borderColor: props.sidebarPane === true ? theme.drawerBorder : theme.border,
          cornerRadius: 14,
        }}
      >
        <View
          layout={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            paddingLeft: 12,
            paddingRight: 10,
            paddingTop: 8,
            paddingBottom: 8,
            gap: 8,
          }}
        >
          <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Icon name="person.2" size={14} color={theme.muted} />
            <Text fontSize={12} fontWeight="semibold" color={theme.secondary}>
              {rooms.length > 0
                ? `${m(msg("Agent Rooms"))} (${rooms.length})`
                : m(msg("Agent Rooms"))}
            </Text>
          </View>
          {props.canOperate ? (
            <Pressable
              onPress={creatingOpen ? () => setCreatingOpen(false) : openCreator}
              layout={{
                flexDirection: "row",
                alignItems: "center",
                gap: 4,
                paddingLeft: 8,
                paddingRight: 8,
                paddingTop: 4,
                paddingBottom: 4,
              }}
              style={{
                background: themeColorWithAlpha(theme.primary, 0.14),
                cornerRadius: 999,
              }}
            >
              <Icon name={creatingOpen ? "xmark" : "plus"} size={11} color={theme.primaryText} />
              <Text fontSize={11} fontWeight="semibold" color={theme.primaryText}>
                {creatingOpen ? m(msg("Cancel")) : m(msg("New Agent Room"))}
              </Text>
            </Pressable>
          ) : null}
        </View>

        {creatingOpen ? (
          <>
            <Hairline />
            <View layout={{ padding: 12, gap: 10 }}>
              <View
                layout={{ paddingLeft: 10, paddingRight: 10, paddingTop: 6, paddingBottom: 6 }}
                style={{ background: theme.inputBackground, cornerRadius: 10 }}
              >
                <TextInput
                  defaultValue={roomName}
                  placeholder={m(msg("Room name"))}
                  onTextChanged={(c) => setRoomName(c.text)}
                  layout={{ height: 32 }}
                />
              </View>
              <SegmentedControl
                compact
                options={[
                  { value: "lead" as const, label: m(msg("Lead routing")) },
                  { value: "everyone" as const, label: m(msg("Everyone")) },
                ]}
                selected={routing}
                onSelect={setRouting}
              />
              {profiles.length > 0 ? (
                <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  {profiles.map((profile) => {
                    const active = selectedMembers.includes(profile.name);
                    return (
                      <Pressable
                        key={profile.name}
                        onPress={() => toggleMember(profile.name)}
                        layout={{
                          paddingLeft: 10,
                          paddingRight: 10,
                          paddingTop: 5,
                          paddingBottom: 5,
                        }}
                        style={{
                          background: active
                            ? themeColorWithAlpha(theme.primary, 0.18)
                            : theme.subtle,
                          cornerRadius: 999,
                        }}
                      >
                        <Text
                          fontSize={12}
                          fontWeight={active ? "semibold" : "medium"}
                          color={active ? theme.primaryText : theme.foreground}
                        >
                          @{profile.name}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              ) : (
                <Text fontSize={12} color={theme.muted}>
                  {m(msg("Create Hermes profiles in Hub first."))}
                </Text>
              )}
              <Button
                label={creating ? m(msg("Creating…")) : m(msg("Create Room"))}
                tone="primary"
                compact
                fullWidth
                disabled={creating || !roomName.trim() || selectedMembers.length === 0}
                onPress={handleCreate}
              />
            </View>
          </>
        ) : null}

        {rooms.length > 0
          ? rooms.map((room) => (
              <View key={room.roomId}>
                <Hairline />
                <Pressable
                  onPress={() => props.onOpenRoom(room.roomId, room.name || room.roomId)}
                  layout={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 8,
                    paddingLeft: 12,
                    paddingRight: 12,
                    paddingTop: 9,
                    paddingBottom: 9,
                  }}
                >
                  <Text
                    fontSize={13}
                    fontWeight="medium"
                    color={theme.foreground}
                    numberOfLines={1}
                    layout={{ flex: 1 }}
                  >
                    {room.name || room.roomId}
                  </Text>
                  {room.routing === "lead" ? (
                    <BadgePill label={m(msg("Lead"))} color={theme.primaryText} />
                  ) : null}
                  <Text fontSize={11} color={theme.muted}>
                    {String(room.members.length)}
                  </Text>
                  <Icon name="chevron.right" size={14} color={theme.chevron} />
                </Pressable>
              </View>
            ))
          : null}
      </View>
    </View>
  );
}
