import { useEffect, useReducer, type AnchorHTMLAttributes, type MouseEvent } from "react";

/**
 * Every screen has its own address, so that Back, refresh and a shared link work. This is all the
 * routing the app needs: the address is the state, and `App` picks the screen from it.
 */
const MOVED = "app-moved";

interface State {
  /** The address this one was opened from, inside the app. */
  from?: string;
  /**
   * What is searched for on this screen, or typed for the next one: a name or a phone number. It is never in the
   * address, because the browser keeps addresses in its history, and people share them. Back and refresh do find it.
   */
  find?: string;
  /** Something small for the next screen only, such as a warning about a duplicate. */
  note?: unknown;
}
const state = () => (window.history.state ?? {}) as State;
const here = () => window.location.pathname + window.location.search;

export function navigate(to: string, { replace = false, find, note }: { replace?: boolean; find?: string; note?: unknown } = {}) {
  if (replace) window.history.replaceState({ from: state().from, find, note } satisfies State, "", to);
  else window.history.pushState({ from: here(), find, note } satisfies State, "", to);
  window.dispatchEvent(new Event(MOVED));
}

export function useAddress() {
  const [, look] = useReducer((times: number) => times + 1, 0);
  useEffect(() => {
    window.addEventListener(MOVED, look);
    window.addEventListener("popstate", look);
    return () => {
      window.removeEventListener(MOVED, look);
      window.removeEventListener("popstate", look);
    };
  }, []);
  return { path: window.location.pathname, query: new URLSearchParams(window.location.search), find: state().find ?? "", note: state().note };
}

/** Changes what the screen shows, such as a filter, in the address, and what is searched for. Back then leaves the screen, and not the filter. */
export function setQuery(changes: Record<string, string | null>, find = state().find) {
  const url = new URL(window.location.href);
  for (const [key, value] of Object.entries(changes)) value ? url.searchParams.set(key, value) : url.searchParams.delete(key);
  navigate(url.pathname + url.search, { replace: true, find, note: state().note });
}

type LinkProps = AnchorHTMLAttributes<HTMLAnchorElement> & { to: string; find?: string };

/** With Ctrl, Cmd, Shift or the middle button, the browser opens a new tab as usual. */
const ordinary = (e: MouseEvent) => e.button === 0 && !(e.ctrlKey || e.metaKey || e.shiftKey || e.altKey);

export function Link({ to, find, ...rest }: LinkProps) {
  return (
    <a
      {...rest}
      href={to}
      onClick={(e) => {
        rest.onClick?.(e);
        if (!ordinary(e)) return;
        e.preventDefault();
        navigate(to, { find });
      }}
    />
  );
}

/** Up to the list this screen belongs to. When the person came from that list, it goes back to it as they left it. */
export function BackLink({ to, children }: { to: string; children: string }) {
  return (
    <a
      className="back"
      href={to}
      onClick={(e) => {
        if (!ordinary(e)) return;
        e.preventDefault();
        if (state().from?.split("?")[0] === to.split("?")[0]) window.history.back();
        else navigate(to);
      }}
    >
      <span aria-hidden="true">‹</span> {children}
    </a>
  );
}
