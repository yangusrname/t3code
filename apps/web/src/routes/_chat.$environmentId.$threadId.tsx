import { createFileRoute } from "@tanstack/react-router";

// _chat owns ChatView; omitting component avoids fetching an empty code-split chunk on entry.
export const Route = createFileRoute("/_chat/$environmentId/$threadId")({
  validateSearch: (search: Record<string, unknown>): { readonly externalReadOnly?: true } =>
    search.externalReadOnly === true ||
    search.externalReadOnly === "1" ||
    search.externalReadOnly === 1 ||
    search.externalReadOnly === "true"
      ? { externalReadOnly: true }
      : {},
});
