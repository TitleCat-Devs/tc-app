import { useEffect, useEffectEvent, useRef, useState } from "react";

import { useRenderedAppearance } from "../../hooks/useTheme";
import { resolveShortcutCommand } from "../../keybindings";
import { observeResize } from "../../lib/observeResize";
import { cn } from "../../lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { primaryServerKeybindingsAtom } from "../../state/server";
import type { PreparedMailHtml } from "./mailHtml";
import { useMailto } from "./NewMailDialog";

/**
 * Renders a sanitized email in an iframe that cannot run scripts. `allow-same-origin` (safe
 * without `allow-scripts`) lets the reader size the frame to its content and pass the theme's
 * text color to emails that set no colors of their own.
 */
export function MailHtmlFrame({ prepared }: { readonly prepared: PreparedMailHtml }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(0);
  const appearance = useRenderedAppearance();
  const { openMailto, dialog } = useMailto();
  const onLink = useEffectEvent((event: MouseEvent) => {
    const target = event.target as Element | null;
    const href = target?.closest?.("a")?.getAttribute("href");
    if (href && openMailto(href)) event.preventDefault();
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the iframe document, which React does not own
  useEffect(() => {
    const iframe = frame.current;
    if (!iframe) return;
    // A frame whose color scheme differs from its embedder gets an opaque canvas.
    iframe.style.colorScheme = prepared.styled ? "light" : appearance;
    let detach: (() => void) | undefined;
    const attach = () => {
      const document = iframe.contentDocument;
      if (!document?.body) return;
      if (!prepared.styled) document.documentElement.style.color = getComputedStyle(iframe).color;
      detach?.();
      const onClick = (event: MouseEvent) => onLink(event);
      document.addEventListener("click", onClick);
      // Keyboard events do not bubble out of the sandbox. Forward only the page refresh binding.
      const onKeyDown = (event: KeyboardEvent) => {
        if (event.defaultPrevented || event.isComposing) return;
        const command = resolveShortcutCommand(
          event,
          appAtomRegistry.get(primaryServerKeybindingsAtom),
          {
            matchCommand: (candidate) => candidate === "preview.refresh",
            context: { previewFocus: true },
          },
        );
        if (command && !iframe.dispatchEvent(new KeyboardEvent("keydown", event))) {
          event.preventDefault();
        }
      };
      document.addEventListener("keydown", onKeyDown);
      // The root's scrollHeight includes the previous frame height even after a quote closes.
      const body = document.body;
      const measure = () => {
        const bounds = body.getBoundingClientRect();
        const bottom = Number.parseFloat(getComputedStyle(body).marginBottom) || 0;
        setHeight(Math.ceil(bounds.top + Math.max(bounds.height, body.scrollHeight) + bottom));
      };
      measure();
      let queued = 0;
      const stop = observeResize(body, () => {
        cancelAnimationFrame(queued);
        queued = requestAnimationFrame(measure);
      });
      detach = () => {
        document.removeEventListener("click", onClick);
        document.removeEventListener("keydown", onKeyDown);
        stop();
        cancelAnimationFrame(queued);
      };
    };
    iframe.addEventListener("load", attach);
    attach();
    return () => {
      iframe.removeEventListener("load", attach);
      detach?.();
    };
  }, [prepared, appearance]);

  return (
    <>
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
      {dialog}
    </>
  );
}
