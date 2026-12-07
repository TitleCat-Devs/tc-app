import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";
import { useEffect, useRef, useState } from "react";

import { useOpenLink } from "~/browser/useOpenLink";
import { openPdf } from "~/components/files/pdfDocument";
import { pdfPageOffsets, pdfPageScrollTop, pdfPageWidth } from "~/components/files/pdfLayout";
import PdfViewer from "~/components/files/PdfViewer";
import { cn } from "~/lib/utils";

const THUMB_WIDTH = 96;
const LETTER_RATIO = 11 / 8.5;

/** One page in the rail, painted at thumbnail size the first time it scrolls near view. */
function PageThumbnail({
  document,
  index,
  active,
  onSelect,
}: {
  readonly document: PDFDocumentProxy;
  readonly index: number;
  readonly active: boolean;
  readonly onSelect: (index: number) => void;
}) {
  const [ratio, setRatio] = useState<number | null>(null);
  const paint = (canvas: HTMLCanvasElement | null) => {
    if (canvas === null) return;
    let cancelled = false;
    let page: PDFPageProxy | undefined;
    let task: ReturnType<PDFPageProxy["render"]> | undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        void document
          .getPage(index + 1)
          .then((loaded) => {
            page = loaded;
            if (cancelled) return;
            const natural = loaded.getViewport({ scale: 1 });
            const viewport = loaded.getViewport({
              scale: (THUMB_WIDTH * Math.min(2, window.devicePixelRatio || 1)) / natural.width,
            });
            canvas.width = Math.ceil(viewport.width);
            canvas.height = Math.ceil(viewport.height);
            setRatio(natural.height / natural.width);
            task = loaded.render({ canvas, viewport, background: "white" });
            return task.promise;
          })
          .catch(() => undefined);
      },
      { rootMargin: "400px 0px" },
    );
    observer.observe(canvas);
    return () => {
      cancelled = true;
      observer.disconnect();
      task?.cancel();
      page?.cleanup();
    };
  };
  return (
    <button
      type="button"
      data-page={index}
      aria-label={`Page ${index + 1}`}
      aria-current={active ? "page" : undefined}
      onClick={() => onSelect(index)}
      className="group/page flex cursor-pointer flex-col items-center gap-1.5 outline-none"
    >
      <span
        className={cn(
          "block w-full rounded-md p-1 transition-colors group-hover/page:bg-white/15 group-focus-visible/page:ring-2 group-focus-visible/page:ring-ring group-focus-visible/page:ring-inset",
          active && "bg-primary group-hover/page:bg-primary",
        )}
      >
        <canvas
          ref={paint}
          className="block w-full rounded-sm bg-white"
          style={{ aspectRatio: `1 / ${ratio ?? LETTER_RATIO}` }}
        />
      </span>
      <span className={cn("text-xs tabular-nums", active ? "text-white" : "text-white/60")}>
        {index + 1}
      </span>
    </button>
  );
}

/**
 * Upstream's PDF viewer with Slack's page rail on the left. The rail opens its own small pdf.js
 * document and jumps the viewer by scrolling its page region, which lays pages out with
 * `pdfLayout`'s offsets.
 */
export default function PdfPagesViewer({
  url,
  blob,
  title,
}: {
  readonly url: string;
  readonly blob: Blob;
  readonly title: string;
}) {
  const [document, setDocument] = useState<PDFDocumentProxy | null>(null);
  const [current, setCurrent] = useState(0);
  const zoom = useRef<number | null>(null);
  const stage = useRef<HTMLDivElement>(null);
  const rail = useRef<HTMLElement>(null);
  const openLink = useOpenLink(undefined);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the rail owns a pdf.js document, destroyed when the file changes or the viewer closes
  useEffect(() => {
    let cancelled = false;
    let task: ReturnType<typeof openPdf> | undefined;
    void blob
      .arrayBuffer()
      .then((bytes) => {
        if (cancelled) return null;
        task = openPdf(bytes);
        return task.promise;
      })
      .then((loaded) => {
        if (!cancelled && loaded) setDocument(loaded);
      })
      // A PDF the rail can't open (one behind a password, say) is still read in the viewer.
      .catch(() => undefined);
    return () => {
      cancelled = true;
      setDocument(null);
      void task?.destroy();
    };
  }, [blob]);

  const showPage = async (index: number) => {
    const region = stage.current?.querySelector<HTMLElement>('[role="region"]');
    if (document === null || !region) return;
    const sizes = await Promise.all(
      Array.from({ length: index + 1 }, async (_, page) =>
        (await document.getPage(page + 1)).getViewport({ scale: 1 }),
      ),
    );
    const { width } = pdfPageWidth(region.clientWidth, sizes[0]!.width, zoom.current);
    const offsets = pdfPageOffsets(
      sizes.map((size) => size.height / size.width),
      width,
    );
    region.scrollTo({ top: pdfPageScrollTop(offsets, index) });
    region.focus({ preventScroll: true });
  };

  return (
    <div ref={stage} className="flex min-h-0 flex-1">
      {document !== null && document.numPages > 1 ? (
        <nav
          ref={rail}
          aria-label="Pages"
          className="flex w-36 shrink-0 flex-col gap-4 overflow-y-auto px-5 py-4 max-md:hidden"
        >
          {Array.from({ length: document.numPages }, (_, index) => (
            <PageThumbnail
              key={index}
              document={document}
              index={index}
              active={index === current}
              onSelect={(page) => void showPage(page)}
            />
          ))}
        </nav>
      ) : null}
      <div className="flex min-w-0 flex-1 flex-col">
        <PdfViewer
          src={url}
          title={title}
          isLocalFile
          onViewChange={(view) => {
            zoom.current = view.zoom;
            if (view.page === current) return;
            setCurrent(view.page);
            rail.current
              ?.querySelector(`[data-page="${view.page}"]`)
              ?.scrollIntoView({ block: "nearest" });
          }}
          onOpenLink={(href, event) => {
            void openLink(href, { event }).catch((cause: unknown) => console.error(cause));
          }}
        />
      </div>
    </div>
  );
}
