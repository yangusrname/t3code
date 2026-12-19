// oxlint-disable effecttsgo/global-timers-in-effect -- The Node Unix socket client owns its response deadline and clears it on every completion path.
// oxlint-disable effecttsgo/node-builtin-import -- Control socket verification requires lstat (no symlink following), AF_UNIX node:net, and synchronous SHA-256.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeNet from "node:net";
import * as NodePath from "node:path";

import { type HermesGatewayControlVerb, HermesGatewayError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const CONTROL_SOCKET_TIMEOUT_MS = 5_000;
const MAX_CONTROL_RESPONSE_BYTES = 512 * 1024;
const MAX_POINTER_FILE_BYTES = 4 * 1024;
const POINTER_DIR_PREFIX = "hermes-gw-";
const encodeJsonString = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

class ControlFsError extends Schema.TaggedError<ControlFsError>()("ControlFsError", {
  cause: Schema.Defect(),
}) {}

function isNodeErrno(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === code;
}

const lstatOptional = Effect.fn("HermesControlSocket.lstatOptional")(function* (filePath: string) {
  return yield* Effect.tryPromise({
    try: () => NodeFSP.lstat(filePath),
    catch: (cause) => new ControlFsError({ cause }),
  }).pipe(
    Effect.asSome,
    Effect.catch((error) =>
      isNodeErrno(error.cause, "ENOENT") || isNodeErrno(error.cause, "ENOTDIR")
        ? Effect.succeedNone
        : Effect.fail(
            new HermesGatewayError({
              code: "socket_security",
              detail: `Failed to inspect Hermes control socket path '${filePath}'.`,
              cause: error.cause,
            }),
          ),
    ),
  );
});

const verifySocketFile = Effect.fn("HermesControlSocket.verifySocketFile")(function* (
  socketPath: string,
  expectedUid: number,
) {
  const statOpt = yield* lstatOptional(socketPath);
  if (Option.isNone(statOpt)) {
    return false;
  }
  const stat = statOpt.value;
  if (!stat.isSocket()) {
    return yield* new HermesGatewayError({
      code: "socket_security",
      detail: `Hermes control socket '${socketPath}' is not a Unix socket.`,
    });
  }
  if (stat.uid !== expectedUid) {
    return yield* new HermesGatewayError({
      code: "socket_security",
      detail: `Hermes control socket '${socketPath}' is not owned by the current user.`,
    });
  }
  if ((stat.mode & 0o077) !== 0) {
    return yield* new HermesGatewayError({
      code: "socket_security",
      detail: `Hermes control socket '${socketPath}' must not be accessible to group or other users.`,
    });
  }
  return true;
});

const verifyParentDirectory = Effect.fn("HermesControlSocket.verifyParentDirectory")(function* (
  dirPath: string,
  expectedUid: number,
  requireStrictPrivate: boolean,
) {
  const statOpt = yield* lstatOptional(dirPath);
  if (Option.isNone(statOpt)) {
    return yield* new HermesGatewayError({
      code: "socket_security",
      detail: `Hermes control socket directory '${dirPath}' does not exist.`,
    });
  }
  const stat = statOpt.value;
  if (!stat.isDirectory()) {
    return yield* new HermesGatewayError({
      code: "socket_security",
      detail: `Hermes control socket directory '${dirPath}' must not be a symlink or file.`,
    });
  }
  if (stat.uid !== expectedUid) {
    return yield* new HermesGatewayError({
      code: "socket_security",
      detail: `Hermes control socket directory '${dirPath}' is not owned by the current user.`,
    });
  }
  const forbiddenBits = requireStrictPrivate ? 0o077 : 0o022;
  if ((stat.mode & forbiddenBits) !== 0) {
    return yield* new HermesGatewayError({
      code: "socket_security",
      detail: requireStrictPrivate
        ? `Hermes control socket directory '${dirPath}' must have 0700 permissions.`
        : `Hermes control socket directory '${dirPath}' must not be writable by group or other users.`,
    });
  }
});

function expectedPointerDirectoryName(resolvedHermesHome: string): string {
  const hash = NodeCrypto.createHash("sha256")
    .update(resolvedHermesHome)
    .digest("hex")
    .slice(0, 16);
  return `${POINTER_DIR_PREFIX}${hash}`;
}

export const resolveHermesControlSocketPath = Effect.fn(
  "HermesControlSocket.resolveHermesControlSocketPath",
)(function* (
  hermesHome: string,
  expectedUid: number,
): Effect.fn.Return<Option.Option<string>, HermesGatewayError> {
  const resolvedHermesHome = yield* Effect.tryPromise({
    try: () => NodeFSP.realpath(hermesHome),
    catch: (cause) => new ControlFsError({ cause }),
  }).pipe(
    Effect.asSome,
    Effect.catch((error) =>
      isNodeErrno(error.cause, "ENOENT") || isNodeErrno(error.cause, "ENOTDIR")
        ? Effect.succeedNone
        : Effect.fail(
            new HermesGatewayError({
              code: "socket_security",
              detail: `Failed to resolve Hermes home directory '${hermesHome}'.`,
              cause: error.cause,
            }),
          ),
    ),
  );

  if (Option.isNone(resolvedHermesHome)) {
    return Option.none<string>();
  }

  const home = resolvedHermesHome.value;
  const directSocketPath = NodePath.join(home, "gateway.sock");
  const directStatOpt = yield* lstatOptional(directSocketPath);
  if (Option.isSome(directStatOpt)) {
    yield* verifyParentDirectory(home, expectedUid, false);
    const exists = yield* verifySocketFile(directSocketPath, expectedUid);
    if (exists) {
      return Option.some(directSocketPath);
    }
  }

  const pointerPath = NodePath.join(home, "gateway.sock.path");
  const pointerStatOpt = yield* lstatOptional(pointerPath);
  if (Option.isNone(pointerStatOpt)) {
    return Option.none<string>();
  }

  const pointerStat = pointerStatOpt.value;
  if (!pointerStat.isFile()) {
    return yield* new HermesGatewayError({
      code: "socket_security",
      detail: `Hermes socket pointer '${pointerPath}' must be a regular file.`,
    });
  }
  if (pointerStat.uid !== expectedUid) {
    return yield* new HermesGatewayError({
      code: "socket_security",
      detail: `Hermes socket pointer '${pointerPath}' is not owned by the current user.`,
    });
  }
  if ((pointerStat.mode & 0o022) !== 0) {
    return yield* new HermesGatewayError({
      code: "socket_security",
      detail: `Hermes socket pointer '${pointerPath}' must not be writable by group or other users.`,
    });
  }
  if (pointerStat.size > MAX_POINTER_FILE_BYTES) {
    return yield* new HermesGatewayError({
      code: "socket_security",
      detail: `Hermes socket pointer '${pointerPath}' exceeds maximum allowed size.`,
    });
  }

  const rawTarget = yield* Effect.tryPromise({
    try: () => NodeFSP.readFile(pointerPath, "utf8"),
    catch: (cause) =>
      new HermesGatewayError({
        code: "socket_security",
        detail: `Failed to read Hermes socket pointer '${pointerPath}'.`,
        cause,
      }),
  });
  const target = rawTarget.trim();
  if (target.length === 0) {
    return Option.none<string>();
  }
  if (target.includes("\0") || target.includes("\n") || !NodePath.isAbsolute(target)) {
    return yield* new HermesGatewayError({
      code: "socket_security",
      detail: "Hermes socket pointer must contain a single absolute path.",
    });
  }

  const normalizedTarget = NodePath.normalize(target);
  const targetDir = NodePath.dirname(normalizedTarget);
  const expectedDirName = expectedPointerDirectoryName(home);
  if (
    NodePath.basename(normalizedTarget) !== "control.sock" ||
    NodePath.basename(targetDir) !== expectedDirName
  ) {
    return yield* new HermesGatewayError({
      code: "socket_security",
      detail: `Hermes socket pointer target must resolve to '<dir>/${expectedDirName}/control.sock'.`,
    });
  }

  yield* verifyParentDirectory(targetDir, expectedUid, true);
  const exists = yield* verifySocketFile(normalizedTarget, expectedUid);
  if (!exists) {
    return Option.none<string>();
  }
  return Option.some(normalizedTarget);
});

function extractControlErrorDetail(parsed: Record<string, unknown>): string | null {
  if (parsed.error !== undefined && parsed.error !== null && parsed.error !== false) {
    if (typeof parsed.error === "string" && parsed.error.length > 0) {
      return parsed.error;
    }
    if (
      typeof parsed.error === "object" &&
      "message" in parsed.error &&
      typeof (parsed.error as { readonly message?: unknown }).message === "string"
    ) {
      return (parsed.error as { readonly message: string }).message;
    }
    return JSON.stringify(parsed.error);
  }
  if (parsed.ok === false) {
    return typeof parsed.message === "string" && parsed.message.length > 0
      ? parsed.message
      : "Hermes control socket returned ok: false.";
  }
  return null;
}

export const queryControlVerb = Effect.fn("HermesControlSocket.queryControlVerb")(function* <A>(
  socketPath: string,
  verb: HermesGatewayControlVerb,
  params?: Record<string, unknown>,
): Effect.fn.Return<A, HermesGatewayError> {
  const requestEnvelope =
    params !== undefined ? { protocol: 1, verb, params } : { protocol: 1, verb };
  const encoded = yield* encodeJsonString(requestEnvelope).pipe(
    Effect.mapError(
      (cause) =>
        new HermesGatewayError({
          code: "protocol",
          detail: `Failed to serialize Hermes control socket request for '${verb}'.`,
          cause,
        }),
    ),
  );
  const payload = `${encoded}\n`;

  return yield* Effect.callback<A, HermesGatewayError>((resume) => {
    const socket = NodeNet.createConnection(socketPath);
    const chunks: Array<Buffer> = [];
    let totalBytes = 0;
    let settled = false;

    const finish = (effect: Effect.Effect<A, HermesGatewayError>) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      socket.removeAllListeners();
      socket.destroy();
      resume(effect);
    };

    const parseAndFinish = (raw: string) => {
      const trimmed = raw.trim();
      if (trimmed.length === 0) {
        finish(
          Effect.fail(
            new HermesGatewayError({
              code: "protocol",
              detail: `Hermes control socket closed without responding to '${verb}'.`,
            }),
          ),
        );
        return;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch (cause) {
        finish(
          Effect.fail(
            new HermesGatewayError({
              code: "protocol",
              detail: `Hermes control socket returned invalid JSON for '${verb}'.`,
              cause,
            }),
          ),
        );
        return;
      }
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        finish(
          Effect.fail(
            new HermesGatewayError({
              code: "protocol",
              detail: `Hermes control socket returned a non-object response for '${verb}'.`,
            }),
          ),
        );
        return;
      }
      const record = parsed as Record<string, unknown>;
      const errorDetail = extractControlErrorDetail(record);
      if (errorDetail !== null) {
        finish(
          Effect.fail(
            new HermesGatewayError({
              code: "protocol",
              detail: errorDetail,
            }),
          ),
        );
        return;
      }
      finish(Effect.succeed(("result" in record ? record.result : record) as A));
    };

    const timeout = setTimeout(() => {
      finish(
        Effect.fail(
          new HermesGatewayError({
            code: "timeout",
            detail: `Hermes control socket timed out after ${CONTROL_SOCKET_TIMEOUT_MS}ms for '${verb}'.`,
          }),
        ),
      );
    }, CONTROL_SOCKET_TIMEOUT_MS);

    socket.on("connect", () => {
      socket.write(payload);
    });

    socket.on("data", (chunk: Buffer) => {
      if (settled) return;
      totalBytes += chunk.byteLength;
      if (totalBytes > MAX_CONTROL_RESPONSE_BYTES) {
        finish(
          Effect.fail(
            new HermesGatewayError({
              code: "response_too_large",
              detail: `Hermes control socket response exceeded ${MAX_CONTROL_RESPONSE_BYTES} bytes.`,
            }),
          ),
        );
        return;
      }
      chunks.push(chunk);
      const newlineIdx = chunk.indexOf(0x0a);
      if (newlineIdx !== -1) {
        const combined = Buffer.concat(chunks);
        const lineEnd = combined.indexOf(0x0a);
        const line = combined
          .subarray(0, lineEnd === -1 ? combined.byteLength : lineEnd)
          .toString("utf8");
        parseAndFinish(line);
      }
    });

    socket.on("end", () => {
      if (settled) return;
      parseAndFinish(Buffer.concat(chunks).toString("utf8"));
    });

    socket.on("error", (cause) => {
      if (settled) return;
      const offline =
        isNodeErrno(cause, "ENOENT") ||
        isNodeErrno(cause, "ECONNREFUSED") ||
        isNodeErrno(cause, "ECONNRESET") ||
        isNodeErrno(cause, "EPIPE");
      finish(
        Effect.fail(
          new HermesGatewayError({
            code: offline ? "offline" : "protocol",
            detail: offline
              ? `Hermes gateway control socket is unavailable at '${socketPath}'.`
              : `Hermes control socket error during '${verb}'.`,
            cause,
          }),
        ),
      );
    });

    return Effect.sync(() => {
      if (!settled) {
        settled = true;
        clearTimeout(timeout);
        socket.removeAllListeners();
        socket.destroy();
      }
    });
  });
});
