CREATE TABLE IF NOT EXISTS channel_surfaces (
  id text PRIMARY KEY,
  workspace_id text NOT NULL,
  channel_id text NOT NULL REFERENCES channels(id),
  kind text NOT NULL CHECK (kind IN ('whiteboard', 'html_app', 'microrepo', 'boat_computer')),
  title text NOT NULL,
  state jsonb NOT NULL DEFAULT '{}',
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_by text NOT NULL,
  updated_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS channel_surfaces_channel_updated ON channel_surfaces (channel_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS voice_calls (
  id text PRIMARY KEY,
  workspace_id text NOT NULL,
  channel_id text NOT NULL REFERENCES channels(id),
  thread_id text NOT NULL REFERENCES threads(id),
  message_id text REFERENCES messages(id),
  target_id text NOT NULL REFERENCES targets(id),
  started_by text NOT NULL,
  provider text NOT NULL DEFAULT 'gemini_live',
  model text NOT NULL,
  status text NOT NULL CHECK (status IN ('active', 'ended', 'failed')),
  transcript jsonb NOT NULL DEFAULT '[]',
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz
);

CREATE INDEX IF NOT EXISTS voice_calls_thread_started ON voice_calls (thread_id, started_at DESC);

ALTER TABLE messages ADD COLUMN IF NOT EXISTS call_meta jsonb;
