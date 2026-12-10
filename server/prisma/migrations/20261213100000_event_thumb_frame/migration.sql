-- An event's cover, cropped square for lists (as directory_listings.thumb_frame).
ALTER TABLE events ADD COLUMN thumb_frame TEXT NOT NULL DEFAULT '';
