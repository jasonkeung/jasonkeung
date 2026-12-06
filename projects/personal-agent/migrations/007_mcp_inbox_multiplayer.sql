CREATE TABLE IF NOT EXISTS workspace_users (
  id text PRIMARY KEY,
  workspace_id text NOT NULL,
  name text NOT NULL,
  handle text NOT NULL,
  role text NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'member')),
  token_hash text UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  UNIQUE (workspace_id, handle)
);

INSERT INTO workspace_users (id, workspace_id, name, handle, role)
VALUES ('local', 'default', 'Jason', 'owner', 'owner')
ON CONFLICT (id) DO NOTHING;

UPDATE channels SET workspace_id = 'default', owner_id = 'local' WHERE workspace_id = 'local' AND owner_id = 'owner';
UPDATE threads SET workspace_id = 'default', owner_id = 'local',
  created_by = CASE WHEN created_by = 'owner' THEN 'local' ELSE created_by END,
  resolved_by = CASE WHEN resolved_by = 'owner' THEN 'local' ELSE resolved_by END
  WHERE workspace_id = 'local' AND owner_id = 'owner';
UPDATE runs SET workspace_id = 'default', owner_id = 'local' WHERE workspace_id = 'local' AND owner_id = 'owner';
UPDATE thread_agent_sessions SET workspace_id = 'default' WHERE workspace_id = 'local' AND
  thread_id IN (SELECT id FROM threads WHERE workspace_id = 'default' AND owner_id = 'local');
UPDATE targets SET workspace_id = 'default', owner_user_id = 'local' WHERE workspace_id = 'local' AND owner_user_id IN ('owner', 'local');
UPDATE messages SET owner_user_id = 'local', author_name = CASE
  WHEN actor_type = 'human' AND actor_id = 'owner' AND author_name = 'You' THEN 'Jason' ELSE author_name END,
  actor_id = CASE
  WHEN actor_type = 'human' AND actor_id = 'owner' THEN 'local' ELSE actor_id END
  WHERE owner_user_id = 'owner' AND channel_id IN (SELECT id FROM channels WHERE workspace_id = 'default' AND owner_id = 'local');
UPDATE messages SET widget_meta = jsonb_set(widget_meta, '{state,votes}',
  ((widget_meta#>'{state,votes}') - 'owner') ||
  jsonb_build_object('local', coalesce(widget_meta#>'{state,votes,local}', widget_meta#>'{state,votes,owner}')))
WHERE widget_meta->>'blockType' = 'poll' AND widget_meta->'state'->'votes' ? 'owner'
  AND channel_id IN (SELECT id FROM channels WHERE workspace_id = 'default' AND owner_id = 'local');
UPDATE messages SET widget_meta = jsonb_set(widget_meta, '{state,decidedBy}', '"local"')
WHERE widget_meta->>'blockType' = 'approval_card' AND widget_meta#>>'{state,decidedBy}' = 'owner'
  AND channel_id IN (SELECT id FROM channels WHERE workspace_id = 'default' AND owner_id = 'local');
UPDATE messages SET widget_meta = jsonb_set(widget_meta, '{state,submittedBy}', '"local"')
WHERE widget_meta->>'blockType' = 'form_card' AND widget_meta#>>'{state,submittedBy}' = 'owner'
  AND channel_id IN (SELECT id FROM channels WHERE workspace_id = 'default' AND owner_id = 'local');

UPDATE notifications SET workspace_id = 'default', user_id = 'local' WHERE workspace_id = 'local' AND user_id = 'owner';
UPDATE push_subscriptions SET workspace_id = 'default', user_id = 'local' WHERE workspace_id = 'local' AND user_id = 'owner';
UPDATE channel_user_prefs SET user_id = 'local' WHERE user_id = 'owner' AND
  channel_id IN (SELECT id FROM channels WHERE workspace_id = 'default' AND owner_id = 'local');
UPDATE thread_user_prefs SET user_id = 'local' WHERE user_id = 'owner' AND
  thread_id IN (SELECT id FROM threads WHERE workspace_id = 'default' AND owner_id = 'local');

CREATE TABLE IF NOT EXISTS channel_members (
  channel_id text NOT NULL REFERENCES channels(id),
  user_id text NOT NULL,
  role text NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'member')),
  added_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (channel_id, user_id)
);
CREATE INDEX IF NOT EXISTS channel_members_user ON channel_members (user_id, channel_id);
INSERT INTO channel_members (channel_id, user_id, role)
SELECT id, owner_id, 'owner' FROM channels
ON CONFLICT (channel_id, user_id) DO NOTHING;

INSERT INTO thread_user_prefs (thread_id, user_id, participating, updated_at)
SELECT messages.thread_id, 'local', true, max(messages.created_at)
FROM messages JOIN channels ON channels.id = messages.channel_id
WHERE messages.thread_id IS NOT NULL AND messages.actor_type = 'human' AND messages.actor_id = 'local'
  AND channels.workspace_id = 'default'
GROUP BY messages.thread_id
ON CONFLICT (thread_id, user_id) DO NOTHING;

CREATE TABLE IF NOT EXISTS channel_invites (
  id text PRIMARY KEY,
  workspace_id text NOT NULL,
  channel_id text NOT NULL REFERENCES channels(id),
  code_hash text NOT NULL UNIQUE,
  created_by text NOT NULL,
  role text NOT NULL DEFAULT 'member' CHECK (role = 'member'),
  max_uses integer NOT NULL DEFAULT 10 CHECK (max_uses > 0),
  uses integer NOT NULL DEFAULT 0 CHECK (uses >= 0),
  expires_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS channel_invites_channel ON channel_invites (channel_id);

CREATE TABLE IF NOT EXISTS agent_tokens (
  id text PRIMARY KEY,
  workspace_id text NOT NULL,
  target_id text NOT NULL REFERENCES targets(id),
  owner_user_id text NOT NULL,
  label text NOT NULL DEFAULT '',
  token_hash text NOT NULL UNIQUE,
  allowed_channel_ids jsonb,
  last_used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS agent_tokens_target ON agent_tokens (target_id, revoked_at);

CREATE TABLE IF NOT EXISTS external_agent_inbox (
  id text PRIMARY KEY,
  workspace_id text NOT NULL,
  target_id text NOT NULL REFERENCES targets(id),
  owner_user_id text NOT NULL,
  channel_id text NOT NULL REFERENCES channels(id),
  thread_id text NOT NULL REFERENCES threads(id),
  message_id text NOT NULL REFERENCES messages(id),
  mentioned_by text NOT NULL,
  excerpt text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'acked')),
  acked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS external_agent_inbox_target ON external_agent_inbox (target_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS external_agent_inbox_owner ON external_agent_inbox (workspace_id, owner_user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS channel_agents (
  channel_id text NOT NULL REFERENCES channels(id),
  target_id text NOT NULL REFERENCES targets(id),
  invoke_policy text NOT NULL DEFAULT 'owner_only' CHECK (invoke_policy IN ('owner_only', 'channel_members')),
  updated_by text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (channel_id, target_id)
);

DO $$
DECLARE
  old_check text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conrelid = 'targets'::regclass
      AND conname = 'targets_adapter_m3_check'
  ) THEN
    FOR old_check IN
      SELECT conname FROM pg_constraint WHERE conrelid = 'targets'::regclass AND contype = 'c'
        AND conkey = ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid = 'targets'::regclass AND attname = 'adapter')]
        AND pg_get_constraintdef(oid) LIKE '%fake%' AND pg_get_constraintdef(oid) LIKE '%boat%'
    LOOP
      EXECUTE format('ALTER TABLE targets DROP CONSTRAINT %I', old_check);
    END LOOP;
    ALTER TABLE targets ADD CONSTRAINT targets_adapter_m3_check CHECK (adapter IN ('fake', 'boat', 'external'));
  END IF;
END $$;

ALTER TABLE workspace_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE channel_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE channel_invites ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE external_agent_inbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE channel_agents ENABLE ROW LEVEL SECURITY;
