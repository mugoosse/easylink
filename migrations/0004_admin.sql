-- Owner browser sign-in password and lockout state (at most one row).
CREATE TABLE admin (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER,
  updated_at INTEGER NOT NULL
);

-- Short-lived, single-use setup and sign-in links. Only the SHA-256 hash of the token is stored,
-- bound to the current API token and admin password version via scope_hash.
CREATE TABLE admin_links (
  token_hash TEXT PRIMARY KEY NOT NULL,
  scope_hash TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK (purpose IN ('setup', 'login')),
  expires_at INTEGER NOT NULL
);
