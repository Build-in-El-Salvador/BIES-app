-- Explorer: a decision the team took out of Buildy's score (a test application,
-- say), and who did. The application itself stays as it is; clearing these puts
-- the decision back in the score.
ALTER TABLE explorer_applications ADD COLUMN score_removed_at DATETIME;
ALTER TABLE explorer_applications ADD COLUMN score_removed_by_id TEXT;
