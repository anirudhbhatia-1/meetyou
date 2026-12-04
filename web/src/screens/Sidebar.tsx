import { Icon, type IconName } from '@meetyou/ui';
import { useCallback, useRef, useState, type ReactNode } from 'react';

import { href, type Route } from '../lib/router.ts';
import { WordmarkText } from './Wordmark.tsx';

const ITEMS: { screen: Route['screen']; label: string; icon: IconName; to: Route }[] = [
  { screen: 'home', label: 'Home', icon: 'house', to: { screen: 'home' } },
  { screen: 'meetings', label: 'Meetings', icon: 'align-left', to: { screen: 'meetings' } },
  { screen: 'actions', label: 'Action items', icon: 'square-check', to: { screen: 'actions' } },
  { screen: 'settings', label: 'Settings', icon: 'settings', to: { screen: 'settings' } },
];

export const NAV_KEY = 'minutes.nav';
const NAV_ID = 'app-nav';

function readNavOpen(): boolean {
  try {
    return localStorage.getItem(NAV_KEY) !== 'closed';
  } catch {
    return true; // Storage blocked: the sidebar simply starts open.
  }
}

/**
 * Wide screens can hide the sidebar to give the page the full width (DESIGN §3). The choice is a
 * per-browser convenience kept in localStorage, like the theme. Narrow layouts ignore it: there
 * the sections are a top bar or a bottom tab bar and are always shown.
 */
export function useNavOpen() {
  const [open, setOpen] = useState(readNavOpen);
  // Focus follows the toggle to its counterpart, which only exists after the re-render.
  const moveFocus = useRef(false);
  const toggle = useCallback(() => {
    moveFocus.current = true;
    setOpen((was) => {
      try {
        localStorage.setItem(NAV_KEY, was ? 'closed' : 'open');
      } catch {
        // Private mode: the choice lasts for this page only.
      }
      return !was;
    });
  }, []);
  const focusRef = useCallback((el: HTMLButtonElement | null) => {
    if (el !== null && moveFocus.current) {
      moveFocus.current = false;
      el.focus();
    }
  }, []);
  return { open, toggle, focusRef };
}

export function NavToggle({
  open,
  onToggle,
  focusRef,
}: {
  open: boolean;
  onToggle: () => void;
  focusRef: (el: HTMLButtonElement | null) => void;
}) {
  return (
    <button
      ref={focusRef}
      type="button"
      className="nav-toggle"
      aria-controls={NAV_ID}
      aria-expanded={open}
      aria-label={open ? 'Hide sidebar' : 'Show sidebar'}
      title={open ? 'Hide sidebar' : 'Show sidebar'}
      onClick={onToggle}
    >
      <Icon name="menu" size={20} />
    </button>
  );
}

/** DESIGN §3: 248 px sidebar; Meeting detail highlights Meetings. */
export function Sidebar({
  route,
  openActions,
  toggle,
}: {
  route: Route;
  openActions: number | null;
  /** The hide button, shown on wide screens only. */
  toggle?: ReactNode;
}) {
  const current = route.screen === 'detail' ? 'meetings' : route.screen;
  return (
    <nav className="sidebar" id={NAV_ID} aria-label="Main">
      <div className="sidebar-head">
        {toggle}
        <a className="wordmark" href={href({ screen: 'home' })}>
          <WordmarkText />
        </a>
      </div>
      <ul>
        {ITEMS.map((item) => (
          <li key={item.screen}>
            <a
              href={href(item.to)}
              className={`nav-item ${current === item.screen ? 'nav-on' : ''}`}
              aria-current={current === item.screen ? 'page' : undefined}
            >
              <Icon name={item.icon} size={18} />
              <span>{item.label}</span>
              {item.screen === 'actions' && openActions !== null && openActions > 0 && (
                // aria-label on a plain span is ignored; the hidden word makes it "4 open".
                <span className="nav-count">
                  {openActions}
                  <span className="visually-hidden"> open</span>
                </span>
              )}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
