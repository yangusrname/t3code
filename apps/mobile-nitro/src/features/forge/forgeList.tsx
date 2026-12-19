import { Atom } from "effect/reactivity";
import { msg, type Msg } from "gt-i18n";

import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";

export type ForgeList = "projects" | "pulls" | "issues" | "workflows";

export const forgeListAtom = Atom.make<ForgeList>("projects").pipe(Atom.keepAlive);

export function selectForgeList(list: ForgeList): void {
  appAtomRegistry.set(forgeListAtom, list);
}

const LABELS: Record<ForgeList, string | Msg> = {
  projects: msg("Projects"),
  pulls: msg("Pull requests"),
  issues: msg({ context: "screen title, list of issues" })`Issues`,
  workflows: msg({ context: "navigation tab, durable workflow runs" })`Workflows`,
};

/** The Code tab's leading title, a dropdown between projects, pull requests, issues, and workflows. */
export function useForgeListTitle(list: ForgeList) {
  const m = useMessages();
  return {
    text: m(LABELS[list]),
    menu: {
      items: (Object.keys(LABELS) as ForgeList[]).map((id) => ({
        id,
        title: m(LABELS[id]),
        group: m(msg({ context: "menu section, pull requests or issues" })`List`),
        on: id === list,
      })),
      onSelect: (id: string) => selectForgeList(id as ForgeList),
    },
  };
}
