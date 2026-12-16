import { GUEST_RENDER_ROUTE, GUEST_SHARE_PARAM } from "@t3tools/contracts";
import {
  type HtmlRenderReference,
  HTML_RENDER_COLUMN_WIDTH,
  HTML_RENDER_CONTAIN_SCROLL_FRAGMENT,
  htmlRenderFrameHeight,
  htmlRenderResult,
  htmlRenderThemeFragment,
  htmlRenderThemeMessage,
  readHtmlRenderContentHeight,
  readHtmlRenderLinkRequest,
} from "@t3tools/shared/htmlRender";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { useHtmlRenderTheme } from "~/hooks/useHtmlRenderTheme";
import { observeResize } from "~/lib/observeResize";
import { chromeThreadPreviewHtml, isChromeSidePanel } from "~/panther/chrome-extension/runtime";

/**
 * A visual the agent published, as the guest sees it. The server sends it with a sandbox CSP and
 * the frame is sandboxed too, so the page runs scripts in an opaque origin. It can size itself
 * and ask to open a web link; it cannot reach the guest's session.
 */
export function GuestHtmlRender(
  props: {
    readonly reference: HtmlRenderReference;
  } & ({ readonly itemId: string; readonly shareId: string } | { readonly document: string }),
) {
  const { reference } = props;
  // Panther: an authenticated read supplies the document directly, without a guest cookie.
  const embedded = "document" in props;
  const chromeDocument = embedded && isChromeSidePanel() ? props.document : undefined;
  const [preview, setPreview] = useState({ document: chromeDocument, revision: 0 });
  if (preview.document !== chromeDocument) {
    setPreview({ document: chromeDocument, revision: preview.revision + 1 });
  }
  const theme = useHtmlRenderTheme();
  const boxRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const deliveredPreview = useRef<HTMLIFrameElement>(null);
  const [width, setWidth] = useState(HTML_RENDER_COLUMN_WIDTH);
  const [contentHeight, setContentHeight] = useState<number>();
  // The theme rides in the fragment for the first paint; later changes are posted. The page sits
  // inline among the shared messages, so its scrollIntoView calls are contained.
  const [src] = useState(() =>
    "document" in props
      ? undefined
      : `${GUEST_RENDER_ROUTE}?${GUEST_SHARE_PARAM}=${encodeURIComponent(props.shareId)}&item=${encodeURIComponent(props.itemId)}${htmlRenderThemeFragment(theme)}${HTML_RENDER_CONTAIN_SCROLL_FRAGMENT}`,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the frame box and follows its width with a ResizeObserver before paint
  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    setWidth(box.clientWidth);
    return observeResize(box, ([entry]) => {
      if (entry) setWidth(entry.contentRect.width);
    });
  }, []);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- posts theme changes to the iframe's window
  useEffect(() => {
    frameRef.current?.contentWindow?.postMessage(htmlRenderThemeMessage(theme), "*");
  }, [theme]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window message listener for the iframe's height reports and link requests
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const frame = frameRef.current;
      if (frame === null || event.source !== frame.contentWindow) return;
      const height = readHtmlRenderContentHeight(event.data);
      if (height !== undefined) {
        setContentHeight(height);
        return;
      }
      if (embedded) return;
      // Only while the reader is using this frame, so a page cannot open links on its own.
      const link = readHtmlRenderLinkRequest(event.data);
      if (
        link === undefined ||
        document.activeElement !== frame ||
        navigator.userActivation?.isActive === false
      ) {
        return;
      }
      window.open(link.url, "_blank", "noopener,noreferrer");
      frame.contentWindow?.postMessage(htmlRenderResult(link.id), "*");
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [embedded]);

  return (
    <div
      ref={boxRef}
      style={{
        height: htmlRenderFrameHeight(reference, width, contentHeight),
      }}
    >
      <iframe
        key={preview.revision}
        ref={frameRef}
        src={chromeDocument === undefined ? src : `/${chromeThreadPreviewHtml}`}
        srcDoc={embedded && chromeDocument === undefined ? props.document : undefined}
        onLoad={
          embedded
            ? ({ currentTarget }) => {
                const frame = currentTarget.contentWindow;
                if (!frame) return;
                if (chromeDocument !== undefined && deliveredPreview.current !== currentTarget) {
                  deliveredPreview.current = currentTarget;
                  frame.postMessage(chromeDocument, "*");
                }
                frame.postMessage(htmlRenderThemeMessage(theme), "*");
              }
            : undefined
        }
        referrerPolicy={embedded ? "no-referrer" : undefined}
        title={reference.title}
        sandbox={
          embedded ? "allow-scripts" : "allow-scripts allow-forms allow-popups allow-downloads"
        }
        className="block size-full rounded-lg border border-border"
      />
    </div>
  );
}
