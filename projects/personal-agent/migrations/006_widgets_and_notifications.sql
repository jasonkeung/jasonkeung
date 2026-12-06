CREATE INDEX IF NOT EXISTS messages_widget_latest
  ON messages (thread_id, (widget_meta->>'targetBlockId'), created_at DESC, id DESC)
  WHERE kind = 'widget_event' AND widget_meta IS NOT NULL;

ALTER TABLE thread_user_prefs
  ALTER COLUMN mute_level DROP NOT NULL,
  ALTER COLUMN mute_level DROP DEFAULT;

UPDATE thread_user_prefs
  SET mute_level = NULL
  WHERE mute_level = 'all';

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id text PRIMARY KEY,
  workspace_id text NOT NULL,
  user_id text NOT NULL,
  endpoint text NOT NULL,
  p256dh text NOT NULL,
  auth text NOT NULL,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, user_id, endpoint)
);

CREATE TABLE IF NOT EXISTS notifications (
  id text PRIMARY KEY,
  workspace_id text NOT NULL,
  user_id text NOT NULL,
  channel_id text NOT NULL REFERENCES channels(id),
  thread_id text REFERENCES threads(id),
  message_id text REFERENCES messages(id),
  kind text NOT NULL CHECK (kind IN ('thread_root', 'thread_reply', 'mention', 'widget_event', 'run_completed', 'run_failed')),
  title text NOT NULL,
  body text NOT NULL,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS notifications_user_unread ON notifications (workspace_id, user_id, read_at, created_at DESC);
