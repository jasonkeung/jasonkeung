CREATE TABLE IF NOT EXISTS threads (
  id text PRIMARY KEY,
  workspace_id text NOT NULL,
  owner_id text NOT NULL,
  channel_id text NOT NULL REFERENCES channels(id),
  root_message_id text,
  title text NOT NULL DEFAULT '',
  created_by text NOT NULL DEFAULT 'local',
  last_activity_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  resolved_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS threads_channel_activity ON threads (channel_id, last_activity_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS channel_user_prefs (
  channel_id text NOT NULL REFERENCES channels(id),
  user_id text NOT NULL,
  mute_level text NOT NULL DEFAULT 'all' CHECK (mute_level IN ('all', 'mentions', 'none')),
  last_read_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (channel_id, user_id)
);

CREATE TABLE IF NOT EXISTS thread_user_prefs (
  thread_id text NOT NULL REFERENCES threads(id),
  user_id text NOT NULL,
  mute_level text NOT NULL DEFAULT 'all' CHECK (mute_level IN ('all', 'mentions', 'none')),
  participating boolean NOT NULL DEFAULT false,
  last_read_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (thread_id, user_id)
);

CREATE TABLE IF NOT EXISTS thread_agent_sessions (
  id text PRIMARY KEY,
  workspace_id text NOT NULL,
  thread_id text NOT NULL REFERENCES threads(id),
  target_id text NOT NULL REFERENCES targets(id),
  harness text NOT NULL,
  generation integer NOT NULL CHECK (generation > 0),
  sandbox_id text NOT NULL,
  conversation_id text,
  covered_through_at timestamptz,
  covered_through_msg_id text,
  state text NOT NULL CHECK (state IN ('opening', 'ready', 'quarantined', 'retired')),
  created_at timestamptz NOT NULL DEFAULT now(),
  retired_at timestamptz,
  UNIQUE (thread_id, target_id, generation)
);

CREATE UNIQUE INDEX IF NOT EXISTS thread_agent_sessions_live ON thread_agent_sessions (thread_id, target_id)
  WHERE state IN ('opening', 'ready');

ALTER TABLE targets
  ADD COLUMN IF NOT EXISTS handle text,
  ADD COLUMN IF NOT EXISTS actor_kind text NOT NULL DEFAULT 'internal_agent'
    CHECK (actor_kind IN ('internal_agent', 'external_agent')),
  ADD COLUMN IF NOT EXISTS owner_user_id text NOT NULL DEFAULT 'local',
  ADD COLUMN IF NOT EXISTS invoke_policy text NOT NULL DEFAULT 'owner_only'
    CHECK (invoke_policy IN ('owner_only', 'channel_members'));

DO $$
DECLARE
  target record;
  active_workspace text;
  allocated text[];
  preferred text;
  candidate text;
  suffix integer;
BEGIN
  FOR target IN SELECT * FROM targets ORDER BY workspace_id, created_at, id LOOP
    IF active_workspace IS DISTINCT FROM target.workspace_id THEN
      active_workspace := target.workspace_id;
      allocated := ARRAY[]::text[];
    END IF;
    preferred := coalesce(
      nullif(lower(target.handle), ''),
      nullif(trim(both '-' FROM regexp_replace(lower(target.name), '[^a-z0-9]+', '-', 'g')), ''),
      nullif(trim(both '-' FROM regexp_replace(lower(target.id), '[^a-z0-9]+', '-', 'g')), ''),
      'agent'
    );
    candidate := preferred;
    suffix := 2;
    WHILE candidate = ANY(allocated) OR EXISTS (
      SELECT 1 FROM targets WHERE workspace_id = target.workspace_id AND id <> target.id AND lower(id) = candidate
    ) LOOP
      candidate := preferred || '-' || suffix;
      suffix := suffix + 1;
    END LOOP;
    UPDATE targets SET handle = candidate WHERE id = target.id;
    allocated := array_append(allocated, candidate);
  END LOOP;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS targets_workspace_handle ON targets (workspace_id, handle) WHERE handle IS NOT NULL;

ALTER TABLE messages
  ALTER COLUMN run_id DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS thread_id text REFERENCES threads(id),
  ADD COLUMN IF NOT EXISTS parent_message_id text REFERENCES messages(id),
  ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'message'
    CHECK (kind IN ('message', 'agent_reply', 'widget_event', 'call', 'system')),
  ADD COLUMN IF NOT EXISTS actor_type text NOT NULL DEFAULT 'human'
    CHECK (actor_type IN ('human', 'internal_agent', 'external_agent', 'system')),
  ADD COLUMN IF NOT EXISTS actor_id text,
  ADD COLUMN IF NOT EXISTS owner_user_id text,
  ADD COLUMN IF NOT EXISTS producing_session_id text REFERENCES thread_agent_sessions(id),
  ADD COLUMN IF NOT EXISTS mentions jsonb NOT NULL DEFAULT '[]',
  ADD COLUMN IF NOT EXISTS dispatched_agents jsonb NOT NULL DEFAULT '[]',
  ADD COLUMN IF NOT EXISTS widget_meta jsonb;

CREATE INDEX IF NOT EXISTS messages_thread_order ON messages (thread_id, created_at, id);
CREATE INDEX IF NOT EXISTS messages_run ON messages (run_id) WHERE run_id IS NOT NULL;

ALTER TABLE runs
  ADD COLUMN IF NOT EXISTS thread_id text REFERENCES threads(id),
  ADD COLUMN IF NOT EXISTS trigger_message_id text REFERENCES messages(id),
  ADD COLUMN IF NOT EXISTS session_id text REFERENCES thread_agent_sessions(id),
  ADD COLUMN IF NOT EXISTS input_through_at timestamptz,
  ADD COLUMN IF NOT EXISTS input_through_msg_id text,
  ADD COLUMN IF NOT EXISTS dispatch_packet text,
  ADD COLUMN IF NOT EXISTS control jsonb;

CREATE INDEX IF NOT EXISTS runs_thread_order ON runs (thread_id, created_at, id);
CREATE INDEX IF NOT EXISTS runs_thread_target_active ON runs (thread_id, target_id)
  WHERE status IN ('queued', 'dispatching', 'running');
CREATE INDEX IF NOT EXISTS runs_legacy_lookup ON runs (channel_id, target_id, completed_at DESC);

WITH legacy_messages AS (
  SELECT DISTINCT ON (channel_id)
    channel_id, id, author_type, created_at,
    max(created_at) OVER (PARTITION BY channel_id) AS last_activity_at
  FROM messages
  WHERE thread_id IS NULL
  ORDER BY channel_id, created_at, id
)
INSERT INTO threads (id, workspace_id, owner_id, channel_id, root_message_id, created_by, created_at, last_activity_at, updated_at)
SELECT 'legacy:' || channels.id, workspace_id, owner_id, channels.id, legacy_messages.id,
  CASE WHEN author_type = 'user' THEN owner_id ELSE 'local' END,
  legacy_messages.created_at, last_activity_at, last_activity_at
FROM legacy_messages JOIN channels ON channels.id = legacy_messages.channel_id
ON CONFLICT (id) DO UPDATE SET last_activity_at = greatest(threads.last_activity_at, excluded.last_activity_at);

UPDATE runs
SET thread_id = threads.id
FROM threads
WHERE runs.thread_id IS NULL AND runs.channel_id = threads.channel_id AND threads.id = 'legacy:' || runs.channel_id
  AND EXISTS (SELECT 1 FROM messages WHERE messages.thread_id IS NULL AND messages.channel_id = runs.channel_id);

UPDATE messages
SET thread_id = threads.id,
    parent_message_id = CASE WHEN messages.id <> threads.root_message_id THEN threads.root_message_id END,
    actor_type = CASE author_type WHEN 'user' THEN 'human' WHEN 'agent' THEN 'internal_agent' ELSE 'system' END,
    actor_id = CASE author_type WHEN 'user' THEN threads.owner_id WHEN 'agent' THEN
      (SELECT target_id FROM runs WHERE runs.id = messages.run_id) ELSE 'system' END,
    owner_user_id = threads.owner_id,
    kind = CASE author_type WHEN 'agent' THEN 'agent_reply' WHEN 'system' THEN 'system' ELSE 'message' END
FROM threads
WHERE messages.thread_id IS NULL AND messages.channel_id = threads.channel_id AND threads.id = 'legacy:' || messages.channel_id;

CREATE INDEX IF NOT EXISTS runs_workspace_owner_order ON runs (workspace_id, owner_id, created_at, id);
CREATE UNIQUE INDEX IF NOT EXISTS thread_agent_sessions_conversation
  ON thread_agent_sessions (workspace_id, sandbox_id, conversation_id) WHERE conversation_id IS NOT NULL;
