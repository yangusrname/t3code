import type { ConnectionCatalogEntry } from "@t3tools/client-runtime/connection";

type RelayTokenReader = () => Promise<string | null>;

/** No-op in the cleanroom build without native Clerk / T3 Connect. */
export function restoreRelaySession(_entries: Iterable<ConnectionCatalogEntry>): void {}

/** No-op in the cleanroom build without native Clerk / T3 Connect. */
export function rememberRelayAccount(_accountId: string, _read: RelayTokenReader): void {}

/** No-op in the cleanroom build without native Clerk / T3 Connect. */
export function forgetRelayAccount(): void {}
