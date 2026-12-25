import { useEffect, useState, type AnchorHTMLAttributes, type MouseEvent } from "react";

/**
 * Every screen has its own address, so that Back, refresh and a shared link work. This is all the
 * routing the app needs: the address is the state, and `App` picks the screen from it.
 */
const MOVED = "app-moved";

interface State {
  /** The address this one was opened from, inside the app. */
  from?: string;
  /** Something small for the next screen only, such as a warning about a duplicate. */
  note?: unknown;
}
const state = () => (window.history.state ?? {}) as State;
const here = () => window.location.pathname + window.location.search;

export function navigate(to: string, { replace = false, note }: { replace?: boolean; note?: unknown } = {}) {
  if (replace) window.history.replaceState({ from: state().from, note } satisfies State, "", to);
  else window.history.pushState({ from: here(), note } satisfies State, "", to);
  window.dispatchEvent(new Event(MOVED));
}

export function useAddress() {
  const [address, setAddress] = useState(here);
  useEffect(() => {
    const look = () => setAddress(here());
    window.addEventListener(MOVED, look);
    window.addEventListener("popstate", look);
    return () => {
      window.removeEventListener(MOVED, look);
      window.removeEventListener("popstate", look);
    };
  }, []);
  const url = new URL(address, window.location.origin);
  return { path: url.pathname, query: url.searchParams, note: state().note };
}

/** Changes what the screen shows, such as a filter, in the address. Back then leaves the screen, and not the filter. */
export function setQuery(changes: Record<string, string | null>) {
  const url = new URL(window.location.href);
  for (const [key, value] of Object.entries(changes)) value ? url.searchParams.set(key, value) : url.searchParams.delete(key);
  navigate(url.pathname + url.search, { replace: true, note: state().note });
}

type LinkProps = AnchorHTMLAttributes<HTMLAnchorElement> & { to: string };

/** With Ctrl, Cmd, Shift or the middle button, the browser opens a new tab as usual. */
const ordinary = (e: MouseEvent) => e.button === 0 && !(e.ctrlKey || e.metaKey || e.shiftKey || e.altKey);

export function Link({ to, ...rest }: LinkProps) {
  return (
    <a
      {...rest}
      href={to}
      onClick={(e) => {
        rest.onClick?.(e);
        if (!ordinary(e)) return;
        e.preventDefault();
        navigate(to);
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
