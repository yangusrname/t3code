export type ThreadDomain = "personal" | "coding";

export interface ClassifyThreadDomainInput {
  readonly threadId?: string | null | undefined;
  readonly projectId?: string | null | undefined;
  readonly personalProjectId?: string | null | undefined;
  readonly personalThreadId?: string | null | undefined;
  readonly providerInstanceId?: string | null | undefined;
  readonly isHermesProvider?: boolean | undefined;
}

export function classifyThreadDomain(input: ClassifyThreadDomainInput): ThreadDomain {
  if (
    input.threadId != null &&
    input.personalThreadId != null &&
    input.threadId === input.personalThreadId
  ) {
    return "personal";
  }
  if (
    input.projectId != null &&
    input.personalProjectId != null &&
    input.projectId === input.personalProjectId
  ) {
    return "personal";
  }
  if (input.isHermesProvider === true && input.projectId == null) {
    return "personal";
  }
  return "coding";
}

export interface ThreadDomainChrome {
  readonly showGitControls: boolean;
  readonly showWorktreeControls: boolean;
  readonly showPersonalActions: boolean;
}

export function resolveThreadDomainChrome(input: {
  readonly domain: ThreadDomain;
  readonly knownIsGitRepo: boolean | null | undefined;
}): ThreadDomainChrome {
  const showGit = input.domain === "coding" && input.knownIsGitRepo === true;
  return {
    showGitControls: showGit,
    showWorktreeControls: showGit,
    showPersonalActions: input.domain === "personal",
  };
}
