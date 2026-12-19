import { describe, expect, it } from "vite-plus/test";
import { classifyThreadDomain, resolveThreadDomainChrome } from "./threadDomain.ts";

describe("threadDomain", () => {
  it("classifies any thread in personalProjectId or personalThreadId as personal", () => {
    expect(
      classifyThreadDomain({
        threadId: "t-2",
        projectId: "personal-proj",
        personalProjectId: "personal-proj",
        personalThreadId: "t-1",
      }),
    ).toBe("personal");
    expect(
      classifyThreadDomain({
        threadId: "t-1",
        projectId: "other-proj",
        personalProjectId: "personal-proj",
        personalThreadId: "t-1",
      }),
    ).toBe("personal");
    expect(
      classifyThreadDomain({
        threadId: "t-code",
        projectId: "repo-proj",
        personalProjectId: "personal-proj",
        personalThreadId: "t-1",
      }),
    ).toBe("coding");
  });

  it("classifies unbound drafts targeting Hermes as personal, but bound coding repos as coding", () => {
    expect(
      classifyThreadDomain({
        projectId: null,
        personalProjectId: "personal-proj",
        isHermesProvider: true,
      }),
    ).toBe("personal");
    expect(
      classifyThreadDomain({
        projectId: "repo-proj",
        personalProjectId: "personal-proj",
        isHermesProvider: true,
      }),
    ).toBe("coding");
  });

  it("never matches null or undefined ids as personal", () => {
    expect(
      classifyThreadDomain({
        threadId: null,
        projectId: null,
        personalProjectId: null,
        personalThreadId: null,
      }),
    ).toBe("coding");
    expect(classifyThreadDomain({})).toBe("coding");
  });

  it("hides git and worktree controls when git status is unknown or domain is personal", () => {
    expect(resolveThreadDomainChrome({ domain: "personal", knownIsGitRepo: true })).toEqual({
      showGitControls: false,
      showWorktreeControls: false,
      showPersonalActions: true,
    });
    expect(resolveThreadDomainChrome({ domain: "personal", knownIsGitRepo: false })).toEqual({
      showGitControls: false,
      showWorktreeControls: false,
      showPersonalActions: true,
    });
    expect(resolveThreadDomainChrome({ domain: "coding", knownIsGitRepo: undefined })).toEqual({
      showGitControls: false,
      showWorktreeControls: false,
      showPersonalActions: false,
    });
    expect(resolveThreadDomainChrome({ domain: "coding", knownIsGitRepo: null })).toEqual({
      showGitControls: false,
      showWorktreeControls: false,
      showPersonalActions: false,
    });
    expect(resolveThreadDomainChrome({ domain: "coding", knownIsGitRepo: false })).toEqual({
      showGitControls: false,
      showWorktreeControls: false,
      showPersonalActions: false,
    });
    expect(resolveThreadDomainChrome({ domain: "coding", knownIsGitRepo: true })).toEqual({
      showGitControls: true,
      showWorktreeControls: true,
      showPersonalActions: false,
    });
  });
});
