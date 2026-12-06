import { useEffect, useRef, useState } from "react";

import { useRenderedAppearance } from "../../hooks/useTheme";
import { observeResize } from "../../lib/observeResize";
import { cn } from "../../lib/utils";
import type { PreparedMailHtml } from "./mailHtml";

/**
 * Renders a sanitized email in an iframe that cannot run scripts. `allow-same-origin` (safe
 * without `allow-scripts`) lets the reader size the frame to its content and pass the theme's
 * text color to emails that set no colors of their own.
 */
export function MailHtmlFrame({ prepared }: { readonly prepared: PreparedMailHtml }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(0);
  const appearance = useRenderedAppearance();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the iframe document, which React does not own
  useEffect(() => {
    const iframe = frame.current;
    if (!iframe) return;
    // A frame whose color scheme differs from its embedder gets an opaque canvas.
    iframe.style.colorScheme = prepared.styled ? "light" : appearance;
    let unobserve: (() => void) | undefined;
    const attach = () => {
      const document = iframe.contentDocument;
      if (!document?.body) return;
      if (!prepared.styled) document.documentElement.style.color = getComputedStyle(iframe).color;
      unobserve?.();
      setHeight(document.documentElement.scrollHeight);
      unobserve = observeResize(document.body, () =>
        setHeight(document.documentElement.scrollHeight),
      );
    };
    iframe.addEventListener("load", attach);
    attach();
    return () => {
      iframe.removeEventListener("load", attach);
      unobserve?.();
    };
  }, [prepared, appearance]);

  return (
    <iframe
      ref={frame}
      title="Message body"
      sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
      srcDoc={prepared.srcDoc}
      referrerPolicy="no-referrer"
      className={cn(
        "block w-full border-0",
        prepared.styled && "rounded-lg bg-white",
        height === 0 && "h-24",
      )}
      style={height > 0 ? { height } : undefined}
    />
  );
}
