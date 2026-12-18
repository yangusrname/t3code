import { themeColorWithAlpha } from "@t3tools/shared/mobileTheme";
import { msg } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { ActivityIndicator } from "../../ui/ActivityIndicator.tsx";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { useTheme } from "../../ui/theme.ts";

let hubDateTimeFormatter: Intl.DateTimeFormat | undefined;

function getHubDateTimeFormatter(): Intl.DateTimeFormat {
  hubDateTimeFormatter ??= new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
  return hubDateTimeFormatter;
}

export function formatHubTimestamp(iso: string | null): string | null {
  if (iso === null || iso.trim() === "") return null;
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return getHubDateTimeFormatter().format(parsed);
}

export function Hairline() {
  const theme = useTheme();
  return <View layout={{ height: 1 }} style={{ background: theme.borderSubtle }} />;
}

export function HubLoadingCard({ label }: { readonly label: string }) {
  const theme = useTheme();
  return (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 10,
        paddingTop: 32,
        paddingBottom: 32,
      }}
    >
      <ActivityIndicator layout={{ width: 20, height: 20 }} />
      <Text fontSize={14} color={theme.secondary}>
        {label}
      </Text>
    </View>
  );
}

export function HubErrorCard(props: {
  readonly title: string;
  readonly detail: string;
  readonly onRetry: () => void;
}) {
  const theme = useTheme();
  const m = useMessages();
  return (
    <GroupedSection title={props.title}>
      <GroupedRow title={props.detail} tint={theme.danger} />
      <Hairline />
      <GroupedRow icon="arrow.clockwise" title={m(msg("Try again"))} onPress={props.onRetry} />
    </GroupedSection>
  );
}

export function BadgePill(props: {
  readonly label: string;
  readonly color: string;
  readonly background?: string;
}) {
  return (
    <View
      layout={{ paddingLeft: 8, paddingRight: 8, paddingTop: 3, paddingBottom: 3 }}
      style={{
        background: props.background ?? themeColorWithAlpha(props.color, 0.14),
        cornerRadius: 999,
      }}
    >
      <Text fontSize={11} fontWeight="semibold" color={props.color} numberOfLines={1}>
        {props.label}
      </Text>
    </View>
  );
}
