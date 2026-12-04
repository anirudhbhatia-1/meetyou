import { Banner, Button, Icon, type IconName } from '@meetyou/ui';
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';

import { href, type Route } from '../lib/router.ts';
import { GoogleMark } from './SignIn.tsx';
import { PRODUCT_NAME, WordmarkText } from './Wordmark.tsx';
import './landing.css';

/** Set when the extension has a published Chrome Web Store listing. */
export const CHROME_STORE_URL: string | null = null;

export type LandingProps =
  | { signedIn: true }
  | {
      signedIn: false;
      busy: boolean;
      failed: boolean;
      onSignIn: (returnTo: string) => void;
    };

const SECTIONS = [
  ['lp-sample', 'Sample notes'],
  ['lp-how', 'How it works'],
  ['lp-privacy', 'Privacy'],
  ['lp-faq', 'FAQ'],
] as const;

/** The header's Features menu: each item scrolls to the part of the page that shows it. */
const FEATURES: { section: string; title: string; text: string; icon: IconName }[] = [
  {
    section: 'lp-sample',
    title: 'Notes with sources',
    text: 'Follow citations back to the transcript.',
    icon: 'square-check',
  },
  {
    section: 'lp-how',
    title: 'Live transcript',
    text: 'English, Hindi and Hinglish, as people speak.',
    icon: 'mic',
  },
  {
    section: 'lp-how',
    title: 'Your notes lead',
    text: 'Jot a few words and the summary follows them.',
    icon: 'pencil',
  },
  {
    section: 'lp-privacy',
    title: 'Your recordings',
    text: 'Choose how long to keep audio and video.',
    icon: 'shield',
  },
];

/** Short, factual answers to what people ask before recording a work call. */
const FAQ = [
  {
    q: 'Does anything join my call?',
    a: 'The Chrome extension records from your microphone and Meet tab without sending a bot to the call.',
  },
  {
    q: 'Do others in the call need to agree?',
    a: 'Yes. Zeno doesn’t post a notice in the call, so tell everyone and get their agreement before you press Start.',
  },
  {
    q: 'Who can see my recordings?',
    a: 'Sign in with your Google account to access your own recordings in the library. You can export or delete meetings there.',
  },
  {
    q: 'Does it work for Hindi and Hinglish?',
    a: 'Yes. Zeno supports English, Hindi and Hinglish, including switching languages mid-sentence.',
  },
  {
    q: 'Is it free?',
    a: 'Yes, while Zeno is being tested.',
  },
] as const;

const SAMPLE_NOTES = [
  {
    label: 'Decision',
    note: 'Move the rollout to next sprint.',
    time: '04:12',
    speaker: 'Maya',
    quote: 'Rollout next sprint mein rakhte hain, so we have time for QA.',
  },
  {
    label: 'Action item',
    note: 'Kabir will share the QA checklist by Thursday.',
    time: '04:28',
    speaker: 'Kabir',
    quote: 'QA checklist main Thursday tak share kar dunga.',
  },
] as const;

function scrollToSection(id: string) {
  // The app uses the URL hash for routing, so section navigation keeps it intact.
  const section = document.getElementById(id);
  section?.focus({ preventScroll: true });
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  section?.scrollIntoView({ behavior: reduceMotion ? 'instant' : 'smooth' });
}

function GoLink({ auth, to, children }: { auth: LandingProps; to: Route; children: ReactNode }) {
  const target = href(to);
  const onClick = auth.signedIn
    ? undefined
    : (e: MouseEvent<HTMLAnchorElement>) => {
        e.preventDefault();
        if (!auth.busy) auth.onSignIn(target);
      };
  return (
    <a className="lp-go" href={target} onClick={onClick}>
      {children}
    </a>
  );
}

function accountAction(props: LandingProps, size: 'md' | 'lg') {
  const className = size === 'lg' ? 'btn btn-primary btn-lg' : 'btn btn-primary btn-md';
  if (props.signedIn) {
    return (
      <a className={className} href={href({ screen: 'home' })}>
        Open your library
      </a>
    );
  }
  return (
    <Button
      variant="primary"
      size={size}
      disabled={props.busy}
      onClick={() => props.onSignIn(href({ screen: 'home' }))}
    >
      <GoogleMark /> {props.busy ? 'Signing in…' : 'Sign in with Google'}
    </Button>
  );
}

/**
 * Disclosure menu (not an ARIA menu): opens on hover with a mouse, and on click, Enter or Space;
 * Esc, a click outside or moving focus away closes it.
 */
function FeaturesMenu({ auth }: { auth: LandingProps }) {
  const [openedBy, setOpenedBy] = useState<'hover' | 'activation' | null>(null);
  const open = openedBy !== null;
  const item = useRef<HTMLLIElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const closeTimer = useRef<number | undefined>(undefined);
  const cancelClose = () => window.clearTimeout(closeTimer.current);
  useEffect(() => cancelClose, []);
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      if (!item.current?.contains(e.target as Node)) setOpenedBy(null);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);

  const go = (section: string) => {
    setOpenedBy(null);
    scrollToSection(section);
  };

  return (
    <li
      ref={item}
      className="lp-menu-item"
      onPointerEnter={(e) => {
        if (e.pointerType !== 'mouse') return;
        cancelClose();
        setOpenedBy((current) => current ?? 'hover');
      }}
      onPointerLeave={(e) => {
        if (e.pointerType !== 'mouse') return;
        closeTimer.current = window.setTimeout(
          () => setOpenedBy((current) => (current === 'hover' ? null : current)),
          160,
        );
      }}
      onFocusCapture={(e) => {
        if (!button.current?.contains(e.target)) {
          setOpenedBy((current) => (current === 'hover' ? 'activation' : current));
        }
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open) {
          setOpenedBy(null);
          button.current?.focus();
        }
      }}
      onBlur={(e) => {
        if (!item.current?.contains(e.relatedTarget as Node | null)) setOpenedBy(null);
      }}
    >
      <button
        ref={button}
        type="button"
        className="lp-menu-button"
        aria-expanded={open}
        aria-controls="lp-features"
        onClick={(e) => {
          // A pointer click can pin the disclosure it just opened by hovering.
          const pointerClick = e.detail > 0;
          setOpenedBy((current) =>
            current === null || (current === 'hover' && pointerClick) ? 'activation' : null,
          );
        }}
      >
        Features <Icon name="chevron-down" size={14} />
      </button>
      <div id="lp-features" className="lp-menu" hidden={!open}>
        <ul className="lp-menu-list">
          {FEATURES.map((feature) => (
            <li key={feature.title}>
              <button type="button" onClick={() => go(feature.section)}>
                <span className="lp-menu-tile" aria-hidden="true">
                  <Icon name={feature.icon} size={18} />
                </span>
                <span className="lp-menu-text">
                  <span className="lp-menu-title">{feature.title}</span>
                  <span className="lp-menu-desc">{feature.text}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
        <div className="lp-menu-feature">
          <div className="lp-menu-art" aria-hidden="true">
            <p className="lp-menu-q">What did we decide about the rollout?</p>
            <p className="lp-menu-a">
              Move it to next sprint, so there&rsquo;s time for QA.{' '}
              <span className="lp-menu-cite num">04:12</span>
            </p>
          </div>
          <p className="lp-menu-feature-title">
            Ask this meeting <span className="lp-menu-new">New</span>
          </p>
          <p className="lp-menu-desc">
            Choose a meeting in your library and open Ask for answers linked to the transcript.
          </p>
          <GoLink auth={auth} to={{ screen: 'meetings' }}>
            Open your meetings <Icon name="chevron-right" size={14} />
          </GoLink>
        </div>
      </div>
    </li>
  );
}

function SampleNotes() {
  const [source, setSource] = useState<(typeof SAMPLE_NOTES)[number]>(SAMPLE_NOTES[0]);

  return (
    <section className="lp-sample" aria-labelledby="lp-sample" aria-describedby="lp-sample-help">
      <header className="lp-sample-head">
        <p className="lp-kicker">Sample meeting</p>
        <h2 id="lp-sample" tabIndex={-1}>
          Launch planning
        </h2>
        <p id="lp-sample-help" className="lp-muted">
          Said in Hinglish, noted in English. Pick a timestamp.
        </p>
      </header>
      <ul className="lp-notes">
        {SAMPLE_NOTES.map((item) => (
          <li key={item.time}>
            <div>
              <h3>{item.label}</h3>
              <p>{item.note}</p>
            </div>
            <button
              type="button"
              className="lp-citation num"
              aria-label={`Show source for ${item.label.toLowerCase()} at ${item.time}`}
              aria-controls="lp-source"
              aria-pressed={source.time === item.time}
              onClick={() => setSource(item)}
            >
              {item.time}
            </button>
          </li>
        ))}
      </ul>
      <div id="lp-source" className="lp-source" role="status" aria-atomic="true">
        <div className="lp-source-meta">
          <h3>Transcript excerpt</h3>
          <p>
            {source.speaker} <span aria-hidden="true">·</span>{' '}
            <span className="num">{source.time}</span>
          </p>
        </div>
        <blockquote>
          <p lang="hi-Latn">“{source.quote}”</p>
        </blockquote>
      </div>
    </section>
  );
}

/**
 * The footer is pinned under the page and revealed as the page scrolls away, but only while all of
 * it fits on screen: a taller pinned footer keeps its top hidden under the page for good. Its
 * height depends on the window (vw/vh type) and on zoom, so it is measured, not guessed.
 */
function usePinnedFooter() {
  const ref = useRef<HTMLElement>(null);
  const [pinned, setPinned] = useState(false);
  useEffect(() => {
    const footer = ref.current;
    if (footer === null) return;
    const check = () => setPinned(footer.offsetHeight <= window.innerHeight);
    check();
    const observer = new ResizeObserver(check);
    observer.observe(footer);
    window.addEventListener('resize', check);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', check);
    };
  }, []);
  return { ref, pinned };
}

/** True once the page has scrolled: the header turns from a flat bar into a floating pill. */
function useScrolled() {
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const check = () => setScrolled(window.scrollY > 8);
    check();
    window.addEventListener('scroll', check, { passive: true });
    return () => window.removeEventListener('scroll', check);
  }, []);
  return scrolled;
}

export function Landing(props: LandingProps) {
  const footer = usePinnedFooter();
  const sheet = useRef<HTMLDivElement>(null);
  const scrolled = useScrolled();
  return (
    <div className="lp">
      {/* Outside the sheet, so it stays on screen down to the footer. Flat at the top of the
          page, a floating pill once scrolled. */}
      <header className={scrolled ? 'lp-nav lp-nav-scrolled' : 'lp-nav'}>
        <nav className="lp-nav-in" aria-label="Main">
          <a className="lp-mark" href={href({ screen: props.signedIn ? 'home' : 'welcome' })}>
            <WordmarkText />
          </a>
          <ul className="lp-nav-links">
            <FeaturesMenu auth={props} />
            {SECTIONS.filter(([id]) => id !== 'lp-sample').map(([id, label]) => (
              <li key={id}>
                <button type="button" onClick={() => scrollToSection(id)}>
                  {label}
                </button>
              </li>
            ))}
          </ul>
          <div className="lp-nav-end">{accountAction(props, 'md')}</div>
        </nav>
      </header>
      <div className="lp-sheet" ref={sheet}>
        <main>
          <section className="lp-wrap lp-hero" aria-labelledby="lp-title">
            <div className="lp-intro">
              <p className="lp-kicker">Bot-free notes for Google Meet</p>
              <h1 id="lp-title">
                <span>Meeting notes</span> that understand <em>Hinglish</em>
              </h1>
              <p className="lp-lede">
                Nothing joins your call. Zeno records Google Meet from Chrome and links notes to the
                transcript.
              </p>
              {!props.signedIn && props.failed && (
                <Banner tone="error">Sign-in didn&rsquo;t finish. Try signing in again.</Banner>
              )}
              <div className="lp-ctas">
                {accountAction(props, 'lg')}
                <Button variant="secondary" size="lg" onClick={() => scrollToSection('lp-sample')}>
                  Explore sample notes
                </Button>
              </div>
              <p className="lp-muted">
                {!props.signedIn && 'Google sign-in opens your library. '}
                {CHROME_STORE_URL === null ? (
                  <>The Zeno team provides the Chrome extension to private testers.</>
                ) : (
                  <a href={CHROME_STORE_URL}>Get the Chrome extension</a>
                )}
              </p>
            </div>
            <SampleNotes />
          </section>

          <section className="lp-wrap lp-section">
            <div className="lp-section-head">
              <h2 id="lp-how" tabIndex={-1}>
                How it works
              </h2>
              <p>From your Google Meet call to a library you can search.</p>
            </div>
            <ol className="lp-workflow">
              <li>
                <h3>Start from your Meet tab</h3>
                <p>Press Start in Chrome. A recording indicator stays visible in Meet.</p>
              </li>
              <li>
                <h3>Jot down what matters</h3>
                <p>
                  Write in the side panel next to the live transcript. Zeno uses your notes to guide
                  the summary.
                </p>
              </li>
              <li>
                <h3>Review the meeting</h3>
                <p>
                  Open your decisions and action items, or follow a citation back to the transcript.
                </p>
                <GoLink auth={props} to={{ screen: 'meetings' }}>
                  View your meetings <Icon name="chevron-right" size={14} />
                </GoLink>
              </li>
            </ol>
          </section>

          <section className="lp-wrap lp-section lp-privacy">
            <div className="lp-section-head">
              <h2 id="lp-privacy" tabIndex={-1}>
                Your recordings, your choice
              </h2>
              <p>Choose how long to keep audio and video.</p>
            </div>
            <div>
              <ul className="lp-facts">
                <li>
                  Recordings are deleted after 7 days by default. Choose 30 days, or deletion as
                  soon as your notes are ready.
                </li>
                <li>Zeno never trains AI models on your meetings.</li>
                <li>Export or delete any meeting from your library.</li>
              </ul>
              <GoLink auth={props} to={{ screen: 'settings' }}>
                Open settings <Icon name="chevron-right" size={14} />
              </GoLink>
            </div>
          </section>

          <section className="lp-wrap lp-section" aria-labelledby="lp-faq">
            <div className="lp-section-head">
              <h2 id="lp-faq" tabIndex={-1}>
                Questions
              </h2>
            </div>
            <div className="lp-faq">
              {FAQ.map((item) => (
                <details key={item.q}>
                  <summary>
                    {item.q}
                    <Icon name="chevron-down" size={18} />
                  </summary>
                  <p>{item.a}</p>
                </details>
              ))}
            </div>
          </section>
        </main>
      </div>

      <footer
        ref={footer.ref}
        className={footer.pinned ? 'lp-end lp-end-pinned' : 'lp-end'}
        aria-labelledby="lp-end-title"
        onFocus={(e) => {
          if (!footer.pinned || !sheet.current || !e.target.matches(':focus-visible')) return;
          // The focused link can already be in the viewport while still covered by the sheet.
          const coveredBy =
            sheet.current.getBoundingClientRect().bottom - e.target.getBoundingClientRect().top;
          if (coveredBy >= 0) window.scrollBy({ top: coveredBy + 8, behavior: 'instant' });
        }}
      >
        <div className="lp-wrap lp-end-in">
          <div className="lp-end-cta">
            <h2 id="lp-end-title" className="lp-end-h">
              Stop typing through your meetings.
            </h2>
            <svg
              className="lp-end-line"
              viewBox="0 0 240 90"
              preserveAspectRatio="none"
              aria-hidden="true"
            >
              <path d="M0 76 H96 C128 76 116 14 148 14 H240" />
            </svg>
            <div className="lp-end-side">
              <p>
                {props.signedIn
                  ? 'Your transcripts and notes are in your library.'
                  : 'Sign in with Google to open your meeting library.'}
              </p>
              <div className="lp-ctas">{accountAction(props, 'lg')}</div>
            </div>
          </div>

          <nav className="lp-end-links" aria-label="Footer">
            <div>
              <p className="lp-end-label">On this page</p>
              <ul>
                {SECTIONS.map(([id, label]) => (
                  <li key={id}>
                    <button type="button" onClick={() => scrollToSection(id)}>
                      {label}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <p className="lp-end-label">Your library</p>
              <ul>
                <li>
                  <GoLink auth={props} to={{ screen: 'meetings' }}>
                    Meetings
                  </GoLink>
                </li>
                <li>
                  <GoLink auth={props} to={{ screen: 'actions' }}>
                    Action items
                  </GoLink>
                </li>
                <li>
                  <GoLink auth={props} to={{ screen: 'settings' }}>
                    Settings
                  </GoLink>
                </li>
              </ul>
            </div>
            <div>
              <p className="lp-end-label">Languages</p>
              <p className="lp-end-note">English, Hindi and Hinglish, even in the same sentence.</p>
            </div>
          </nav>

          <div className="lp-end-meta">
            <span>© 2026 {PRODUCT_NAME}</span>
            <span>Bot-free meeting notes for Google Meet</span>
          </div>
        </div>
        <p className="lp-end-mark" aria-hidden="true">
          {PRODUCT_NAME}
        </p>
      </footer>
    </div>
  );
}
