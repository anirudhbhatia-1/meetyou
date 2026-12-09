-- 0013 — Meet live captions as a naming and completeness signal (ADR-0015, FR-SPK-04;
-- Anirudh, 2026-12-09).
--
-- When Meet's captions are on, the adapter reports each finished caption line with the speaker
-- Meet named. The worker uses them as speaker signals (naming) and, behind a flag, to add lines the
-- single mixed audio track lost to overlapping speech. Caption text is user content: stored like a
-- transcript, never logged (AGENTS §7), deleted with the meeting. It is never the only transcript
-- source (AGENTS §2): audio-derived text is never replaced by caption text.

CREATE TABLE caption_signals (
  id            text PRIMARY KEY,
  workspace_id  text NOT NULL,
  meeting_id    text NOT NULL,
  -- Meet's participant ID for the call, or the adapter's name-derived ID; null when unknown.
  external_id   text CHECK (external_id IS NULL OR char_length(external_id) BETWEEN 1 AND 200),
  -- Session clock (ARCHITECTURE §5.5): when the line first appeared.
  at_ms         bigint NOT NULL CHECK (at_ms >= 0),
  text          text NOT NULL CHECK (char_length(text) BETWEEN 1 AND 2000),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (meeting_id, workspace_id) REFERENCES meetings (id, workspace_id) ON DELETE CASCADE
);
-- A resent event after a reconnect is the same caption line.
CREATE UNIQUE INDEX caption_signals_once_idx
  ON caption_signals (meeting_id, coalesce(external_id, ''), at_ms);
CREATE INDEX caption_signals_meeting_idx ON caption_signals (meeting_id, at_ms);

CREATE TRIGGER caption_signals_updated_at BEFORE UPDATE ON caption_signals
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
ALTER TABLE caption_signals ENABLE ROW LEVEL SECURITY;
ALTER TABLE caption_signals FORCE ROW LEVEL SECURITY;
CREATE POLICY workspace_isolation ON caption_signals
  USING (workspace_id = app_workspace_id()) WITH CHECK (workspace_id = app_workspace_id());

-- A transcript line added from captions where the audio lost the words (ADR-0015 §3).
ALTER TABLE transcript_segments
  DROP CONSTRAINT transcript_segments_source_check,
  ADD CONSTRAINT transcript_segments_source_check
    CHECK (source IN ('live', 'batch', 'caption'));
