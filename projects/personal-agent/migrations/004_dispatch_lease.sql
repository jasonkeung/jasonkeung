ALTER TABLE runs
  ADD COLUMN IF NOT EXISTS dispatch_owner text,
  ADD COLUMN IF NOT EXISTS dispatch_lease_expires_at timestamptz;
