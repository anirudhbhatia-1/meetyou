import { Icon, type IconName } from '@meetyou/ui';
import { useCallback, useState, type ReactNode } from 'react';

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
 * Wide screens can fold the sidebar into a narrow icon rail to give the page more width
 * (DESIGN §3). The choice is a per-browser convenience kept in localStorage, like the theme.
 * Narrow layouts ignore it: there the sections are a top bar or a bottom tab bar with labels.
 */
export function useNavOpen() {
  const [open, setOpen] = useState(readNavOpen);
  const toggle = useCallback(() => {
    setOpen((was) => {
      try {
        localStorage.setItem(NAV_KEY, was ? 'closed' : 'open');
      } catch {
        // Private mode: the choice lasts for this page only.
      }
      return !was;
    });
  }, []);
  return { open, toggle };
}

export function NavToggle({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const label = open ? 'Close sidebar' : 'Open sidebar';
  return (
    <button
      type="button"
      className="nav-toggle"
      aria-controls={NAV_ID}
      aria-expanded={open}
      aria-label={label}
      onClick={onToggle}
    >
      <Icon name={open ? 'panel-left-close' : 'panel-left-open'} size={20} />
      {/* Visible tip; the button's name comes from aria-label. */}
      <span className="nav-tip" aria-hidden="true">
        {label}
      </span>
    </button>
  );
}

/**
 * DESIGN §3: 248 px sidebar, or a 72 px icon rail when closed (labels then show as a tip on
 * hover and focus, and stay the links' accessible names). The toggle follows the wordmark: at the
 * right of the head when open; over the logo when closed, shown on hover or focus. Meeting
 * detail highlights Meetings.
 */
export function Sidebar({
  route,
  openActions,
  toggle,
}: {
  route: Route;
  openActions: number | null;
  /** The open/close button, shown on wide screens only. */
  toggle?: ReactNode;
}) {
  const current = route.screen === 'detail' ? 'meetings' : route.screen;
  return (
    <nav className="sidebar" id={NAV_ID} aria-label="Main">
      <div className="sidebar-head">
        <a className="wordmark" href={href({ screen: 'home' })}>
          <WordmarkText />
        </a>
        {toggle}
      </div>
      <ul>
        {ITEMS.map((item) => (
          <li key={item.screen} className={item.screen === 'settings' ? 'nav-end' : undefined}>
            <a
              href={href(item.to)}
              className={`nav-item ${current === item.screen ? 'nav-on' : ''}`}
              aria-current={current === item.screen ? 'page' : undefined}
            >
              <Icon name={item.icon} size={18} />
              <span className="nav-label">{item.label}</span>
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
