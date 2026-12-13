import { useEffect, useState } from "react";

import type { ChatMessage } from "../../types";
import type { TeamReader } from "./readLiveThread";

const empty: ReadonlyMap<string, string> = new Map();

// The timeline virtualizes old rows. Only fetch images in rows it actually mounts.
export function useTeamImageUrls(
  reader: TeamReader | undefined,
  attachments: ChatMessage["attachments"],
) {
  const sources =
    reader && attachments?.length
      ? JSON.stringify(
          attachments.flatMap((file) =>
            file.type === "image" || /^image\/(?:png|jpeg|gif|webp|avif|bmp)$/i.test(file.mimeType)
              ? [[file.id, file.mimeType, file.sizeBytes]]
              : [],
          ),
        )
      : null;
  const [images, setImages] = useState<{
    reader: TeamReader;
    sources: string;
    urls: ReadonlyMap<string, string>;
  }>();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- each mounted image owns a URL only during the thread read
  useEffect(() => {
    if (!reader || !sources || sources === "[]") return;
    const controller = new AbortController();
    const urls = new Map<string, string>();
    for (const [id, mime, size] of JSON.parse(sources) as [string, string, number][]) {
      void reader
        .attachment(id, controller.signal)
        .then((blob) => {
          if (controller.signal.aborted || blob.size !== size) return;
          urls.set(id, URL.createObjectURL(blob.slice(0, blob.size, mime)));
          setImages({ reader, sources, urls: new Map(urls) });
        })
        .catch(() => undefined);
    }
    return () => {
      controller.abort();
      for (const url of urls.values()) URL.revokeObjectURL(url);
    };
  }, [reader, sources]);
  return images && reader === images.reader && images.sources === sources ? images.urls : empty;
}
