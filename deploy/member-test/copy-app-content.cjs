/* global process, console */
// Copies visible content between compatible BIES schemas. The source is opened
// read-only. The target preserves its accounts, local edits, grants and chats.
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const fields = {
    users: 'id nostr_pubkey created_at updated_at',
    profiles: 'id user_id name first_name last_name avatar banner cover_frame bio title company roles location skills website twitter linkedin github instagram custom_links hidden_sections tags experience bies_projects custom_sections show_experience looking_for privacy is_public created_at updated_at',
    directory_listings: 'id type name category hours about photo cover_frame logo photos location phone whatsapp email website instagram languages btc_accepted products practices skills best_for pricing comment map_url is_own_business added_as is_official base_score reputation_score vouch_count downvote_count is_certified certified_at status is_published is_featured owner_id member_user_id created_at updated_at',
    directory_endorsements: 'id listing_id user_id vote comment created_at updated_at',
    listing_team_members: 'id listing_id user_id created_at',
    talent_listings: 'id user_id title category about skills work_types available remote location rate btc_accepted languages photo cover_frame works whatsapp email website created_at updated_at',
    projects: 'id owner_id type kind title description category stage price revenue pay location remote btc_accepted photos whatsapp email closes_on closed_at thumbnail cover_frame demo_url website_url tags custom_sections team_info owner_role status is_published is_featured created_at updated_at',
    events: 'id host_id title description category visibility location is_online start_date end_date thumbnail cover_frame card_image card_frame share_frame ticket_url max_attendees is_published is_featured is_official is_endorsed tags location_name location_address location_map_url custom_sections host_listing_id venue_listing_id price_label bitcoin_url repeat repeat_until created_at updated_at',
};
const userFields = new Set(['owner_id','user_id','member_user_id','host_id']);
const mediaFields = new Set(['avatar','banner','photo','logo','thumbnail','card_image','photos','works','team_info','description','about','custom_sections','bies_projects']);
function contentMedia(value) {
    // Only public upload paths. In prose/HTML/JSON only rewrite a relative URL
    // at the start or after a delimiter, never one within an existing URL.
    return value.replace(/(^|[\s"'(=])\/uploads\/public\//g, '$1https://app.buildinelsalvador.com/uploads/public/');
}

function readContent(db) {
    const flags = JSON.parse(db.prepare("SELECT feature_flags FROM site_settings WHERE id='default'").get()?.feature_flags || '{}');
    const active = "SELECT id FROM users WHERE is_banned=0 AND deleted_at IS NULL AND id NOT IN (SELECT blocker_id FROM blocks UNION SELECT blocked_id FROM blocks)";
    const read = (table, where) => db.prepare('SELECT '+fields[table].split(' ').join(', ')+' FROM '+table+' WHERE '+where).all();
    const listings = "is_published=1 AND status='active' AND type IN ('FARM','PROVIDER') AND owner_id IN ("+active+") AND (member_user_id IS NULL OR member_user_id IN ("+active+"))";
    const data = {};
    data.profiles = read('profiles','is_public=1 AND user_id IN ('+active+')');
    for (const profile of data.profiles) {
        const privacy = JSON.parse(profile.privacy || '{}');
        const hidden = JSON.parse(profile.hidden_sections || '[]');
        if (privacy.location === 'ONLY_ME') profile.location='';
        if (privacy.links === 'ONLY_ME' || hidden.includes('links')) {
            for (const key of ['website','twitter','linkedin','github','instagram']) profile[key]='';
            profile.custom_links='[]';
        }
        if (privacy.details === 'ONLY_ME') {
            for (const key of ['skills','tags','experience','bies_projects','custom_sections','looking_for']) profile[key]='[]';
        }
        for (const [section,key] of [['projects','bies_projects'],['tags','tags'],['custom','custom_sections']]) {
            if (hidden.includes(section)) profile[key]='[]';
        }
        if (!profile.show_experience) profile.experience='[]';
    }
    data.directory_listings = flags.directories === false ? [] : read('directory_listings',listings);
    data.directory_endorsements = flags.directories === false ? [] : read('directory_endorsements','user_id IN ('+active+') AND listing_id IN (SELECT id FROM directory_listings WHERE '+listings+')');
    data.listing_team_members = flags.directories === false ? [] : read('listing_team_members', 'user_id IN ('+active+') AND listing_id IN (SELECT id FROM directory_listings WHERE '+listings+')');
    data.talent_listings = flags.talent === false ? [] : read('talent_listings','user_id IN ('+active+')');
    data.projects = flags.projects === false ? [] : read('projects',"is_published=1 AND status='active' AND owner_id IN ("+active+')');
    data.events = flags.events === false ? [] : read('events',"is_published=1 AND visibility IN ('PUBLIC','LIMITED_SPACES') AND called_off_at IS NULL AND host_id IN ("+active+')');
    const listingIds = new Set(data.directory_listings.map(row => row.id));
    for (const event of data.events) for (const fk of ['host_listing_id','venue_listing_id']) if (!listingIds.has(event[fk])) event[fk]=null;
    const owners = new Set();
    for (const rows of Object.values(data)) for (const row of rows) for (const [key,value] of Object.entries(row)) {
        if (userFields.has(key) && value) owners.add(value);
        if (mediaFields.has(key) && typeof value === 'string') row[key]=contentMedia(value);
    }
    const lookup = db.prepare('SELECT '+fields.users.split(' ').join(', ')+' FROM users WHERE id=?');
    data.users = [...owners].map(id => lookup.get(id));
    return { version: 1, data };
}

function importContent(db, packet) {
    if (packet.version !== 1 || !packet.data) throw Error('Unexpected content format');
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='chat_attachments'").get()) throw Error('Expected the newer member database');
    const data = packet.data;
    const ids = new Map();
    const counts = {};
    db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=10000; BEGIN IMMEDIATE');
    try {
        for (const [table, allow] of Object.entries(fields)) {
            const columns=allow.split(' ');
            const insert = db.prepare('INSERT INTO '+table+' ('+columns.join(',')+') VALUES ('+columns.map(()=>'?').join(',')+')');
            counts[table]=0;
            for (const original of data[table]) {
                const row={...original};
                if (table === 'users') {
                    const existing=db.prepare('SELECT id FROM users WHERE nostr_pubkey=?').get(row.nostr_pubkey);
                    ids.set(row.id, existing?.id || row.id);
                    if (existing) continue;
                    if (db.prepare('SELECT 1 FROM users WHERE id=?').get(row.id)) throw Error('Conflicting member identities');
                }
                for (const key of userFields) if (row[key]) {
                    if (!ids.has(row[key])) throw Error('Missing member reference');
                    row[key]=ids.get(row[key]);
                }
                if (table === 'profiles' && db.prepare('SELECT 1 FROM profiles WHERE user_id=?').get(row.user_id)) continue;
                if (db.prepare('SELECT 1 FROM '+table+' WHERE id=?').get(row.id)) continue;
                insert.run(...columns.map(key => row[key]));
                counts[table]++;
            }
        }
        if (db.prepare('PRAGMA foreign_key_check').get()) throw Error('Invalid imported relation');
        db.exec('COMMIT');
    } catch (err) { db.exec('ROLLBACK'); throw err; }
    return counts;
}

const publicFile = /https:\/\/app\.buildinelsalvador\.com\/uploads\/public\/([A-Za-z0-9_-]+\.[A-Za-z0-9]+)(?![\w./-])/g;

// Switch only unchanged imported fields, after verifying the bytes at the
// destination. Local edits, third-party covers and private files stay separate.
function relinkMedia(db, packet, directory, base, hashes) {
    if (!['https://staging.buildinelsalvador.com/member-preview','http://127.0.0.1:18974'].includes(base)) throw Error('Unexpected preview origin');
    const verified=new Set();
    db.exec('PRAGMA busy_timeout=10000; BEGIN IMMEDIATE');
    try {
        for (const [table, columns] of Object.entries(fields)) {
            for (const row of packet.data[table]) for (const column of columns.split(' ').filter(key=>mediaFields.has(key))) {
                const from=row[column];
                if (typeof from !== 'string') continue;
                const to=from.replace(publicFile,(_url, name)=>{
                    if (!verified.has(name)) {
                        const file=path.join(directory,name);
                        if (!fs.lstatSync(file).isFile() || createHash('sha256').update(fs.readFileSync(file)).digest('hex') !== hashes[name]) throw Error('Public media verification failed');
                        verified.add(name);
                    }
                    return base+'/uploads/public/'+name;
                });
                if (to!==from) db.prepare('UPDATE '+table+' SET '+column+'=? WHERE id=? AND '+column+'=?').run(to,row.id,from);
            }
        }
        db.exec('COMMIT');
        return verified.size;
    } catch (error) { db.exec('ROLLBACK'); throw error; }
}

module.exports={readContent,importContent,relinkMedia};
if (!module.parent) {
    const [operation, dbPath, file, directory, base, manifest] = process.argv.slice(2);
    if (operation === 'export') {
        const db=new DatabaseSync(dbPath,{readOnly:true});
        db.exec('BEGIN');
        try { process.stdout.write(JSON.stringify(readContent(db))); } finally { db.close(); }
    } else if (operation === 'import' && dbPath !== '/app/data/bies.db') {
        const db=new DatabaseSync(dbPath);
        try { console.log(JSON.stringify(importContent(db,JSON.parse(fs.readFileSync(file,'utf8'))))); } finally { db.close(); }
    } else if (operation === 'media' && dbPath !== '/app/data/bies.db') {
        const db=new DatabaseSync(dbPath);
        try { console.log('Verified preview media files:', relinkMedia(db,JSON.parse(fs.readFileSync(file,'utf8')),directory,base,JSON.parse(fs.readFileSync(manifest,'utf8')))); } finally { db.close(); }
    } else { throw Error('Expected export, import or media'); }
}
