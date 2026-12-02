import { Prisma } from '@prisma/client';
import { alertLevel, categoryKey, mentionsMember, roomKey } from '../shared/communityAlerts';
import { accessNotRefused, directVisibility, hasMembership } from './memberAccess';
import { config } from '../config';
import { npubEncode } from 'nostr-tools/nip19';

type Channel = { id: string; categoryId: string; staffOnly: boolean; archived: boolean };
// One post can alert this many people by name; staff aren't limited.
export const MAX_MENTION_ALERTS = 10;
export async function channelNotices(tx: Prisma.TransactionClient, channel: Channel,
    post: { id: string; author: string; text: string; senderId?: string; mentionedId?: string }) {
    if (channel.archived) return [];
    const scopes = ['default', categoryKey(channel.categoryId), roomKey(channel.id)];
    const candidates = await tx.user.findMany({
        where: { deletedAt:null, isBanned:false, termsVersion:config.termsVersion, termsAcceptedAt:{not:null},
            nostrPubkey:{not:post.author}, ...(post.senderId && directVisibility(post.senderId)) },
        select: { id:true, nostrPubkey:true, email:true, role:true, isAdmin:true, profile:{select:{name:true}},
            communityAlertPreferences:{where:{scope:{in:scopes}}} },
    });
    const notices: Prisma.NotificationCreateManyInput[] = [];
    const sender = post.senderId ? await tx.user.findUnique({ where: { id: post.senderId }, select: { isAdmin: true, role: true } }) : null;
    const unlimited = !post.senderId || sender?.isAdmin === true || sender?.role === 'MOD';
    let mentionAlerts = 0;
    for (const user of candidates) {
        // Unknown membership (the roster not read yet) isn't a no: they're alerted as before.
        if (!accessNotRefused(user) || (channel.staffOnly && !user.isAdmin && user.role !== 'MOD' && !hasMembership(user,Date.now(),true))) continue;
        const mode = alertLevel(channel, Object.fromEntries(user.communityAlertPreferences.map(entry => [entry.scope,entry])));
        if (mode === 'none') continue;
        const identifiers = [user.profile?.name,user.nostrPubkey];
        if (/@npub1/i.test(post.text) && /^[a-f0-9]{64}$/.test(user.nostrPubkey)) identifiers.push(npubEncode(user.nostrPubkey));
        let mentioned = post.mentionedId ? post.mentionedId === user.id : mentionsMember(post.text,identifiers);
        if (mentioned && !post.mentionedId && !unlimited && ++mentionAlerts > MAX_MENTION_ALERTS) mentioned = false;
        if (mode !== 'all' && !mentioned) continue;
        notices.push({
            type:'COMMUNITY_MESSAGE',userId:user.id,title:'BIES Community',
            body:mentioned ? 'You were mentioned in a community channel.' : 'New activity in a community channel.',
            data:JSON.stringify({link:'/community?channel='+encodeURIComponent(channel.id),channelId:channel.id,
                messageId:post.id,actorPubkey:post.author,mentioned}),
        });
    }
    return notices.length ? tx.notification.createManyAndReturn({data:notices}) : [];
}
