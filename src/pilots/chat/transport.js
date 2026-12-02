import { finalizeEvent, getPublicKey, verifyEvent, getEventHash } from 'nostr-tools/pure';
import { unwrapEvent, wrapEvent } from 'nostr-tools/nip17';
import { wrapManyEvents } from 'nostr-tools/nip59';
import { channelGroupKey, hexToBytes } from '@/concord/lib/derive';
import { buildRumor, channelBindingTags, checkChannelBinding, openWrap, sealRumor, wrapSeal } from '@/concord/lib/stream';

// Fixed, disposable test identities and room keys for the loopback simulator build.
const key = (digit) => hexToBytes(digit.repeat(64));
const people = [['You', '2'], ['Lucía', '3'], ['Mateo', '4']].map(([name, digit]) => {
    const secret = key(digit);
    return { name, secret, pubkey: getPublicKey(secret) };
});
const [self, lucia, mateo] = people;
export const communityRooms = [
    ['events', 'meetups'], ['introductions', 'introductions'], ['business', 'business'],
    ['farms', 'farms'], ['building-projects', 'building-projects'], ['staff', 'staff'],
].map(([id, name], i) => ({ id, name, channelId: (i + 1).toString().padStart(64, '0') }));
export const privateRooms = [lucia, mateo].map(({ name, pubkey }) => ({ id: pubkey, name }));
export const ownPubkey = self.pubkey;
const groups = communityRooms.map((room) => channelGroupKey(key(room.id === 'staff' ? '6' : '5'), hexToBytes(room.channelId), 0n));
const findTag = (event, tag) => event.tags.find(([name]) => name === tag)?.[1];
const nameOf = (pubkey) => people.find((person) => person.pubkey === pubkey)?.name;

function commentTags(parent) {
    return ['K', 'E', 'P', 'k', 'e', 'p'].map((name) => {
        const value = { k: String(parent.kind), e: parent.id, p: parent.author }[name.toLowerCase()];
        return name.toLowerCase() === 'e' ? [name, value, '', parent.author] : [name, value];
    });
}

async function communityEvent(room, content, person, ms, parent) {
    const group = groups[communityRooms.indexOf(room)];
    const tags = channelBindingTags(room.channelId, 0n);
    if (parent) tags.push(...commentTags(parent));
    const rumor = buildRumor({ kind: parent ? 1111 : 9, content, pubkey: person.pubkey, ms, tags });
    const seal = await sealRumor(rumor, 20013, group, { signEvent: async (event) => finalizeEvent(event, person.secret) });
    return wrapSeal(seal, group);
}

function decode(event) {
    if (!verifyEvent(event)) return null;
    const index = groups.findIndex((group) => group.pk === event.pubkey);
    if (index !== -1) {
        const opened = openWrap(event, groups[index]);
        const room = communityRooms[index];
        checkChannelBinding(opened, room.channelId, 0n);
        if (![9, 1111].includes(opened.kind) || !nameOf(opened.author)) return null;
        return {
            room: room.id, id: opened.rumorId, kind: opened.kind, author: opened.author,
            name: nameOf(opened.author), content: opened.content, time: opened.ms,
            parent: opened.kind === 1111 ? findTag(opened, 'E') : undefined,
        };
    }
    const dm = unwrapEvent(event, self.secret);
    if (dm.kind !== 14 || dm.id !== getEventHash(dm) || !nameOf(dm.pubkey)) return null;
    const partner = dm.pubkey === self.pubkey ? findTag(dm, 'p') : dm.pubkey;
    if (!privateRooms.some((room) => room.id === partner)) return null;
    return { room: partner, id: dm.id, author: dm.pubkey, name: nameOf(dm.pubkey), content: dm.content, time: dm.created_at * 1000 };
}

export function connectChat(onMessage, onStatus) {
    const url = new URL(import.meta.env.VITE_NOSTR_RELAY);
    if (!['127.0.0.1', 'localhost'].includes(url.hostname)) throw new Error('The simulator pilot requires a loopback relay.');
    const socket = new WebSocket(url);
    const pending = new Map();
    const roomsSeen = new Set();
    const send = (frame) => socket.send(JSON.stringify(frame));
    const closePending = () => {
        for (const finish of pending.values()) finish('Connection closed.');
    };
    function publish(event) {
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => finish('The relay did not acknowledge this message.'), 5000);
            function finish(error) {
                clearTimeout(timer);
                pending.delete(event.id);
                if (error) reject(new Error(error));
                else resolve();
            }
            if (socket.readyState !== WebSocket.OPEN) { finish('The local relay is offline.'); return; }
            pending.set(event.id, finish);
            send(['EVENT', event]);
        });
    }
    async function publishCommunity(room, content, person = self, time = Date.now(), parent) {
        const event = await communityEvent(room, content, person, time, parent);
        const message = decode(event);
        await publish(event);
        return message;
    }
    async function seed() {
        const start = Date.now() - 30 * 60 * 1000;
        if (!roomsSeen.has('events')) {
            const root = await publishCommunity(communityRooms[0], 'Where are we meeting for the next BIES meetup?', lucia, start);
            await publishCommunity(communityRooms[0], 'Let’s use the courtyard by the main entrance.', mateo, start + 120000, root);
        }
        if (!roomsSeen.has('staff')) await publishCommunity(communityRooms[5], 'The event checklist is ready for the team to review.', mateo, start + 180000);
        if (!roomsSeen.has(lucia.pubkey)) await publish(wrapEvent(lucia.secret, { publicKey: self.pubkey }, 'Are you going to the next meetup?'));
    }
    socket.onopen = () => send(['REQ', 'bies-demo', { kinds: [1059], authors: groups.map((group) => group.pk) }, { kinds: [1059], '#p': [self.pubkey] }]);
    socket.onmessage = ({ data }) => {
        const [verb, entry, value, reason] = JSON.parse(data);
        if (verb === 'OK') pending.get(entry)?.(value ? null : reason || 'The relay rejected this message.');
        if (verb === 'EVENT') {
            try {
                const message = decode(value);
                if (message) { roomsSeen.add(message.room); onMessage(message); }
            } catch { /* An unreadable event does not belong to this demo. */ }
        }
        if (verb === 'EOSE') seed().then(() => onStatus('ready'), () => onStatus('offline'));
    };
    socket.onerror = () => onStatus('offline');
    socket.onclose = () => { closePending(); onStatus('offline'); };
    return {
        close() { socket.onclose = closePending; socket.onerror = null; socket.close(); },
        sendCommunity: (room, content, parent) => publishCommunity(room, content, self, Date.now(), parent),
        async sendPrivate(room, content) {
            const rumor = { kind: 14, content, tags: [['p', room.id]], created_at: Math.floor(Date.now() / 1000) };
            const wraps = wrapManyEvents(rumor, self.secret, [self.pubkey, room.id]);
            await Promise.all(wraps.map(publish));
        },
    };
}
