-- Default expiry applied to new links when no explicit expiry is given ("24h", "7d", "30d", "90d", or "never").
-- NULL falls back to "7d".
ALTER TABLE site_settings ADD COLUMN default_expiry TEXT;
