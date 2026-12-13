import { AlertDialog, Banner, Button, useToast } from '@meetyou/ui';
import { useEffect, useRef, useState } from 'react';

import { ACCOUNT_KEY } from '../account-storage.ts';
import { listRecoveries, RECOVERY_PREFIX, resolveRecovery } from '../audio-recovery.ts';

type Recording = Awaited<ReturnType<typeof listRecoveries>>[number];

/** DESIGN §9, FR-CAP-08: offer recovery on the device that has the pending audio. */
export function RecoveryBanner() {
  const [recordings, setRecordings] = useState<Recording[]>([]);

  useEffect(() => {
    let request = 0;
    const refresh = () => {
      const current = ++request;
      void listRecoveries()
        .then((items) => {
          if (current === request) setRecordings(items);
        })
        .catch(() => {
          if (current === request) console.warn('sidepanel: audio recovery list unavailable');
        });
    };
    const onChanged = (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => {
      if (areaName !== 'local') return;
      if (changes[ACCOUNT_KEY] !== undefined) {
        setRecordings([]);
        refresh();
      } else if (Object.keys(changes).some((key) => key.startsWith(RECOVERY_PREFIX))) {
        refresh();
      }
    };
    chrome.storage.onChanged.addListener(onChanged);
    refresh();
    return () => {
      request++;
      chrome.storage.onChanged.removeListener(onChanged);
    };
  }, []);

  if (recordings.length === 0) return null;
  return (
    <ul className="recovery-list" aria-label="Interrupted recordings">
      {recordings.map((recording) => (
        <RecoveryItem key={recording.sessionId} recording={recording} />
      ))}
    </ul>
  );
}

function RecoveryItem({ recording }: { recording: Recording }) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<'ended' | 'retry' | null>(null);
  const pending = useRef(false);
  const toast = useToast();
  const when = new Date(recording.startedAt).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });

  const recover = async () => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    try {
      const result = await resolveRecovery(recording.sessionId, 'recover');
      if (result === 'recovered') toast({ message: 'Pending audio uploaded' });
      else setOutcome(result === 'ended' ? 'ended' : 'retry');
    } catch {
      setOutcome('retry');
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  const discard = async () => {
    if (pending.current) throw new Error('Audio recovery action already running');
    pending.current = true;
    try {
      const result = await resolveRecovery(recording.sessionId, 'discard');
      if (result !== 'discarded') throw new Error('Audio discard did not finish');
      toast({ message: 'Pending audio discarded' });
      setConfirm(false);
    } finally {
      pending.current = false;
    }
  };

  return (
    <li>
      <Banner tone="warning">
        A recording from {when} didn&rsquo;t finish.
        {busy && ' Uploading pending audio…'}
        {outcome === 'ended' && ' The meeting is closed. Its pending audio can’t be uploaded.'}
        {outcome === 'retry' && !busy && ' We couldn’t upload the pending audio. Try again.'}
      </Banner>
      <div className="recovery-actions">
        {outcome !== 'ended' && (
          <Button
            size="sm"
            aria-label={`Recover meeting from ${when}`}
            disabled={busy}
            onClick={() => void recover()}
          >
            Recover meeting
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          aria-label={`Discard pending audio from ${when}`}
          disabled={busy}
          onClick={() => setConfirm(true)}
        >
          Discard…
        </Button>
      </div>
      {confirm && (
        <AlertDialog
          title="Discard pending audio?"
          body="This removes only the pending audio on this computer. Anything already saved to your library stays there."
          confirmLabel="Discard audio"
          failedText="We couldn’t discard the pending audio. Try again."
          onCancel={() => setConfirm(false)}
          onConfirm={discard}
        />
      )}
    </li>
  );
}
