import { threadRuntimeCanArchive } from "@t3tools/client-runtime/state/models";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { threadHasUnseenCompletion } from "@t3tools/client-runtime/state/thread-list";
import type { PersonalAgentSettings } from "@t3tools/contracts";
import { themeColorWithAlpha } from "@t3tools/shared/mobileTheme";
import { msg } from "gt-i18n";
import { useState } from "react";
import { Image, ScrollView, ScrollViewContent, Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import hermesLogo from "./hermes.png";

export interface PersonalAgentCardProps {
  readonly settings: PersonalAgentSettings;
  readonly thread: EnvironmentThreadShell | null;
  readonly historyThreads: ReadonlyArray<EnvironmentThreadShell>;
  readonly selectedThreadKey: string | null;
  readonly isActive: boolean;
  readonly isBusy: boolean;
  readonly canOperate: boolean;
  readonly sidebarPane?: boolean;
  readonly onOpen: () => void;
  readonly onNewConversation: () => void;
  readonly onOpenHub: () => void;
  readonly onSelectHistoryThread: (thread: EnvironmentThreadShell) => void;
  readonly onArchiveHistoryThread: (thread: EnvironmentThreadShell) => void;
}

export function PersonalAgentCard(props: PersonalAgentCardProps) {
  const theme = useTheme();
  const m = useMessages();
  const [historyOpen, setHistoryOpen] = useState(false);
  const {
    settings,
    thread,
    historyThreads,
    selectedThreadKey,
    isActive,
    isBusy,
    canOperate,
    onOpen,
    onNewConversation,
    onOpenHub,
    onSelectHistoryThread,
    onArchiveHistoryThread,
  } = props;

  const displayName = settings.displayName.trim() || "Hermes";
  const isConfigured = settings.enabled && (thread !== null || historyThreads.length > 0);
  const needsAttention =
    thread !== null &&
    (thread.hasPendingApprovals ||
      thread.hasPendingUserInput ||
      thread.pendingSubagentRequest === "approval" ||
      thread.pendingSubagentRequest === "user_input");
  const isWorking =
    thread !== null &&
    (thread.remoteWorking ||
      thread.runtime?.status === "running" ||
      thread.runtime?.status === "waiting" ||
      thread.runtime?.status === "preparing");
  const isUnread = thread !== null && threadHasUnseenCompletion(thread);
  const activeThreadTitle = thread?.title.trim() ?? "";
  const hasDistinctTitle =
    activeThreadTitle.length > 0 && activeThreadTitle.toLowerCase() !== displayName.toLowerCase();

  const statusColor = isBusy
    ? theme.working
    : needsAttention
      ? theme.warning
      : isWorking
        ? theme.working
        : isConfigured
          ? theme.online
          : theme.muted;

  const statusLabel = isBusy
    ? m(msg("Connecting…"))
    : needsAttention
      ? m(msg("Needs attention"))
      : isWorking
        ? m(msg("Working"))
        : isUnread
          ? m(msg("Unread"))
          : isConfigured
            ? m(msg("Online"))
            : m(msg("Set up"));

  const subtitle = hasDistinctTitle
    ? activeThreadTitle
    : settings.subtitle.trim() ||
      (isConfigured
        ? m(msg("Personal agent · Always on"))
        : m(msg("Tap to attach your personal Hermes agent")));

  const borderColor = isActive
    ? themeColorWithAlpha(theme.foreground, 0.32)
    : props.sidebarPane === true
      ? theme.drawerBorder
      : theme.border;
  const backgroundColor = isActive
    ? theme.cardAlt
    : props.sidebarPane === true
      ? themeColorWithAlpha(theme.card, 0.82)
      : theme.card;

  return (
    <View
      layout={{
        paddingLeft: props.sidebarPane === true ? 12 : 16,
        paddingRight: props.sidebarPane === true ? 12 : 16,
        paddingTop: 10,
        paddingBottom: 8,
      }}
    >
      <View
        layout={{
          borderWidth: 1,
          overflow: "hidden",
        }}
        style={{
          background: backgroundColor,
          borderColor,
          cornerRadius: 16,
        }}
      >
        <Pressable
          onPress={onOpen}
          disabled={isBusy || (!isConfigured && !canOperate)}
          layout={{
            flexDirection: "row",
            alignItems: "center",
            gap: 12,
            paddingLeft: 14,
            paddingRight: 14,
            paddingTop: 15,
            paddingBottom: 15,
          }}
        >
          <View
            layout={{
              width: 46,
              height: 46,
              borderWidth: 1,
              alignItems: "center",
              justifyContent: "center",
            }}
            style={{
              background: theme.screen,
              borderColor: theme.borderSubtle,
              cornerRadius: 12,
            }}
          >
            <Image
              image={hermesLogo}
              layout={{ width: 42, height: 42 }}
              style={{ cornerRadius: 10 }}
            />
            <View
              layout={{
                position: "absolute",
                right: -2,
                bottom: -2,
                width: 12,
                height: 12,
                borderWidth: 2,
              }}
              style={{
                background: statusColor,
                borderColor: backgroundColor,
                cornerRadius: 6,
              }}
            />
          </View>

          <View layout={{ flex: 1, gap: 4 }}>
            <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Text
                fontSize={16}
                fontWeight="semibold"
                color={theme.foreground}
                numberOfLines={1}
                layout={{ flexShrink: 1 }}
              >
                {displayName}
              </Text>
              <View
                layout={{
                  paddingLeft: 7,
                  paddingRight: 7,
                  paddingTop: 2,
                  paddingBottom: 2,
                }}
                style={{
                  background: themeColorWithAlpha(statusColor, 0.16),
                  cornerRadius: 999,
                }}
              >
                <Text fontSize={11} fontWeight="medium" color={statusColor} numberOfLines={1}>
                  {statusLabel}
                </Text>
              </View>
            </View>
            <Text fontSize={13} color={theme.muted} numberOfLines={1}>
              {subtitle}
            </Text>
          </View>
        </Pressable>

        {isConfigured ? (
          <>
            <View layout={{ height: 1 }} style={{ background: theme.borderSubtle }} />
            <View
              layout={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                paddingLeft: 10,
                paddingRight: 10,
                paddingTop: 6,
                paddingBottom: 6,
              }}
              style={{
                background: themeColorWithAlpha(theme.screen, 0.35),
              }}
            >
              <Pressable
                onPress={() => setHistoryOpen((open) => !open)}
                layout={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
                  paddingLeft: 6,
                  paddingRight: 8,
                  paddingTop: 4,
                  paddingBottom: 4,
                }}
                style={{ cornerRadius: 8 }}
              >
                <Icon name="clock" size={14} color={theme.muted} />
                <Text fontSize={12} fontWeight="medium" color={theme.muted}>
                  {`${m(msg("Sessions"))} (${historyThreads.length})`}
                </Text>
                <Icon
                  name={historyOpen ? "chevron.up" : "chevron.down"}
                  size={12}
                  color={theme.muted}
                />
              </Pressable>

              <View layout={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                {canOperate ? (
                  <Pressable
                    onPress={onNewConversation}
                    disabled={isBusy}
                    layout={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 4,
                      paddingLeft: 8,
                      paddingRight: 8,
                      paddingTop: 4,
                      paddingBottom: 4,
                    }}
                    style={{ cornerRadius: 8 }}
                  >
                    <Icon name="plus" size={14} color={theme.foreground} />
                    <Text fontSize={12} fontWeight="medium" color={theme.foreground}>
                      {m(msg("New"))}
                    </Text>
                  </Pressable>
                ) : null}
                <Pressable
                  onPress={onOpenHub}
                  disabled={isBusy}
                  layout={{
                    width: 28,
                    height: 28,
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                  style={{ cornerRadius: 8 }}
                >
                  <Icon name="gearshape" size={15} color={theme.muted} />
                </Pressable>
              </View>
            </View>
          </>
        ) : null}

        {isConfigured && historyOpen ? (
          <>
            <View layout={{ height: 1 }} style={{ background: theme.borderSubtle }} />
            <ScrollView
              isNestedScrollingEnabled
              layout={{ flex: undefined, maxHeight: 200 }}
              style={{
                background: themeColorWithAlpha(theme.screen, 0.25),
              }}
            >
              <ScrollViewContent layout={{ flexDirection: "column", padding: 6, gap: 2 }}>
                {historyThreads.map((session) => {
                  const sessionKey = `${session.environmentId}:${session.id}`;
                  const selected = selectedThreadKey === sessionKey;
                  const sessionTitle = session.title.trim() || displayName;
                  const canArchiveSession = canOperate && threadRuntimeCanArchive(session.runtime);
                  return (
                    <View
                      key={sessionKey}
                      layout={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 4,
                      }}
                      style={{
                        cornerRadius: 8,
                        background: selected ? theme.cardAlt : "transparent",
                      }}
                    >
                      <Pressable
                        disabled={isBusy}
                        onPress={() => onSelectHistoryThread(session)}
                        layout={{
                          flex: 1,
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 8,
                          paddingLeft: 10,
                          paddingRight: canArchiveSession ? 6 : 10,
                          paddingTop: 8,
                          paddingBottom: 8,
                        }}
                      >
                        <View
                          layout={{ width: 6, height: 6 }}
                          style={{
                            cornerRadius: 3,
                            background:
                              thread?.id === session.id
                                ? theme.online
                                : themeColorWithAlpha(theme.muted, 0.45),
                          }}
                        />
                        <Text
                          fontSize={13}
                          fontWeight={selected ? "semibold" : "regular"}
                          color={theme.foreground}
                          numberOfLines={1}
                          layout={{ flex: 1 }}
                        >
                          {sessionTitle}
                        </Text>
                      </Pressable>
                      {canArchiveSession ? (
                        <Pressable
                          disabled={isBusy}
                          onPress={() => onArchiveHistoryThread(session)}
                          layout={{
                            width: 30,
                            height: 30,
                            alignItems: "center",
                            justifyContent: "center",
                            marginRight: 4,
                          }}
                          style={{ cornerRadius: 6 }}
                        >
                          <Icon name="archivebox" size={14} color={theme.muted} />
                        </Pressable>
                      ) : null}
                    </View>
                  );
                })}
              </ScrollViewContent>
            </ScrollView>
          </>
        ) : null}
      </View>
    </View>
  );
}
