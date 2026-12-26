-- Display size of the media in the current version, as {"": [w, h], "1-photo.png": [w, h]}; "" is the file itself.
-- Pages use it to reserve space before the media loads.
ALTER TABLE shares ADD COLUMN dimensions TEXT NOT NULL DEFAULT '{}';
