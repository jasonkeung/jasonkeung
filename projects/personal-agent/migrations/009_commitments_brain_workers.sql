ALTER TABLE channels ADD COLUMN IF NOT EXISTS personal_only boolean NOT NULL DEFAULT false;
ALTER TABLE channels DROP CONSTRAINT IF EXISTS channels_workspace_id_owner_id_slug_key;
CREATE UNIQUE INDEX IF NOT EXISTS channels_shared_slug ON channels (workspace_id, owner_id, slug) WHERE NOT personal_only;
CREATE UNIQUE INDEX IF NOT EXISTS channels_personal_only_owner ON channels (workspace_id, owner_id) WHERE personal_only;

ALTER TABLE runs ADD COLUMN IF NOT EXISTS purpose text NOT NULL DEFAULT 'interactive'
  CHECK (purpose IN ('interactive', 'watch', 'worker', 'worker_return'));

CREATE TABLE IF NOT EXISTS commitments (
  id text PRIMARY KEY,
  workspace_id text NOT NULL,
  owner_id text NOT NULL,
  thread_id text NOT NULL REFERENCES threads(id),
  target_id text NOT NULL REFERENCES targets(id),
  audience text NOT NULL CHECK (audience IN ('owner_only', 'shared_safe')),
  kind text NOT NULL CHECK (kind IN ('reminder', 'watch')),
  title text NOT NULL,
  instructions text NOT NULL,
  interval_seconds integer,
  status text NOT NULL CHECK (status IN ('active', 'paused', 'waiting_on_human', 'done', 'cancelled')),
  next_due_at timestamptz,
  last_checked_at timestamptz,
  last_outcome jsonb,
  lookup_failures integer NOT NULL DEFAULT 0 CHECK (lookup_failures >= 0),
  request_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, owner_id, request_key),
  CHECK ((kind = 'reminder' AND interval_seconds IS NULL)
    OR (kind = 'watch' AND interval_seconds IS NOT NULL AND interval_seconds >= 60)),
  CHECK (status <> 'active' OR next_due_at IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS commitments_due ON commitments (next_due_at, id) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS commitments_owner_thread ON commitments (workspace_id, owner_id, thread_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS commitment_occurrences (
  id text PRIMARY KEY,
  commitment_id text NOT NULL REFERENCES commitments(id),
  scheduled_for timestamptz NOT NULL,
  request_key text,
  state text NOT NULL CHECK (state IN ('queued', 'running', 'settled', 'suppressed')),
  watch_run_id text UNIQUE REFERENCES runs(id),
  message_id text UNIQUE REFERENCES messages(id),
  outcome jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  settled_at timestamptz,
  UNIQUE (commitment_id, scheduled_for)
);
CREATE UNIQUE INDEX IF NOT EXISTS commitment_occurrences_request
  ON commitment_occurrences (commitment_id, request_key) WHERE request_key IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS commitment_occurrences_open
  ON commitment_occurrences (commitment_id) WHERE state IN ('queued', 'running');

CREATE TABLE IF NOT EXISTS brain_docs (
  workspace_id text NOT NULL,
  owner_id text NOT NULL,
  slug text NOT NULL CHECK (slug IN ('MEMORY.md', 'USER.md', 'WORKERS.md')),
  content text NOT NULL DEFAULT '',
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  audience text NOT NULL DEFAULT 'owner_only' CHECK (audience IN ('owner_only', 'shared_safe')),
  updated_by text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, owner_id, slug)
);

CREATE TABLE IF NOT EXISTS worker_tasks (
  id text PRIMARY KEY,
  workspace_id text NOT NULL,
  owner_id text NOT NULL,
  thread_id text NOT NULL REFERENCES threads(id),
  parent_run_id text NOT NULL REFERENCES runs(id),
  worker_run_id text NOT NULL UNIQUE REFERENCES runs(id),
  wake_run_id text UNIQUE REFERENCES runs(id),
  request_key text NOT NULL,
  recipe text NOT NULL CHECK (recipe IN ('research', 'browse', 'code', 'draft')),
  brief text NOT NULL,
  outcome jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  returned_at timestamptz,
  UNIQUE (parent_run_id, request_key)
);
CREATE INDEX IF NOT EXISTS worker_tasks_thread ON worker_tasks (thread_id, created_at DESC);

ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_kind_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_kind_check CHECK (kind IN (
  'thread_root', 'thread_reply', 'mention', 'widget_event', 'run_completed', 'run_failed', 'reminder'
));

ALTER TABLE commitments ENABLE ROW LEVEL SECURITY;
ALTER TABLE commitment_occurrences ENABLE ROW LEVEL SECURITY;
ALTER TABLE brain_docs ENABLE ROW LEVEL SECURITY;
ALTER TABLE worker_tasks ENABLE ROW LEVEL SECURITY;
