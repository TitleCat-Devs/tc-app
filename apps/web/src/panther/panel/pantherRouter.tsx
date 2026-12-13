import type { ScopedThreadRef } from "@t3tools/contracts";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import {
  createContext,
  use,
  type AnchorHTMLAttributes,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";

import type { ComposerThreadTarget } from "../../composerDraftStore";
import type { ItemRef } from "../links/itemRef";
import type { WorkObject } from "../objects/workObject";
import type { PantherSectionId } from "./pantherSurface";
import { parsePantherHref } from "./pantherSurface";

interface WorkspaceTab {
  readonly environmentId?: ScopedThreadRef["environmentId"];
  readonly surfaceId: string;
  readonly section: PantherSectionId;
  readonly href: string;
  readonly active: boolean;
  /** Navigates within the right panel (updates this tab in place or opens/focuses another Panther tab). */
  readonly navigateHref: (href: string) => void;
  /** Updates the right-panel tab's title (e.g. "TIT-36545" or email subject). */
  readonly setTitle: (title: string | undefined) => void;
}

export interface PantherPanelHost extends WorkspaceTab {
  readonly threadRef: ScopedThreadRef;
  readonly composerDraftTarget: ComposerThreadTarget;
  /** Attaches work items as inline `panther-item` chips in the left thread's composer for review. */
  readonly attachToThread: (input: {
    readonly objects: ReadonlyArray<WorkObject>;
    readonly links?: ReadonlyArray<ItemRef> | undefined;
  }) => void;
}

export type PantherWorkspaceHost =
  | PantherPanelHost
  | (WorkspaceTab & { readonly threadRef: null; readonly composerDraftTarget: null });

export const PantherPanelHostContext = createContext<PantherWorkspaceHost | null>(null);

export function usePantherPanelHost(): PantherWorkspaceHost | null {
  return use(PantherPanelHostContext);
}

/** Builds a concrete app href from a TanStack-style route template, params, and search object. */
function buildPantherHref(
  to: string,
  params?: Readonly<Record<string, string | undefined>>,
  search?: Readonly<Record<string, unknown>>,
): string {
  let pathname = to;
  if (params) {
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined) {
        pathname = pathname.replace(`$${key}`, encodeURIComponent(value));
      }
    }
  }
  pathname = pathname.replace(/\/+$/, "") || "/";
  if (!search) return pathname;
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(search)) {
    if (value === undefined || value === null || value === "") continue;
    query.set(key, String(value));
  }
  const serialized = query.toString();
  return serialized ? `${pathname}?${serialized}` : pathname;
}

export function parseHrefParts(href: string): {
  readonly pathname: string;
  readonly searchParams: URLSearchParams;
  readonly href: string;
} {
  const parsed = new URL(href, "http://panther.local");
  const pathname = parsed.pathname.replace(/\/+$/, "") || "/";
  return { pathname, searchParams: parsed.searchParams, href: `${pathname}${parsed.search}` };
}

/**
 * Current Panther location: reads the embedded right-panel tab's href when rendered inside a
 * thread panel, or the browser router location when rendered full-page.
 */
export function usePantherLocation(): {
  readonly pathname: string;
  readonly searchParams: URLSearchParams;
  readonly href: string;
} {
  const host = usePantherPanelHost();
  const routeHref = useLocation({ select: (location) => location.href });
  return parseHrefParts(host ? host.href : routeHref);
}

/** Extracts the path segment right after `prefix` in both full-page and right-panel modes. */
export function usePantherPathParam(prefix: string): string {
  const { pathname } = usePantherLocation();
  if (!pathname.startsWith(prefix)) return "";
  const rest = pathname.slice(prefix.length).split("/")[0] ?? "";
  try {
    return decodeURIComponent(rest);
  } catch {
    return rest;
  }
}

/**
 * Navigates Panther paths in-panel when embedded in a thread's right panel, and falls back to
 * TanStack Router for full-page mode or non-Panther destinations (e.g. threads, Settings).
 */
export function usePantherNavigate() {
  const host = usePantherPanelHost();
  const navigate = useNavigate();

  return (options: {
    readonly to?: string;
    readonly href?: string;
    readonly params?: Readonly<Record<string, string | undefined>>;
    readonly search?: Readonly<Record<string, unknown>>;
    readonly replace?: boolean;
  }) => {
    const targetHref =
      options.href ??
      (options.to !== undefined
        ? buildPantherHref(options.to, options.params, options.search)
        : "");
    if (host && targetHref && parsePantherHref(targetHref) !== null) {
      host.navigateHref(targetHref);
      return Promise.resolve();
    }
    if (options.href !== undefined) {
      return navigate({ href: options.href, ...(options.replace ? { replace: true } : {}) });
    }
    return navigate({
      href: targetHref,
      ...(options.replace ? { replace: true } : {}),
    });
  };
}

export interface PantherLinkProps extends Omit<
  AnchorHTMLAttributes<HTMLAnchorElement>,
  "href" | "children"
> {
  readonly to: string;
  readonly params?: Readonly<Record<string, string | undefined>>;
  readonly search?: Readonly<Record<string, unknown>>;
  readonly children?: ReactNode;
}

/**
 * Drop-in link for Panther pages: stays inside the right-panel tab when embedded beside a thread,
 * and renders a regular TanStack `<Link>` in full-page mode.
 */
export function PantherLink({ to, params, search, onClick, children, ...rest }: PantherLinkProps) {
  const host = usePantherPanelHost();
  const href = buildPantherHref(to, params, search);

  if (host && parsePantherHref(href) !== null) {
    const handleClick = (event: ReactMouseEvent<HTMLAnchorElement>) => {
      onClick?.(event);
      if (
        event.defaultPrevented ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey ||
        event.button !== 0
      ) {
        return;
      }
      event.preventDefault();
      host.navigateHref(href);
    };
    return (
      <a href={href} onClick={handleClick} {...rest}>
        {children}
      </a>
    );
  }

  return (
    <Link
      to={to as never}
      params={params as never}
      search={search as never}
      onClick={onClick as never}
      {...(rest as Record<string, unknown>)}
    >
      {children}
    </Link>
  );
}
