CREATE TABLE subscriptions (
  id text PRIMARY KEY,
  workspace_id text NOT NULL,
  owner_id text NOT NULL,
  target_id text NOT NULL REFERENCES targets(id) CHECK (target_id = 'main-personal-agent'),
  group_id text,
  topic_pattern text NOT NULL,
  source_channel_id text REFERENCES channels(id),
  destination_thread_id text NOT NULL REFERENCES threads(id),
  audience text NOT NULL CHECK (audience IN ('owner_only','shared_safe')),
  action jsonb NOT NULL CHECK (jsonb_typeof(action) = 'object' AND action ? 'kind'
    AND action->>'kind' IS NOT NULL AND action->>'kind' IN ('direct','wake_main','run_worker')),
  emit_topics text[] NOT NULL DEFAULT '{}',
  schedule_kind text CHECK (schedule_kind IN ('once','interval')),
  next_due_at timestamptz,
  interval_seconds integer,
  expires_at timestamptz,
  max_triggers integer CHECK (max_triggers > 0),
  trigger_count integer NOT NULL DEFAULT 0 CHECK (trigger_count >= 0),
  status text NOT NULL CHECK (status IN ('active','paused','waiting_on_human','done','cancelled','expired')),
  lookup_failures integer NOT NULL DEFAULT 0 CHECK (lookup_failures >= 0),
  last_matched_at timestamptz,
  last_outcome jsonb,
  legacy_commitment_id text UNIQUE REFERENCES commitments(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((schedule_kind IS NULL AND next_due_at IS NULL AND interval_seconds IS NULL)
    OR (schedule_kind IS NOT NULL AND topic_pattern = 'schedule:' || id || ':tick'
      AND ((schedule_kind = 'once' AND interval_seconds IS NULL)
        OR (schedule_kind = 'interval' AND interval_seconds IS NOT NULL AND interval_seconds >= 60)))),
  CHECK (max_triggers IS NULL OR trigger_count <= max_triggers)
);

CREATE INDEX subscriptions_owner ON subscriptions (workspace_id, owner_id, status);
CREATE INDEX subscriptions_group ON subscriptions (workspace_id, owner_id, group_id) WHERE group_id IS NOT NULL;
CREATE INDEX subscriptions_due ON subscriptions (next_due_at, id) WHERE status = 'active' AND next_due_at IS NOT NULL;
CREATE INDEX subscriptions_namespace ON subscriptions (workspace_id, split_part(topic_pattern, ':', 1)) WHERE status = 'active';

CREATE TABLE proactive_events (
  id text PRIMARY KEY,
  workspace_id text NOT NULL,
  owner_id text,
  topic text NOT NULL,
  source_key text NOT NULL,
  source_channel_id text REFERENCES channels(id),
  source_thread_id text REFERENCES threads(id),
  source_run_id text REFERENCES runs(id),
  provenance jsonb NOT NULL,
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  causation_event_id text REFERENCES proactive_events(id),
  chain_depth integer NOT NULL CHECK (chain_depth BETWEEN 0 AND 3),
  created_at timestamptz NOT NULL DEFAULT now(),
  matched_at timestamptz,
  UNIQUE (workspace_id, source_key),
  CHECK ((causation_event_id IS NULL) = (chain_depth = 0))
);

CREATE INDEX proactive_events_pending ON proactive_events (created_at, id) WHERE matched_at IS NULL;

CREATE TABLE event_matches (
  id text PRIMARY KEY,
  subscription_id text NOT NULL REFERENCES subscriptions(id),
  event_id text NOT NULL REFERENCES proactive_events(id),
  state text NOT NULL CHECK (state IN ('queued','running','delivery_pending','settled','suppressed')),
  run_id text UNIQUE REFERENCES runs(id),
  message_id text UNIQUE REFERENCES messages(id),
  outcome jsonb,
  self_cancelled boolean NOT NULL DEFAULT false,
  latest_event_id text REFERENCES proactive_events(id),
  coalesced_count integer NOT NULL DEFAULT 0 CHECK (coalesced_count >= 0),
  available_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  settled_at timestamptz,
  UNIQUE (subscription_id, event_id)
);
CREATE UNIQUE INDEX event_matches_open ON event_matches (subscription_id) WHERE state IN ('queued','running','delivery_pending');
CREATE INDEX event_matches_ready ON event_matches (available_at, id) WHERE state IN ('queued','delivery_pending');

CREATE TABLE run_commands (
  run_id text NOT NULL REFERENCES runs(id),
  op_id text NOT NULL,
  round integer NOT NULL CHECK (round BETWEEN 1 AND 4),
  request jsonb NOT NULL,
  receipt jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (run_id, op_id)
);

ALTER TABLE runs DROP CONSTRAINT runs_purpose_check;
ALTER TABLE runs ADD CONSTRAINT runs_purpose_check CHECK (purpose IN
  ('interactive','watch','worker','worker_return','subscription_worker','wake_main'));
ALTER TABLE runs ADD COLUMN causation_event_id text REFERENCES proactive_events(id),
  ADD COLUMN chain_depth integer NOT NULL DEFAULT 0 CHECK (chain_depth BETWEEN 0 AND 3),
  ADD COLUMN command_round integer NOT NULL DEFAULT 0 CHECK (command_round BETWEEN 0 AND 4),
  ADD COLUMN private_turn jsonb,
  ADD COLUMN run_grant jsonb;

INSERT INTO subscriptions (id, workspace_id, owner_id, target_id, topic_pattern, destination_thread_id,
  audience, action, schedule_kind, next_due_at, interval_seconds, max_triggers, trigger_count, status,
  lookup_failures, last_matched_at, last_outcome, legacy_commitment_id, created_at, updated_at)
SELECT c.id, c.workspace_id, c.owner_id, 'main-personal-agent', 'schedule:' || c.id || ':tick', c.thread_id,
  CASE WHEN ch.personal_only THEN 'owner_only' ELSE c.audience END,
  CASE WHEN c.kind = 'reminder' THEN jsonb_build_object('kind', 'direct', 'title', c.title, 'message', c.instructions)
    ELSE jsonb_build_object('kind', 'wake_main', 'instructions', c.instructions) END,
  CASE WHEN c.kind = 'reminder' THEN 'once' ELSE 'interval' END,
  c.next_due_at, c.interval_seconds,
  CASE WHEN c.kind = 'reminder' THEN 1 END,
  CASE WHEN c.kind = 'reminder' AND c.status = 'done' THEN 1 ELSE 0 END,
  CASE WHEN c.kind = 'watch' AND c.target_id <> 'main-personal-agent' AND c.status = 'active' THEN 'waiting_on_human' ELSE c.status END,
  c.lookup_failures, c.last_checked_at, c.last_outcome, c.id, c.created_at, c.updated_at
FROM commitments c
JOIN threads t ON t.id = c.thread_id
JOIN channels ch ON ch.id = t.channel_id;

ALTER TABLE subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE proactive_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE event_matches ENABLE ROW LEVEL SECURITY;
ALTER TABLE run_commands ENABLE ROW LEVEL SECURITY;
