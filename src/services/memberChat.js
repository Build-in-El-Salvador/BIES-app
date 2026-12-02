import { getEventHash, verifyEvent, generateSecretKey, getPublicKey, finalizeEvent } from 'nostr-tools/pure';
import { v2 } from 'nostr-tools/nip44';
import { nostrSigner } from './nostrSigner';
import { communityApi } from './api';

import { phoneDeliveryQueue } from './deviceAttachments';
import { readAttachment } from './privateAttachment';

async function giftWrap(rumor, to) {
    const seal = await nostrSigner.signEvent({ kind:13,tags:[],created_at:rumor.created_at,
        content: await nostrSigner.nip44.encrypt(to, JSON.stringify(rumor)) });
    const key = generateSecretKey();
    try {
        return finalizeEvent({kind:1059,tags:[['p',to]],created_at:rumor.created_at,
            content:v2.encrypt(JSON.stringify(seal),v2.utils.getConversationKey(key,to))},key);
    } finally { key.fill(0); }
}
export async function readDirect(row, pubkey) {
    const wrap = row.envelope;
    if (wrap.kind !== 1059 || !verifyEvent(wrap) || wrap.tags[0]?.[1] !== pubkey) throw Error('Invalid envelope');
    const seal = JSON.parse(await nostrSigner.nip44.decrypt(wrap.pubkey,wrap.content));
    if (seal.kind !== 13 || !verifyEvent(seal) || seal.pubkey !== row.author) throw Error('Invalid seal');
    const rumor = JSON.parse(await nostrSigner.nip44.decrypt(seal.pubkey,seal.content));
    if (rumor.tags.find(tag=>tag[0]==='group')?.[1] !== row.group || ![14,15].includes(rumor.kind) || rumor.pubkey !== seal.pubkey || rumor.id !== getEventHash(rumor) ||
        !rumor.tags.some(tag => tag[0] === 'p' && tag[1] === row.recipient)) throw Error('Invalid message');
    return rumor.kind===15 ? {...row,fileTags:rumor.tags} : {...row,content:rumor.content};
}

// Whether message a comes before b (time, then id, as the server orders them).
const before = (a, b) => a.time < b.time || (a.time === b.time && a.id < b.id);
// The oldest message.
const older = (a, b) => (before(b, a) ? b : a);

export function memberTransport(user, direct, onDirectory, onMessage, onStatus, replace) {
    let closed = false, timer, inFlight, activeRoom, latest = [], latestMore = false;
    const decoded = new Map();
    const pending = new Map();
    // Earlier pages of a conversation (FP-5): the room's messages from the
    // oldest loaded one up to the newest, kept joined to each refresh so new
    // messages don't push the loaded ones out.
    const pages = new Map();
    const deliveries = direct && phoneDeliveryQueue(user.nostrPubkey);
    const view = () => (direct ? {view:'direct',groups:'1'} : {view:'channels'});
    function withPages(next) {
        const ids = new Set(next.map(m => m.id));
        const out = [...next];
        for (const [room, page] of pages) {
            // More than a window of new messages since the last refresh: a gap, start again.
            if (!page.list.some(m => ids.has(m.id))) { pages.delete(room); continue; }
            const mine = next.filter(m => m.room === room);
            const oldest = mine.length ? mine.reduce(older) : null;
            // From the window's oldest message on, the server's answer is the truth
            // (a removed post goes); anything older stays as loaded.
            page.list = page.list.filter(m => ids.has(m.id) || (oldest && before(m, oldest)));
            const known = new Set(page.list.map(m => m.id));
            for (const m of mine) if (!known.has(m.id)) page.list.push(m);
            for (const m of page.list) if (!ids.has(m.id)) out.push(m);
        }
        return out;
    }
    const moreFor = (room) => (pages.has(room) ? pages.get(room).more : latestMore);
    async function fetchHistory() {
        const { messages, directory, more } = await communityApi.read('history', {...view(),...(activeRoom && {room:activeRoom})});
        const next = await decode(messages);
        if (closed || !next) return;
        latest = next; latestMore = Boolean(more);
        if (deliveries) deliveries.update(next);
        if (directory) onDirectory(directory);
        replace(withPages(next), activeRoom ? {room:activeRoom, more:moreFor(activeRoom)} : null);
        onStatus('ready');
    }
    // The open conversation's earlier messages, a page at a time. True while there are more.
    async function loadOlder(room) {
        if (closed || room !== activeRoom) return false;
        const page = pages.get(room);
        const shown = latest.filter(m => m.room === room);
        const pool = [...shown, ...(page?.list || [])];
        if (!pool.length) return false;
        const oldest = pool.reduce(older);
        const { messages, more } = await communityApi.read('history', {...view(), room, before:oldest.time+':'+oldest.id});
        const list = await decode(messages);
        if (closed || !list) return false;
        // The page holds what's shown plus what was loaded, so it stays joined to later refreshes.
        const seen = new Set();
        const joined = [...shown, ...(page?.list || []), ...list].filter(m => !seen.has(m.id) && seen.add(m.id));
        pages.set(room, {list:joined, more:Boolean(more)});
        replace(withPages(latest), {room, more:Boolean(more)});
        return Boolean(more);
    }
    async function decode(messages) {
        const next = [];
        for (const row of messages) {
            if (closed) return null;
            let msg = row.envelope ? decoded.get(row.id) : row;
            if (!msg) {
                try { msg = row.envelope ? await readDirect(row,user.nostrPubkey) : row; }
                catch { continue; }
                decoded.set(row.id,msg);
            }
            if (msg.fileTags) {
                try {
                    const attachment=readAttachment(msg.fileTags,row.attachmentId);
                    msg={...msg,attachment,content:attachment.label};
                } catch { msg={...msg,content:'Attachment unavailable'}; }
            }
            next.push(row.envelope ? { ...msg, unread:row.unread, attachmentSaved:row.attachmentSaved } : msg);
        }
        return next;
    }
    async function sync() {
        if (closed) return;
        clearTimeout(timer);
        if (inFlight) return inFlight;
        inFlight = fetchHistory().catch(err => {
            if (!closed) { if (err.status === 401 || err.status === 403) {decoded.clear(); pages.clear(); latest = []; replace([], null);} onStatus('offline'); }
        }).finally(() => {
            inFlight = null;
            if (!closed) timer = setTimeout(sync,12000);
        });
        return inFlight;
    }
    async function refresh() {
        if (inFlight) await inFlight;
        await sync();
    }
    sync();
    const focus = () => { if (document.visibilityState === 'visible') sync(); };
    document.addEventListener('visibilitychange',focus);
    if (direct) window.addEventListener('bies:direct-message', focus);
    const reading = new Set();
    async function markDirectRead(ids) {
        const fresh = ids.filter(id => !reading.has(id));
        if (!fresh.length || closed) return;
        fresh.forEach(id => reading.add(id));
        try {
            await communityApi.write('direct/read', {ids:fresh});
            if (!closed) {
                window.dispatchEvent(new Event('bies:notifications-changed'));
                await refresh();
            }
            return true;
        } catch { return false; } // The next history refresh retries unread messages.
        finally { fresh.forEach(id => reading.delete(id)); }
    }
    async function send(room,content,parent,dm,file) {
        const key = JSON.stringify([room.id,content,parent?.id,file?.id,room.recipients]);
        let body = pending.get(key);
        if (!body) {
            body = {ms:Date.now(),nonce:crypto.randomUUID()};
            if (file) body.attachmentId=file.id;
            if (dm && room.group) {
                body.recipients = [...room.recipients].sort();
                if (user.hostedKey) Object.assign(body,file?{fileTags:file.tags}:{content});
                else {
                    const rumor = {kind:file?15:14,pubkey:user.nostrPubkey,content,created_at:Math.floor(body.ms/1000),
                        tags:[...body.recipients.map(k=>['p',k]),['group',room.id],['client',body.nonce],...(file?.tags || [])]};
                    rumor.id=getEventHash(rumor);
                    // Signers may prompt. Keep the recipient approvals in order.
                    body.copies=[];
                    for (const pk of body.recipients) body.copies.push(await giftWrap(rumor,pk));
                }
            } else if (dm) {
                body.recipient = room.id;
                if (user.hostedKey) Object.assign(body,file?{fileTags:file.tags}:{content});
                else {
                    const rumor = {kind:file?15:14,pubkey:user.nostrPubkey,content,created_at:Math.floor(body.ms/1000),tags:[['p',room.id],['client',body.nonce],...(file?.tags || [])]};
                    rumor.id=getEventHash(rumor);
                    body.incoming=await giftWrap(rumor,room.id);
                    body.outgoing=room.id===user.nostrPubkey ? body.incoming : await giftWrap(rumor,user.nostrPubkey);
                }
            } else {
                if (file) body.fileTags=file.tags;
                else body.content=content;
                if (parent) body.parent=parent.id;
                if (!user.hostedKey) body.seal=await nostrSigner.signEvent(await communityApi.write('rooms/'+room.id+'/prepare',body));
            }
            pending.set(key,body);
        }
        try {
            const path = room.group ? 'groups/'+room.id+'/send' : dm ? 'direct' : 'rooms/'+room.id+'/send';
            await communityApi.write(path,body);
        } catch(error) {
            if (room.group && [403,409].includes(error.status)) {
                pending.delete(key);
                await refresh();
            }
            throw error;
        }
        pending.delete(key);
        if (inFlight) await inFlight;
        await sync();
    }
    // The open channel or conversation: the server sends its own newest messages too.
    function setRoom(id) {
        if (id===activeRoom) return;
        activeRoom=id;
        if (id) refresh();
    }
    return {refresh, markDirectRead, setRoom, setDirectRoom:setRoom, loadOlder, close() {closed=true; if (deliveries) deliveries.close(); clearTimeout(timer); decoded.clear(); pending.clear(); pages.clear(); document.removeEventListener('visibilitychange',focus); window.removeEventListener('bies:direct-message',focus);},
        sendCommunity:(room,content,parent,file)=>send(room,content,parent,false,file),
        sendPrivate:(room,content,file)=>send(room,content,null,true,file)};
}
