import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { finalizeEvent, getPublicKey } from 'nostr-tools/pure';
import type { CommunityChannel, Prisma } from '@prisma/client';
import { memberTestServer } from './memberAccess';
import { roomRumor, roomSeal, roomWrap } from './communityChat';
import { channelNotices } from './communityAlerts';

let cached: {file:string; pubkey:string} | undefined;
function withKey<T>(file:string, fn:(key:Buffer)=>T) {
    const key=readFileSync(file);
    try {
        if (key.length !== 32) throw Error('Invalid Buildy signing key');
        return fn(key);
    } finally { key.fill(0); }
}
export function communityBot() {
    const file=process.env.BUILDY_SIGNING_KEY_FILE;
    if (!memberTestServer() || !file) return;
    if (cached?.file !== file) {
        try { cached={file,pubkey:withKey(file,getPublicKey)}; }
        catch { return undefined; }
    }
    return {id:cached.pubkey,name:'Buildy',avatar:'',bot:true,staff:false};
}
export async function postAsBuildy(tx: Prisma.TransactionClient,
    channel: Pick<CommunityChannel,'id'|'categoryId'|'archived'|'staffOnly'>, text: string,
    options: {parent?: {id:string;author:string}; mentionedId?:string} = {}) {
    const bot = communityBot();
    if (!bot) throw Error('Buildy signing key unavailable');
    const rumor = roomRumor(channel.id,bot.id,text,Date.now(),randomUUID(),options.parent);
    const seal = withKey(process.env.BUILDY_SIGNING_KEY_FILE!, key => finalizeEvent(roomSeal(channel.id,rumor),key));
    if (seal.pubkey !== bot.id) throw Error('Buildy signing key changed');
    await tx.communityMessage.create({data:{id:rumor.id,channel:channel.id,author:bot.id,parent:options.parent?.id,
        envelope:JSON.stringify(roomWrap(channel.id,seal))}});
    const notices = await channelNotices(tx,channel,{id:rumor.id,author:bot.id,text,mentionedId:options.mentionedId});
    return {id:rumor.id,notices};
}
