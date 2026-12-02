CREATE TABLE "community_categories" (
  "id" TEXT NOT NULL PRIMARY KEY, "name" TEXT NOT NULL, "position" INTEGER NOT NULL DEFAULT 0, "revision" INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX "community_categories_name_key" ON "community_categories"("name" COLLATE NOCASE);
CREATE TABLE "community_channels" (
  "id" TEXT NOT NULL PRIMARY KEY, "categoryId" TEXT NOT NULL REFERENCES "community_categories"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "name" TEXT NOT NULL, "topic" TEXT NOT NULL DEFAULT '', "position" INTEGER NOT NULL DEFAULT 0,
  "staffOnly" BOOLEAN NOT NULL DEFAULT false, "readOnly" BOOLEAN NOT NULL DEFAULT false, "archived" BOOLEAN NOT NULL DEFAULT false,
  "revision" INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX "community_channels_name_key" ON "community_channels"("name" COLLATE NOCASE);
INSERT INTO "community_categories" ("id","name","position") VALUES ('general','General',10),('topics','Topics',20),('team','Team',30);
INSERT INTO "community_channels" ("id","categoryId","name","position","staffOnly") VALUES
 ('introductions','general','introductions',10,false),('events','general','meetups',20,false),
 ('business','topics','business',10,false),('farms','topics','farms',20,false),('building-projects','topics','building-projects',30,false),('staff','team','staff',10,true);
ALTER TABLE "community_messages" ADD COLUMN "pinnedAt" DATETIME;
ALTER TABLE "community_messages" ADD COLUMN "removedAt" DATETIME;
