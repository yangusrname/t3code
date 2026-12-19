import { splitsSurrogatePair } from "@t3tools/shared/assistantCitations";
import { createFileRoute } from "@tanstack/react-router";

import {
  type PersonalAgentHubSearch,
  parsePersonalAgentHubTab,
} from "../components/personalAgent/personalAgentHub.logic";
import { PersonalAgentHubPage } from "../components/personalAgent/PersonalAgentHubPage";

const PARAM_MAX = 200;
const paramGraphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

const sliceParam = (value: unknown) => {
  if (typeof value !== "string") return undefined;
  let sliced = value;
  if (value.length > PARAM_MAX) {
    let end = 0;
    for (const { index, segment } of paramGraphemes.segment(value)) {
      if (index + segment.length > PARAM_MAX) break;
      end = index + segment.length;
    }
    if (!value.slice(0, end).trim()) {
      end = splitsSurrogatePair(value, PARAM_MAX) ? PARAM_MAX - 1 : PARAM_MAX;
    }
    sliced = value.slice(0, end);
  }
  return sliced.trim() ? sliced : undefined;
};

export const Route = createFileRoute("/_chat/personal-agent")({
  validateSearch: (raw: Record<string, unknown>): PersonalAgentHubSearch => ({
    env: sliceParam(raw.env),
    tab: parsePersonalAgentHubTab(raw.tab),
    profile: sliceParam(raw.profile),
  }),
  component: PersonalAgentHubPage,
});
