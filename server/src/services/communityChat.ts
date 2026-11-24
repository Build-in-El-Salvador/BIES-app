import crypto from 'node:crypto';
import { finalizeEvent, generateSecretKey, getPublicKey, getEventHash, verifyEvent, type Event, type EventTemplate } from 'nostr-tools/pure';
import { v2 } from 'nostr-tools/nip44';
import { config } from '../config';
import { signAsHostedUser } from './hostedSigner.service';
import { decryptPrivateKeyAsync } from './crypto.service';
import prisma from '../lib/prisma';

export const hash = (value: string) => crypto.createHash('sha256').update(value).digest('hex');
const roomId = (room: string) => hash('bies-channel:' + room);
function streamKey(room: string) {
    // Only the staging service holds channel keys. All history reads pass through current membership.
    const sk = crypto.createHmac('sha256', config.encryptionSecret).update('bies-concord:' + roomId(room)).digest();
    const pk = getPublicKey(sk);
    return { sk, pk, shared: v2.utils.getConversationKey(sk, pk) };
}
type Rumor = { id: string; kind: number; pubkey: string; tags: string[][]; created_at: number; content: string };
export function roomRumor(room: string, pubkey: string, content: string, ms: number, nonce: string, parent?: {id: string; author: string}, fileTags: string[][] = []) {
    const tags = [['channel', roomId(room)], ['epoch', '0'], ['ms', String(ms % 1000)], ['client', nonce], ...fileTags];
    if (parent) tags.push(['K','9'], ['E',parent.id,'',parent.author], ['P',parent.author], ['k','9'], ['e',parent.id,'',parent.author], ['p',parent.author]);
    const data = { kind: parent ? 1111 : 9, pubkey, content, tags, created_at: Math.floor(ms / 1000) };
    return { ...data, id: getEventHash(data) };
}
export function roomSeal(room: string, rumor: Rumor): EventTemplate {
    return { kind: 20013, tags: [], created_at: rumor.created_at,
        content: v2.encrypt(JSON.stringify(rumor), streamKey(room).shared) };
}
export function validRoomSeal(room: string, rumor: Rumor, seal: Event): boolean {
    try {
        if (!verifyEvent(seal) || seal.pubkey !== rumor.pubkey || seal.kind !== 20013 || seal.tags.length ||
            seal.created_at !== rumor.created_at) return false;
        const inside = JSON.parse(v2.decrypt(seal.content, streamKey(room).shared));
        return inside.id === rumor.id && getEventHash(inside) === rumor.id;
    } catch { return false; }
}
export function roomWrap(room: string, seal: Event): Event {
    const { shared, sk } = streamKey(room);
    return finalizeEvent({ kind: 1059, tags: [['p', getPublicKey(generateSecretKey())]],
        created_at: Math.floor(Date.now() / 1000), content: v2.encrypt(JSON.stringify(seal), shared) }, sk);
}
export function readRoom(room: string, envelope: string): Rumor {
    const { shared, pk } = streamKey(room);
    const wrap = JSON.parse(envelope);
    if (wrap.kind !== 1059 || wrap.pubkey !== pk || !verifyEvent(wrap)) throw Error('Invalid room envelope');
    const seal = JSON.parse(v2.decrypt(wrap.content, shared));
    const rumor = JSON.parse(v2.decrypt(seal.content, shared));
    if (!validRoomSeal(room, rumor, seal) || !rumor.tags.some((t: string[]) => t[0] === 'channel' && t[1] === roomId(room))) throw Error('Invalid channel seal');
    return rumor;
}
export function validWrap(wrap: Event, recipient: string): boolean {
    try {
        return wrap.kind === 1059 && wrap.content.length < 42000 && wrap.tags.length === 1 &&
            wrap.tags[0][0] === 'p' && wrap.tags[0][1] === recipient && verifyEvent(wrap);
    } catch { return false; }
}
export async function hostedKey(userId: string): Promise<Buffer | null> {
    const user = await prisma.user.findUnique({where:{id:userId},select:{encryptedPrivkey:true,nostrPubkey:true,isBanned:true,deletedAt:true}});
    if (!user?.encryptedPrivkey || user.isBanned || user.deletedAt) return null;
    const key = Buffer.from(await decryptPrivateKeyAsync(user.encryptedPrivkey), 'hex');
    if (getPublicKey(key) !== user.nostrPubkey) { key.fill(0); throw Error('Invalid account key'); }
    return key;
}
export async function hostedDM(key: Buffer, userId: string, rumor: Rumor, to: string) {
    const seal = await signAsHostedUser(userId, { kind: 13, tags: [], created_at: rumor.created_at,
        content: v2.encrypt(JSON.stringify(rumor), v2.utils.getConversationKey(key, to)) }, 'server');
    if (!seal) throw Error('Signing unavailable');
    const ephemeral = generateSecretKey();
    try {
        return finalizeEvent({kind:1059,tags:[['p',to]],created_at:rumor.created_at - crypto.randomInt(172800),
            content:v2.encrypt(JSON.stringify(seal),v2.utils.getConversationKey(ephemeral,to))},ephemeral);
    } finally { ephemeral.fill(0); }
}
export function openHostedDM(key: Buffer, wrap: Event, author: string, recipient: string, group?: string) {
    if (!validWrap(wrap, getPublicKey(key))) throw Error('Invalid envelope');
    const seal = JSON.parse(v2.decrypt(wrap.content, v2.utils.getConversationKey(key, wrap.pubkey)));
    if (seal.kind !== 13 || seal.pubkey !== author || !verifyEvent(seal)) throw Error('Invalid sender');
    const rumor = JSON.parse(v2.decrypt(seal.content, v2.utils.getConversationKey(key, seal.pubkey)));
    if (rumor.tags.find((t: string[]) => t[0] === 'group')?.[1] !== group || ![14,15].includes(rumor.kind) || rumor.pubkey !== author || getEventHash(rumor) !== rumor.id ||
        !rumor.tags.some((t: string[]) => t[0] === 'p' && t[1] === recipient)) throw Error('Invalid message');
    return rumor.kind===15 ? {fileTags:rumor.tags,content:'Attachment'} : {content:rumor.content};
}
