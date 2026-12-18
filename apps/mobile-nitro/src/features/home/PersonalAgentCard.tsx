import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { threadHasUnseenCompletion } from "@t3tools/client-runtime/state/thread-list";
import type { PersonalAgentSettings } from "@t3tools/contracts";
import { themeColorWithAlpha } from "@t3tools/shared/mobileTheme";
import { msg } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";

export interface PersonalAgentCardProps {
  readonly settings: PersonalAgentSettings;
  readonly thread: EnvironmentThreadShell | null;
  readonly isActive: boolean;
  readonly isBusy: boolean;
  readonly canOperate: boolean;
  readonly sidebarPane?: boolean;
  readonly onOpen: () => void;
  readonly onRollover: () => void;
}

export function PersonalAgentCard(props: PersonalAgentCardProps) {
  const theme = useTheme();
  const m = useMessages();
  const { settings, thread, isActive, isBusy, canOperate, onOpen, onRollover } = props;

  const displayName = settings.displayName.trim() || "Hermes";
  const isConfigured = settings.enabled && thread !== null;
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

  const subtitle =
    settings.subtitle.trim() ||
    (isConfigured
      ? m(msg("Personal agent · Always on"))
      : m(msg("Tap to attach your personal Hermes agent")));

  const borderColor = isActive
    ? themeColorWithAlpha(theme.foreground, 0.28)
    : props.sidebarPane === true
      ? theme.drawerBorder
      : theme.border;
  const backgroundColor = isActive
    ? theme.cardAlt
    : props.sidebarPane === true
      ? themeColorWithAlpha(theme.card, 0.72)
      : theme.card;

  return (
    <View
      layout={{
        paddingLeft: props.sidebarPane === true ? 12 : 16,
        paddingRight: props.sidebarPane === true ? 12 : 16,
        paddingTop: 8,
        paddingBottom: 6,
      }}
    >
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          borderWidth: 1,
        }}
        style={{
          background: backgroundColor,
          borderColor,
          cornerRadius: 14,
        }}
      >
        <Pressable
          onPress={onOpen}
          disabled={isBusy || (!isConfigured && !canOperate)}
          layout={{
            flex: 1,
            flexDirection: "row",
            alignItems: "center",
            gap: 12,
            paddingLeft: 12,
            paddingRight: isConfigured && canOperate ? 6 : 12,
            paddingTop: 11,
            paddingBottom: 11,
          }}
        >
          <View
            layout={{
              width: 38,
              height: 38,
              borderWidth: 1,
              alignItems: "center",
              justifyContent: "center",
            }}
            style={{
              background: theme.screen,
              borderColor: theme.borderSubtle,
              cornerRadius: 10,
            }}
          >
            <Icon name="sparkles" size={18} color={theme.foreground} />
            <View
              layout={{
                position: "absolute",
                right: -2,
                bottom: -2,
                width: 10,
                height: 10,
                borderWidth: 2,
              }}
              style={{
                background: statusColor,
                borderColor: backgroundColor,
                cornerRadius: 5,
              }}
            />
          </View>

          <View layout={{ flex: 1, gap: 3 }}>
            <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Text
                fontSize={15}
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
                  background: themeColorWithAlpha(statusColor, 0.14),
                  cornerRadius: 999,
                }}
              >
                <Text fontSize={11} fontWeight="medium" color={statusColor} numberOfLines={1}>
                  {statusLabel}
                </Text>
              </View>
            </View>
            <Text fontSize={12} color={theme.muted} numberOfLines={1}>
              {subtitle}
            </Text>
          </View>
        </Pressable>

        {isConfigured && canOperate ? (
          <Pressable
            onPress={onRollover}
            disabled={isBusy}
            layout={{
              width: 36,
              height: 36,
              marginRight: 6,
              alignItems: "center",
              justifyContent: "center",
            }}
            style={{
              cornerRadius: 10,
            }}
          >
            <Icon name="arrow.clockwise" size={15} color={theme.muted} />
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}
