ALTER TABLE private_chat_members ADD COLUMN role TEXT NOT NULL DEFAULT 'member';
ALTER TABLE private_chat_members ADD COLUMN invited_by TEXT;
UPDATE private_chat_members SET role = 'owner' WHERE EXISTS (
    SELECT 1 FROM private_chat_groups g JOIN users u ON u.nostr_pubkey = g.founder
    WHERE g.id = private_chat_members.group_id AND u.id = private_chat_members.user_id
);

INSERT OR IGNORE INTO community_categories (id,name,position) VALUES ('start','Start here',-4);
INSERT OR IGNORE INTO community_channels (id,categoryId,name,position,readOnly) SELECT 'welcome',id,'Welcome & guide',0,1 FROM community_categories WHERE id='start' OR name='Start here' COLLATE NOCASE ORDER BY (id='start') DESC LIMIT 1;
INSERT OR IGNORE INTO community_channels (id,categoryId,name,position,readOnly) SELECT 'rules',id,'Community rules',1,1 FROM community_categories WHERE id='start' OR name='Start here' COLLATE NOCASE ORDER BY (id='start') DESC LIMIT 1;
INSERT OR IGNORE INTO community_channels (id,categoryId,name,position,readOnly) SELECT 'announcements',id,'Announcements',2,1 FROM community_categories WHERE id='start' OR name='Start here' COLLATE NOCASE ORDER BY (id='start') DESC LIMIT 1;
INSERT OR IGNORE INTO community_categories (id,name,position) VALUES ('community-chats','Community conversations',-3);
INSERT OR IGNORE INTO community_channels (id,categoryId,name,position,readOnly) SELECT 'general-chat',id,'General chat',0,0 FROM community_categories WHERE id='community-chats' OR name='Community conversations' COLLATE NOCASE ORDER BY (id='community-chats') DESC LIMIT 1;
INSERT OR IGNORE INTO community_channels (id,categoryId,name,position,readOnly) SELECT 'womens-group',id,'Women’s group',1,0 FROM community_categories WHERE id='community-chats' OR name='Community conversations' COLLATE NOCASE ORDER BY (id='community-chats') DESC LIMIT 1;
INSERT OR IGNORE INTO community_channels (id,categoryId,name,position,readOnly) SELECT 'mens-group',id,'Men’s group',2,0 FROM community_categories WHERE id='community-chats' OR name='Community conversations' COLLATE NOCASE ORDER BY (id='community-chats') DESC LIMIT 1;
INSERT OR IGNORE INTO community_categories (id,name,position) VALUES ('work-learning','Work & learning',-2);
INSERT OR IGNORE INTO community_channels (id,categoryId,name,position,readOnly) SELECT 'tech',id,'Tech',0,0 FROM community_categories WHERE id='work-learning' OR name='Work & learning' COLLATE NOCASE ORDER BY (id='work-learning') DESC LIMIT 1;
INSERT OR IGNORE INTO community_channels (id,categoryId,name,position,readOnly) SELECT 'ai-chat',id,'AI Chat',1,0 FROM community_categories WHERE id='work-learning' OR name='Work & learning' COLLATE NOCASE ORDER BY (id='work-learning') DESC LIMIT 1;
INSERT OR IGNORE INTO community_channels (id,categoryId,name,position,readOnly) SELECT 'economics-markets',id,'Economics & Markets',2,0 FROM community_categories WHERE id='work-learning' OR name='Work & learning' COLLATE NOCASE ORDER BY (id='work-learning') DESC LIMIT 1;
INSERT OR IGNORE INTO community_channels (id,categoryId,name,position,readOnly) SELECT 'content-creators',id,'Content Creators',3,0 FROM community_categories WHERE id='work-learning' OR name='Work & learning' COLLATE NOCASE ORDER BY (id='work-learning') DESC LIMIT 1;
INSERT OR IGNORE INTO community_channels (id,categoryId,name,position,readOnly) SELECT 'education',id,'Education',4,0 FROM community_categories WHERE id='work-learning' OR name='Work & learning' COLLATE NOCASE ORDER BY (id='work-learning') DESC LIMIT 1;
INSERT OR IGNORE INTO community_categories (id,name,position) VALUES ('clubs','Clubs & interests',-1);
INSERT OR IGNORE INTO community_channels (id,categoryId,name,position,readOnly) SELECT 'sports',id,'Sports',0,0 FROM community_categories WHERE id='clubs' OR name='Clubs & interests' COLLATE NOCASE ORDER BY (id='clubs') DESC LIMIT 1;
INSERT OR IGNORE INTO community_channels (id,categoryId,name,position,readOnly) SELECT 'health-wellness',id,'Health & Wellness',1,0 FROM community_categories WHERE id='clubs' OR name='Clubs & interests' COLLATE NOCASE ORDER BY (id='clubs') DESC LIMIT 1;
INSERT OR IGNORE INTO community_channels (id,categoryId,name,position,readOnly) SELECT 'book-club',id,'Book Club',2,0 FROM community_categories WHERE id='clubs' OR name='Clubs & interests' COLLATE NOCASE ORDER BY (id='clubs') DESC LIMIT 1;
INSERT OR IGNORE INTO community_channels (id,categoryId,name,position,readOnly) SELECT 'poker',id,'Poker',3,0 FROM community_categories WHERE id='clubs' OR name='Clubs & interests' COLLATE NOCASE ORDER BY (id='clubs') DESC LIMIT 1;
UPDATE community_channels SET categoryId = COALESCE((SELECT id FROM community_categories WHERE name='Start here' COLLATE NOCASE LIMIT 1),categoryId), position=4
WHERE id='introductions' AND categoryId='general' AND revision=0
AND NOT EXISTS (SELECT 1 FROM buildy_policies WHERE scope='category:general');
UPDATE community_channels SET archived=true WHERE id='events' AND name='meetups' AND revision=0;
