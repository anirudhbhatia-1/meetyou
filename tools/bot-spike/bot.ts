import { once } from 'node:events';
import process from 'node:process';

import { CaptureEvent } from '../../shared/contracts/src/events.ts';
import { capturePcm, pulseInput, startStream, type StreamTarget } from './media.ts';
import {
  joinMeeting,
  leaveMeeting,
  watchMeeting,
  type CallObservation,
  type Page,
} from './meet.ts';

export const GUEST_NAME = 'Minutes Notetaker (audio recording)';

export async function runGuest({
  page,
  url,
  getTarget,
  signal,
  capMs,
}: {
  page: Page;
  url: string;
  getTarget(): Promise<StreamTarget>;
  signal: AbortSignal;
  capMs: number;
}) {
  const launchedAt = performance.now();
  await joinMeeting(page, url, GUEST_NAME, signal);
  signal.throwIfAborted();
  const admittedAt = performance.now();
  console.info(
    JSON.stringify({
      meeting: 'admitted',
      joinMs: Math.round(admittedAt - launchedAt),
    }),
  );

  const clock = () => Math.floor(performance.now() - admittedAt);
  const target = await getTarget();
  const ended = new AbortController();
  const stop = AbortSignal.any([signal, ended.signal]);
  const stream = startStream(target, () => ended.abort('stream_rejected'));
  const send = (event: unknown) => {
    const parsed = CaptureEvent.safeParse(event);
    if (parsed.success) stream.client.event(parsed.data);
  };
  const { sessionId } = target;
  send({
    type: 'session.started',
    sessionId,
    platform: 'google_meet',
    startedAt: new Date().toISOString(),
  });

  const known = new Set<string>();
  const lastSpeaking = new Map<string, number>();
  let speakerEvents = 0;
  const update = (view: CallObservation, at: number) => {
    for (const participant of view.participants) {
      const { id: participantId, name: displayName, speaking } = participant;
      if (!known.has(participantId)) {
        known.add(participantId);
        send({ type: 'participant.joined', sessionId, participantId, displayName, at });
      }
      if (speaking && at - (lastSpeaking.get(participantId) ?? -1_000) >= 1_000) {
        lastSpeaking.set(participantId, at);
        send({ type: 'speaker.active', sessionId, participantId, at });
        speakerEvents++;
      }
    }
  };

  let audibleFrames = 0;
  const capture = capturePcm(
    pulseInput('minutes_bot'),
    async (frame) => {
      const samples = new DataView(
        frame.payload.buffer,
        frame.payload.byteOffset,
        frame.payload.byteLength,
      );
      let squares = 0;
      for (let offset = 0; offset < samples.byteLength; offset += 2) {
        squares += samples.getInt16(offset, true) ** 2;
      }
      if (squares / (samples.byteLength / 2) >= 32 ** 2) audibleFrames++;
      await stream.write(frame);
    },
    stop,
  );
  let failure: unknown;
  let captureStats = { maxGapMs: 0 };
  const media = capture.then(
    (stats) => {
      captureStats = stats;
      if (!stop.aborted) ended.abort('audio_exit');
    },
    (error: unknown) => {
      failure = error;
      ended.abort('audio_error');
    },
  );
  const watch = watchMeeting(page, GUEST_NAME, stop, update, clock, capMs);
  let reason = 'stop';
  try {
    // A pending DOM snapshot may outlive Stop. Race the signal so leaving doesn't depend on Meet.
    const result = await Promise.race([watch, once(stop, 'abort').then(() => 'stop')]);
    reason = result;
  } catch (error: unknown) {
    if (!stop.aborted) failure = error;
  }
  if (ended.signal.aborted && typeof ended.signal.reason === 'string') reason = ended.signal.reason;
  ended.abort();
  const at = clock();
  // Begin leaving independently of the gateway drain.
  const leave = leaveMeeting(page).catch(() => {
    console.warn(JSON.stringify({ meeting: 'leave_control_failed' }));
  });
  await media;
  const stats = await stream.stop(at);
  await leave;
  console.info(
    JSON.stringify({
      meeting: 'finished',
      reason,
      recordingMs: at,
      ...captureStats,
      ...stats,
      audibleFrames,
      participants: known.size,
      speakerEvents,
      peakRssKiB: process.resourceUsage().maxRSS,
    }),
  );
  if (failure !== undefined || stats.frames === 0 || stats.unacked !== 0 || !stats.finalized) {
    throw new Error('recording_incomplete');
  }
}
