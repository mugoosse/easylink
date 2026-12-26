-- Each upload gets its own folder in R2. This names the one being served.
ALTER TABLE shares ADD COLUMN version TEXT NOT NULL DEFAULT '';
-- 1 while a delete is in progress. Such a share no longer exists for anyone.
ALTER TABLE shares ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0, 1));
