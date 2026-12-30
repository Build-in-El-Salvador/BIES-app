-- An opportunity's cover (its first photo) and a talent's cover, cropped square
-- for lists (as directory_listings.thumb_frame and events.thumb_frame).
ALTER TABLE projects ADD COLUMN thumb_frame TEXT NOT NULL DEFAULT '';
ALTER TABLE talent_listings ADD COLUMN thumb_frame TEXT NOT NULL DEFAULT '';
