-- A listing's cover photo has two framings: the banner on its page (cover_frame)
-- and the square thumbnail in lists (thumb_frame), "x,y,w,h" in % of the photo.
ALTER TABLE directory_listings ADD COLUMN thumb_frame TEXT NOT NULL DEFAULT '';
