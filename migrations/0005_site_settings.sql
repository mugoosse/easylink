-- Optional owner overrides for display name, first name, and website set from /admin/settings.
-- NULL falls back to the Worker vars from wrangler.jsonc.
CREATE TABLE site_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  owner_name TEXT,
  owner_first_name TEXT,
  owner_url TEXT,
  updated_at INTEGER NOT NULL
);
