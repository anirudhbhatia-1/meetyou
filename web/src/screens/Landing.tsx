import { Banner, Button, Icon, Segmented, type IconName } from '@meetyou/ui';
import { useState, type MouseEvent, type ReactNode } from 'react';

import { TEMPLATE_LABEL } from '../lib/format.ts';
import { href, type Route } from '../lib/router.ts';
import { GoogleMark } from './SignIn.tsx';
import { PRODUCT_NAME, WordmarkText } from './Wordmark.tsx';
import './landing.css';

/**
 * TODO(store listing): the Chrome Web Store address once the extension is published. While it is
 * null the page says the extension is not listed yet instead of showing an install button.
 */
export const CHROME_STORE_URL: string | null = null;

/** Signed out, links start Google sign-in and return to their screen; signed in, they open it. */
export type LandingProps =
  | { signedIn: true }
  | {
      signedIn: false;
      busy: boolean;
      failed: boolean;
      /** `returnTo` is the hash to land on after sign-in (ADR-0004 §4.5). */
      onSignIn: (returnTo: string) => void;
    };

type Art = 'transcript' | 'citations' | 'video' | 'ask' | 'actions' | 'library';

/** Each card links to the library screen where that feature lives today. */
export const LANDING_FEATURES: readonly {
  art: Art;
  title: string;
  body: string;
  link: { label: string; to: Route };
}[] = [
  {
    art: 'transcript',
    title: 'Live transcript, both sides',
    body: 'Your microphone and the meeting are captured as two lanes, so it always knows what you said. Speaker names come from Meet, and muting in Meet mutes your lane too.',
    link: { label: 'Read a transcript', to: { screen: 'meetings' } },
  },
  {
    art: 'citations',
    title: 'Every line cites its source',
    body: 'Click a number to see the words behind it. Owners come only from people in the call, and anything the AI can’t find in the transcript is marked, never dressed up as fact.',
    link: { label: 'Open your notes', to: { screen: 'meetings' } },
  },
  {
    art: 'video',
    title: 'Screen recording, click to seek',
    body: 'See what was on screen when a decision was made. Click a transcript line or a citation and the video jumps there.',
    link: { label: 'Watch a meeting', to: { screen: 'meetings' } },
  },
  {
    art: 'ask',
    title: 'Ask this meeting',
    body: 'Ask a question and get an answer from that call’s transcript and your notes, with citations. Questions about anything else are politely refused.',
    link: { label: 'Ask a meeting', to: { screen: 'meetings' } },
  },
  {
    art: 'actions',
    title: 'Action items across meetings',
    body: 'One list of what you owe and are owed. Tick things off as they land; each item links back to its meeting.',
    link: { label: 'See action items', to: { screen: 'actions' } },
  },
  {
    art: 'library',
    title: 'A library that tidies itself',
    body: 'Search titles, notes and transcripts. Zeno suggests a folder for each new meeting, and with Google Calendar connected shows what’s up next.',
    link: { label: 'Connect your calendar', to: { screen: 'settings' } },
  },
];

const PRIVACY: readonly { icon: IconName; title: string; body: string }[] = [
  {
    icon: 'mic',
    title: 'You press Start',
    body: 'Nothing records on its own. While it does, a pill in Meet says so in colour and in words.',
  },
  {
    icon: 'refresh-cw',
    title: 'Recordings expire',
    body: 'Audio and video are deleted 7 days after each meeting by default. Choose 30 days, or delete audio as soon as your notes are ready.',
  },
  {
    icon: 'shield',
    title: 'Never used for training',
    body: 'Your meetings are not used to train any model. Stored recordings are encrypted.',
  },
  {
    icon: 'download',
    title: 'Yours to take or delete',
    body: 'Export a meeting or your whole account, or delete it with a moment to undo. Nothing is emailed to attendees.',
  },
];

const FAQ: readonly { q: string; a: string }[] = [
  {
    q: 'Does a bot join my meeting?',
    a: 'No. The Chrome extension records from your own Meet tab, so no one else joins the call. An optional notetaker you can send to a meeting is coming later, and it will always be your choice per meeting.',
  },
  {
    q: 'Which languages does it support?',
    a: 'English, Hindi and Hinglish, including switching between them in one sentence. Hindi is shown in Roman script, and the original transcription is kept too.',
  },
  {
    q: 'Which meeting apps work?',
    a: 'Google Meet in Chrome today. A desktop app for Zoom and Teams, and sharing to Slack and Notion, are on the roadmap.',
  },
  {
    q: 'Can I see my notes on another device?',
    a: 'Yes. Sign in to this library with Google to open your recordings, transcripts, summaries and action items from anywhere.',
  },
];

/** Page sections, in the top nav and the footer. */
const SECTIONS: [id: string, label: string][] = [
  ['lp-how', 'How it works'],
  ['lp-features', 'Features'],
  ['lp-hinglish', 'Hinglish'],
  ['lp-privacy', 'Privacy'],
  ['lp-faq', 'FAQ'],
];

function scrollToSection(id: string) {
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  document.getElementById(id)?.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth' });
}

/** A link to a library screen; signed out, following it signs in first and returns there. */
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

/** The product landing page: what Zeno does, linked to the screens that do it. */
export function Landing(props: LandingProps) {
  const [capture, setCapture] = useState<'extension' | 'notetaker'>('extension');

  const primary = props.signedIn ? (
    <a className="btn btn-primary btn-lg" href={href({ screen: 'home' })}>
      Open your library
    </a>
  ) : (
    <Button
      variant="primary"
      size="lg"
      disabled={props.busy}
      onClick={() => props.onSignIn(href({ screen: 'home' }))}
    >
      <GoogleMark /> {props.failed ? 'Try again' : 'Continue with Google'}
    </Button>
  );

  return (
    <div className="lp">
      {/* The page is a sheet that lifts off the closing footer as you reach the end. */}
      <div className="lp-sheet">
        <header className="lp-nav">
          <nav className="lp-wrap lp-nav-in" aria-label="Main">
            <a className="lp-mark" href={href({ screen: props.signedIn ? 'home' : 'welcome' })}>
              <WordmarkText />
            </a>
            <ul className="lp-nav-links">
              {SECTIONS.map(([id, label]) => (
                <li key={id}>
                  <button type="button" onClick={() => scrollToSection(id)}>
                    {label}
                  </button>
                </li>
              ))}
            </ul>
            {props.signedIn ? (
              <a className="btn btn-primary btn-md" href={href({ screen: 'home' })}>
                Open your library
              </a>
            ) : (
              <Button
                variant="primary"
                disabled={props.busy}
                onClick={() => props.onSignIn(href({ screen: 'home' }))}
              >
                Sign in
              </Button>
            )}
          </nav>
        </header>

        <main>
          <section className="lp-hero">
            <div className="lp-wrap lp-hero-in">
              <p className="lp-pill">
                <strong>Bot-free</strong> Nothing joins your call
              </p>
              <h1 className="lp-h1">
                Meeting notes that understand <em>Hinglish</em>.
              </h1>
              <p className="lp-lede">
                Zeno records your Google Meet calls from inside Chrome, transcribes both sides live,
                and turns your own notes into a summary where every line points back to what was
                said.
              </p>
              {!props.signedIn && props.failed && (
                <Banner tone="error">Sign-in didn&rsquo;t finish. Try again.</Banner>
              )}
              <div className="lp-ctas">
                {primary}
                <Button variant="secondary" size="lg" onClick={() => scrollToSection('lp-how')}>
                  See how it works
                </Button>
              </div>
              <p className="meta">
                {CHROME_STORE_URL === null ? (
                  <>The Chrome extension isn&rsquo;t on the Chrome Web Store yet.</>
                ) : (
                  <a href={CHROME_STORE_URL}>Get the Chrome extension</a>
                )}{' '}
                {!props.signedIn && 'Sign-in asks only for your name and email.'}
              </p>
            </div>
            <HeroMock />
          </section>

          <section className="lp-strip" aria-label="Languages and platforms">
            <div className="lp-wrap lp-strip-in">
              <span className="lp-overline">Built for</span>
              <span className="lp-strip-lang">English</span>
              <span className="lp-strip-lang">Hindi</span>
              <span className="lp-strip-lang">Hinglish</span>
              <span className="lp-strip-rule" aria-hidden />
              <span>Google Meet today</span>
              <span>Zoom and Teams next</span>
            </div>
          </section>

          <section id="lp-how" className="lp-section lp-white">
            <div className="lp-wrap lp-stack">
              <SectionHead
                kicker="How it works"
                title="You take the notes that matter. Zeno fills in the rest."
              />
              <div className="lp-cards">
                <article className="lp-card">
                  <span className="lp-step">1</span>
                  <h3>Press Start in Meet</h3>
                  <p>
                    A small prompt appears when your call begins. Nothing records until you click,
                    and a recording pill stays on screen the whole time.
                  </p>
                  <span className="lp-rec">
                    <span className="lp-rec-dot" aria-hidden />
                    Recording · <span className="num">12:48</span>
                  </span>
                </article>
                <article className="lp-card">
                  <span className="lp-step">2</span>
                  <h3>Jot a few words</h3>
                  <p>
                    Type in the side panel next to a live transcript. Your notes become the outline
                    of the summary. Start a line with DECISION, ACTION or QUESTION to mark it.
                  </p>
                  <span className="lp-tags">
                    <span>DECISION</span>
                    <span>ACTION</span>
                    <span>QUESTION</span>
                  </span>
                </article>
                <article className="lp-card">
                  <span className="lp-step">3</span>
                  <h3>Get notes you can check</h3>
                  <p>
                    When the call ends you get a summary, decisions and action items. Every AI line
                    carries a numbered citation that opens the moment in the transcript.
                  </p>
                  <GoLink auth={props} to={{ screen: 'meetings' }}>
                    Open your meetings <Icon name="chevron-right" size={14} />
                  </GoLink>
                </article>
              </div>
            </div>
          </section>

          <section id="lp-features" className="lp-section">
            <div className="lp-wrap lp-stack">
              <div className="lp-head-row">
                <SectionHead
                  kicker="Features"
                  title="Everything from the call, in one place you can trust."
                />
                <p className="lp-aside">
                  Recordings, transcripts and notes live in this web library, so you can open them
                  from any device.
                </p>
              </div>
              <div className="lp-cards">
                {LANDING_FEATURES.map((f) => (
                  <article key={f.art} className="lp-card">
                    <FeatureArt art={f.art} />
                    <h3>{f.title}</h3>
                    <p>{f.body}</p>
                    <GoLink auth={props} to={f.link.to}>
                      {f.link.label} <Icon name="chevron-right" size={14} />
                    </GoLink>
                  </article>
                ))}
              </div>
            </div>
          </section>

          <section id="lp-hinglish" className="lp-section lp-white">
            <div className="lp-wrap lp-split">
              <div className="lp-stack-sm">
                <SectionHead
                  kicker="Hinglish"
                  title="Switching languages mid-sentence is how we talk. Your notes keep up."
                />
                <p className="lp-body">
                  Zeno is tuned for English, Hindi and Hinglish in the same breath. Hindi shows in
                  Roman script so everyone can read it, and the original transcription is always
                  kept alongside.
                </p>
                <ul className="lp-checks">
                  <li>
                    <Icon name="check" size={16} />
                    Names from your calendar invite and the call are spelled right
                  </li>
                  <li>
                    <Icon name="check" size={16} />
                    Add your own names and words in Settings → Vocabulary
                  </li>
                  <li>
                    <Icon name="check" size={16} />A second, more careful transcription pass after
                    the call
                  </li>
                </ul>
                <GoLink auth={props} to={{ screen: 'settings' }}>
                  Set your language and vocabulary <Icon name="chevron-right" size={14} />
                </GoLink>
              </div>
              <figure className="lp-panel lp-hinglish">
                <figcaption className="visually-hidden">An example Hinglish line</figcaption>
                <div>
                  <p className="lp-overline">Shown in your notes</p>
                  <p className="lp-quote">
                    “Client ne bola ki <mark>rollout</mark> next sprint mein karna hai, toh QA abhi
                    start karo.”
                  </p>
                </div>
                <hr />
                <div>
                  <p className="lp-overline">Original, always kept</p>
                  <p className="lp-raw" lang="hi">
                    क्लाइंट ने बोला कि rollout next sprint में करना है, तो QA अभी start करो।
                  </p>
                </div>
                <hr />
                <div>
                  <p className="lp-overline">In the summary</p>
                  <p className="lp-ai">
                    The client wants the rollout next sprint, so QA starts now.{' '}
                    <span className="lp-cite">21</span>
                  </p>
                </div>
              </figure>
            </div>
          </section>

          <section className="lp-section">
            <div className="lp-wrap lp-stack lp-center">
              <SectionHead
                kicker="Your call, every call"
                title="No bot by default. A notetaker when you want one."
                center
              />
              <Segmented
                label="How Zeno joins"
                options={[
                  { value: 'extension', label: 'Use the extension' },
                  { value: 'notetaker', label: 'Send notetaker' },
                ]}
                value={capture}
                onChange={setCapture}
              />
              <div className="lp-panel lp-choice" aria-live="polite">
                {capture === 'extension' ? (
                  <>
                    <div className="lp-stack-sm">
                      <h3>Bot-free, right in your browser</h3>
                      <p className="lp-body">
                        The Chrome extension listens from your own tab. No extra guest in the call,
                        and your notepad sits in the side panel.
                      </p>
                    </div>
                    <ul className="lp-checks">
                      <li>
                        <Icon name="check" size={16} />
                        Your voice and the meeting on separate lanes
                      </li>
                      <li>
                        <Icon name="check" size={16} />
                        Live transcript and notes as you go
                      </li>
                      <li>
                        <Icon name="check" size={16} />
                        Screen video recorded with the audio, if you want it
                      </li>
                    </ul>
                  </>
                ) : (
                  <>
                    <div className="lp-stack-sm">
                      <span className="lp-soon">Coming soon</span>
                      <h3>A named guest that takes notes for you</h3>
                      <p className="lp-body">
                        Can&rsquo;t install an extension? Send the Zeno notetaker. It joins as an
                        honest, clearly named guest and records the meeting&rsquo;s audio.
                      </p>
                    </div>
                    <ul className="lp-checks">
                      <li>
                        <Icon name="check" size={16} />
                        Chosen per meeting, never a default
                      </li>
                      <li>
                        <Icon name="check" size={16} />
                        Audio only, same transcript and summary
                      </li>
                      <li>
                        <Icon name="check" size={16} />
                        Lands in the same library
                      </li>
                    </ul>
                  </>
                )}
              </div>
            </div>
          </section>

          <section className="lp-section lp-white">
            <div className="lp-wrap lp-split">
              <div className="lp-stack-sm">
                <SectionHead
                  kicker="Templates"
                  title="The right shape for every kind of meeting."
                />
                <p className="lp-body">
                  Pick a template and regenerate in a click. Need it formal? MoM writes third-person
                  minutes of meeting with agenda, decisions and owners.
                </p>
                <GoLink auth={props} to={{ screen: 'settings' }}>
                  Choose your default template <Icon name="chevron-right" size={14} />
                </GoLink>
              </div>
              <ul className="lp-chips" aria-label="Templates">
                {Object.values(TEMPLATE_LABEL).map((label, i) => (
                  <li key={label} className={i === 0 ? 'on' : ''}>
                    {label}
                  </li>
                ))}
              </ul>
            </div>
          </section>

          <section id="lp-privacy" className="lp-section">
            <div className="lp-wrap lp-stack">
              <SectionHead kicker="Privacy" title="Private by design, in plain language." />
              <div className="lp-cards lp-cards-4">
                {PRIVACY.map((p) => (
                  <article key={p.title} className="lp-card">
                    <Icon name={p.icon} size={22} />
                    <h3>{p.title}</h3>
                    <p>{p.body}</p>
                  </article>
                ))}
              </div>
              <GoLink auth={props} to={{ screen: 'settings' }}>
                Review your privacy settings <Icon name="chevron-right" size={14} />
              </GoLink>
            </div>
          </section>

          <section id="lp-faq" className="lp-section lp-white">
            <div className="lp-wrap lp-faq">
              <h2 className="lp-h2 lp-center">Questions</h2>
              <div className="lp-faq-list">
                {FAQ.map((f) => (
                  <details key={f.q}>
                    <summary>
                      {f.q}
                      <Icon name="chevron-down" size={18} />
                    </summary>
                    <p>{f.a}</p>
                  </details>
                ))}
              </div>
            </div>
          </section>
        </main>
      </div>

      <footer className="lp-end" aria-labelledby="lp-end-title">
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
              <p>Join your next Meet call, press Start, and read it here after.</p>
              <div className="lp-ctas">{primary}</div>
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

function SectionHead({
  kicker,
  title,
  center = false,
}: {
  kicker: string;
  title: string;
  center?: boolean;
}) {
  return (
    <div className={`lp-stack-sm lp-head ${center ? 'lp-center' : ''}`}>
      <p className="lp-kicker">{kicker}</p>
      <h2 className="lp-h2">{title}</h2>
    </div>
  );
}

/** Example meeting in the hero; sample data, not the user's (DESIGN rule 4). */
function HeroMock() {
  return (
    <figure className="lp-wrap lp-mock">
      <figcaption className="visually-hidden">
        An example meeting: your notes, the summary Zeno wrote, and the transcript.
      </figcaption>
      <div className="lp-mock-head">
        <span className="lp-mock-title">Q4 launch sync</span>
        <span className="meta num">Today, 11:30 · 32 min · Rahul, Neha, Sameer</span>
        <span className="lp-ready">Ready</span>
      </div>
      <div className="lp-mock-body">
        <div className="lp-mock-col lp-mock-notes">
          <p className="lp-overline">Your notes</p>
          <p>launch date??</p>
          <p>Neha — pricing page not ready</p>
          <p>
            <b className="lp-marker">DECISION</b> beta first, public later
          </p>
          <p>
            <b className="lp-marker">ACTION</b> Sameer: invite list
          </p>
        </div>
        <div className="lp-mock-col lp-mock-summary">
          <div className="lp-mock-row">
            <p className="lp-overline">Summary</p>
            <span className="lp-legend">
              <span>
                <i className="lp-sw lp-sw-ink" aria-hidden /> Your words
              </span>
              <span>
                <i className="lp-sw lp-sw-ai" aria-hidden /> AI added
              </span>
            </span>
          </div>
          <h3>Launch date</h3>
          <ul>
            <li>
              Launch moves to the 14th because the pricing page is not ready.{' '}
              <span className="lp-cite">3</span>
            </li>
            <li>
              <span className="lp-ink">Beta first, public later</span> — Neha wants two weeks of
              beta feedback. <span className="lp-cite">7</span>
            </li>
          </ul>
          <h3>Action items</h3>
          <ul className="lp-todo">
            <li>
              <span className="lp-box" aria-hidden />
              Share the beta invite list <span className="meta">· Sameer</span>{' '}
              <span className="lp-cite">9</span>
            </li>
            <li>
              <span className="lp-box" aria-hidden />
              Finish the pricing page <span className="meta">· Neha</span>{' '}
              <span className="lp-cite">4</span>
            </li>
          </ul>
        </div>
        <div className="lp-mock-col lp-mock-transcript">
          <div className="lp-mock-row">
            <p className="lp-overline">Transcript</p>
            <span className="meta">
              <Icon name="video" size={14} /> Video
            </span>
          </div>
          <TranscriptLine who="Rahul" at="04:12" on>
            Toh launch ko 14th tak push karte hain, pricing page abhi ready nahi hai.
          </TranscriptLine>
          <TranscriptLine who="Neha" at="04:31">
            Haan, aur beta pehle — do hafte ka feedback chahiye.
          </TranscriptLine>
          <TranscriptLine who="You" at="04:40">
            Sameer, can you share the invite list by Friday?
          </TranscriptLine>
        </div>
      </div>
    </figure>
  );
}

function TranscriptLine({
  who,
  at,
  on = false,
  children,
}: {
  who: string;
  at: string;
  on?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={`lp-line ${on ? 'on' : ''}`}>
      <div className="lp-line-head">
        <b>{who}</b>
        <span className="meta num">{at}</span>
      </div>
      <p>{children}</p>
    </div>
  );
}

function FeatureArt({ art }: { art: Art }) {
  switch (art) {
    case 'transcript':
      return (
        <div className="lp-art" aria-hidden>
          <p>
            <span className="lp-lane">me</span> Can we lock the date today?
          </p>
          <p>
            <span className="lp-lane lp-lane-them">them</span> Rahul: 14th theek rahega.
          </p>
          <p className="lp-interim">
            <span className="lp-lane lp-lane-them">them</span> Neha: aur pricing page…
          </p>
        </div>
      );
    case 'citations':
      return (
        <div className="lp-art" aria-hidden>
          <p className="lp-ai">
            Pricing shows annual first <span className="lp-cite lp-cite-on">12</span>
          </p>
          <div className="lp-art-quote">
            <span className="meta num">Sameer · 18:04</span>
            <p className="lp-quote-sm">“Annual pehle dikhate hain, monthly toggle mein rakho.”</p>
          </div>
        </div>
      );
    case 'video':
      return (
        <div className="lp-art lp-art-video" aria-hidden>
          <div className="lp-video">
            <span className="lp-play">
              <Icon name="play" size={18} />
            </span>
          </div>
          <div className="lp-scrub">
            <span className="lp-track">
              <span />
            </span>
            <span className="meta num">12:10 / 32:04</span>
          </div>
        </div>
      );
    case 'ask':
      return (
        <div className="lp-art" aria-hidden>
          <p className="lp-bubble">Who owns the invite list?</p>
          <p>
            Sameer, by Friday. <span className="lp-cite">9</span>
          </p>
        </div>
      );
    case 'actions':
      return (
        <div className="lp-art" aria-hidden>
          <p className="lp-done">
            <span className="lp-box lp-box-on">
              <Icon name="check" size={12} />
            </span>
            Send recap to design
          </p>
          <p>
            <span className="lp-box" />
            Finish the pricing page <span className="meta lp-right">Neha</span>
          </p>
          <p>
            <span className="lp-box" />
            Share the invite list <span className="meta lp-right">Sameer</span>
          </p>
        </div>
      );
    case 'library':
      return (
        <div className="lp-art" aria-hidden>
          <p className="lp-search">
            <Icon name="search" size={14} /> pricing
          </p>
          <p className="lp-suggest">
            Move to <b>Launch</b>? <span className="lp-right">Move</span>
          </p>
          <p className="meta">Up next · Design review · 3:00 pm</p>
        </div>
      );
  }
}
