import { pullRequestComposerContext } from "@t3tools/client-runtime/pull-request-agent-tasks";
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { beforeEach, expect, it, vi } from "vite-plus/test";

const { enqueueNewChat, ensurePersonalAgent, projectAtomResult, composerModelSelection } =
  vi.hoisted(() => ({
    enqueueNewChat: vi.fn<typeof import("./threadOutbox.ts").enqueueNewChat>(async () => ({
      queued: true,
    })),
    ensurePersonalAgent: vi.fn(async (_arg: unknown) => ({
      _tag: "Success" as const,
      value: {
        threadId: ThreadId.make("personal-thread"),
        projectId: ProjectId.make("personal-project"),
        providerInstanceId: ProviderInstanceId.make("hermes"),
        displayName: "Hermes",
        created: true,
        configuredHermesProvider: true,
      },
    })),
    projectAtomResult: {
      current: { id: "project", title: "Project", workspaceRoot: "/repo", scripts: [] } as {
        readonly id: string;
        readonly title: string;
        readonly workspaceRoot: string;
        readonly scripts: readonly never[];
      } | null,
    },
    composerModelSelection: {
      current: { instanceId: "codex", model: "gpt-5" } as
        | { readonly instanceId: string; readonly model: string }
        | undefined,
    },
  }));

vi.mock("@t3tools/client-runtime/state/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@t3tools/client-runtime/state/runtime")>();
  return {
    ...actual,
    runAtomCommand: vi.fn(async (_registry: unknown, command: unknown, arg: unknown) => {
      if (command === "ensurePersonalAgent") return ensurePersonalAgent(arg);
      throw new Error(`Unexpected command: ${String(command)}`);
    }),
  };
});

vi.mock("../platform/native.ts", () => ({ randomUUID: () => "thread" }));
vi.mock("../features/modelPicker/modelOptions.ts", () => ({
  buildModelOptions: () => [],
  findModelOption: () => null,
}));
vi.mock("../features/notifications/pushRegistration.ts", () => ({
  armLiveActivityForLocalWork: () => {},
}));
vi.mock("../i18n/messages.ts", () => ({ m: String }));
vi.mock("./preferences.ts", () => ({
  readPreferences: () => ({ useLastProjectForNewThreads: false, lastThreadProject: null }),
  savePreferences: async () => {},
}));
vi.mock("./server.ts", () => ({
  serverEnvironment: {
    configValueAtom: () =>
      Atom.make({
        providers: [
          {
            instanceId: "hermes",
            models: [{ slug: "hermes-default", isDefault: true }],
          },
        ],
        settings: {
          ...DEFAULT_SERVER_SETTINGS,
          personalAgent: {
            ...DEFAULT_SERVER_SETTINGS.personalAgent,
            workspacePath: "/personal",
          },
        },
      }),
    ensurePersonalAgent: "ensurePersonalAgent",
  },
}));
vi.mock("./threadOutbox.ts", () => ({ enqueueNewChat }));
vi.mock("./threads.ts", () => ({
  composerSettingsAtom: () =>
    Atom.make(
      composerModelSelection.current === undefined
        ? {}
        : { modelSelection: composerModelSelection.current },
    ),
  environmentProjects: {
    projectAtom: () => Atom.make(projectAtomResult.current),
  },
}));

import {
  beginNewChat,
  beginNewChatFromPullRequest,
  homeDomainFilterAtom,
  newChatDraftAtom,
  newChatSent,
  resetNewChat,
  sendNewChat,
  startNewChat,
  updateNewChat,
} from "./newChat.ts";
import { appAtomRegistry } from "./registry.ts";
import { addPullRequestContext } from "./reviewComments.ts";

const pullRequestReference = "https://github.com/acme/repo/pull/123";

beforeEach(() => {
  enqueueNewChat.mockClear();
  ensurePersonalAgent.mockClear();
  appAtomRegistry.set(homeDomainFilterAtom, "all");
  projectAtomResult.current = {
    id: "project",
    title: "Project",
    workspaceRoot: "/repo",
    scripts: [],
  };
  composerModelSelection.current = { instanceId: "codex", model: "gpt-5" };
  beginNewChatFromPullRequest({
    environmentId: EnvironmentId.make("env"),
    projectId: ProjectId.make("project"),
    pullRequestReference,
  });
});

const send = (overrides: { readonly isGitRepo?: boolean } = {}) => {
  const draft = appAtomRegistry.get(newChatDraftAtom);
  if (draft === null) throw new Error("no draft");
  return startNewChat({
    draft: { ...draft, threadId: ThreadId.make("thread") },
    text: "hello",
    attachments: [],
    currentBranch: "main",
    isGitRepo: overrides.isGitRepo ?? true,
    tracksGitRepositories: false,
  });
};

it("starts a pull request chat switched to the current checkout without the pull request", async () => {
  updateNewChat({ workspaceMode: "local" });
  await send();
  expect(enqueueNewChat.mock.calls[0]?.[0]).toMatchObject({ workspaceMode: "local" });
  expect(enqueueNewChat.mock.calls[0]?.[0].pullRequestReference).toBeUndefined();
});

it("keeps the pull request when the draft switches back to a new worktree", async () => {
  updateNewChat({ workspaceMode: "local" });
  updateNewChat({ workspaceMode: "worktree" });
  await send();
  expect(enqueueNewChat.mock.calls[0]?.[0]).toMatchObject({
    workspaceMode: "worktree",
    pullRequestReference,
  });
});

it("drops the pull request when the project cannot take a worktree", async () => {
  await send({ isGitRepo: false });
  expect(enqueueNewChat.mock.calls[0]?.[0]).toMatchObject({ workspaceMode: "local" });
  expect(enqueueNewChat.mock.calls[0]?.[0].pullRequestReference).toBeUndefined();
});

it("keeps the pull request chip for retry when the outbox could not be read", async () => {
  const ref = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("thread") };
  const chip = pullRequestComposerContext(
    {
      number: 123,
      title: "Fix the build",
      url: pullRequestReference,
      headBranch: "fix-build",
      baseBranch: "main",
      state: "open",
      isDraft: false,
    },
    "pr-123",
  );
  addPullRequestContext(ref, chip);
  enqueueNewChat.mockResolvedValueOnce(null);

  expect((await send()).failure).toEqual(expect.any(String));
  expect((await send()).failure).toBeNull();
  expect(enqueueNewChat.mock.calls[1]?.[0].context?.records).toEqual([chip]);
});

it("holds an incoming share until the sent draft is reset, and releases it when the send throws", async () => {
  const sent = appAtomRegistry.get(newChatDraftAtom)!;
  const outbox = Promise.withResolvers<{ readonly queued: boolean }>();
  enqueueNewChat.mockReturnValueOnce(outbox.promise);
  const sending = sendNewChat(sent.threadId, async () => {
    await send();
    resetNewChat(sent);
  });
  const shareTarget = newChatSent(sent.threadId).then(() => appAtomRegistry.get(newChatDraftAtom));
  outbox.resolve({ queued: true });
  expect(await shareTarget).not.toBe(sent);
  await sending;

  const failing = sendNewChat(sent.threadId, () => Promise.reject(new Error("disk full")));
  await newChatSent(sent.threadId);
  await expect(failing).rejects.toThrow("disk full");
});

it("defaults beginNewChat() to personal domain and resolves ensurePersonalAgent when no project exists", async () => {
  projectAtomResult.current = null;
  composerModelSelection.current = undefined;
  beginNewChat();
  const draft = appAtomRegistry.get(newChatDraftAtom);
  expect(draft).not.toBeNull();
  expect(draft?.domain).toBe("personal");
  expect(draft?.projectId).toBeNull();

  const result = await startNewChat({
    draft: { ...draft!, environmentId: EnvironmentId.make("env") },
    text: "Plan my week",
    attachments: [],
    currentBranch: null,
    isGitRepo: null,
    tracksGitRepositories: false,
  });

  expect(result).toEqual({ failure: null, queued: true });
  expect(ensurePersonalAgent).toHaveBeenCalledWith({
    environmentId: EnvironmentId.make("env"),
    input: { autoConfigureHermes: true },
  });
  expect(enqueueNewChat.mock.calls[0]?.[0]).toMatchObject({
    projectId: ProjectId.make("personal-project"),
    projectTitle: "Hermes",
    projectCwd: "/personal",
    workspaceMode: "local",
    branch: null,
    startFromOrigin: false,
    modelSelection: { instanceId: "hermes", model: "hermes-default" },
  });
});

it("preserves coding project and worktree defaults when beginNewChat specifies coding domain", async () => {
  const projectId = ProjectId.make("project");
  const environmentId = EnvironmentId.make("env");
  beginNewChat({ domain: "coding", environmentId, projectId });
  const draft = appAtomRegistry.get(newChatDraftAtom);
  expect(draft).toMatchObject({
    domain: "coding",
    environmentId,
    projectId,
  });
  updateNewChat({ workspaceMode: "worktree", baseBranch: "main" });

  const result = await startNewChat({
    draft: appAtomRegistry.get(newChatDraftAtom)!,
    text: "Fix bug",
    attachments: [],
    currentBranch: "main",
    isGitRepo: true,
    tracksGitRepositories: false,
  });

  expect(result).toEqual({ failure: null, queued: true });
  expect(ensurePersonalAgent).not.toHaveBeenCalled();
  expect(enqueueNewChat.mock.calls[0]?.[0]).toMatchObject({
    projectId,
    workspaceMode: "worktree",
    branch: "main",
  });
});

it("defaults beginNewChat() to coding domain when homeDomainFilterAtom is coding", () => {
  appAtomRegistry.set(homeDomainFilterAtom, "coding");
  beginNewChat();
  expect(appAtomRegistry.get(newChatDraftAtom)?.domain).toBe("coding");

  appAtomRegistry.set(homeDomainFilterAtom, "personal");
  beginNewChat();
  expect(appAtomRegistry.get(newChatDraftAtom)?.domain).toBe("personal");

  appAtomRegistry.set(homeDomainFilterAtom, "external");
  beginNewChat();
  expect(appAtomRegistry.get(newChatDraftAtom)?.domain).toBe("personal");

  appAtomRegistry.set(homeDomainFilterAtom, "all");
  beginNewChat();
  expect(appAtomRegistry.get(newChatDraftAtom)?.domain).toBe("personal");
});
