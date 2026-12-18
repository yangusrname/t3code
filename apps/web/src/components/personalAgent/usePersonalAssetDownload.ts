import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { AssetResource, EnvironmentId } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { useState } from "react";

import { resolveAssetUrl } from "~/assets/assetUrls";
import { assetEnvironment } from "~/state/assets";
import { readPreparedConnection } from "~/state/session";
import { useAtomQueryRunner } from "~/state/use-atom-query-runner";
import { downloadMedia } from "../media/mediaContent";
import { toastManager } from "../ui/toast";

export function usePersonalAssetDownload(environmentId: EnvironmentId | null) {
  const gt = useGT();
  const m = useMessages();
  const [downloadingKey, setDownloadingKey] = useState<string | null>(null);
  const createUrl = useAtomQueryRunner(assetEnvironment.createUrl, {
    reportFailure: false,
    refresh: true,
  });

  const download = async (resource: AssetResource, fileName: string, key = fileName) => {
    if (environmentId === null || downloadingKey !== null) return false;
    const httpBaseUrl = readPreparedConnection(environmentId)?.httpBaseUrl;
    if (!httpBaseUrl) {
      toastManager.add({
        type: "error",
        title: gt`Could not download file`,
        description: gt`Reconnect to the environment and try again.`,
      });
      return false;
    }

    setDownloadingKey(key);
    const result = await createUrl({
      environmentId,
      input: { resource },
    });
    if (result._tag === "Failure") {
      setDownloadingKey(null);
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not download file`,
        description: thrownErrorMessage(error, m) ?? gt`Please try again.`,
      });
      return false;
    }

    const url = resolveAssetUrl(httpBaseUrl, result.value.relativeUrl);
    if (!url) {
      setDownloadingKey(null);
      toastManager.add({
        type: "error",
        title: gt`Could not download file`,
        description: gt`The environment returned an invalid asset URL.`,
      });
      return false;
    }

    const ok = await downloadMedia(url, fileName).then(
      () => true,
      (cause: unknown) => {
        toastManager.add({
          type: "error",
          title: gt`Could not download file`,
          description: thrownErrorMessage(cause, m) ?? gt`Please try again.`,
        });
        return false;
      },
    );
    setDownloadingKey(null);
    return ok;
  };

  return {
    downloadingKey,
    download,
  };
}
