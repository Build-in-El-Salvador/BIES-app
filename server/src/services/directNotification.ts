import prisma from '../lib/prisma';
import { directVisibility, hasMembership } from './memberAccess';
import { memberContactProfile } from './memberPreviewProfile';
import { hostedKey, openHostedDM } from './communityChat';

const senderFields = { id:true, nostrPubkey:true, email:true, profile:{select:{name:true,avatar:true}} } as const;
export async function directSenderName(id: string) {
    const user = await prisma.user.findUniqueOrThrow({where:{id}, select:senderFields});
    return (await memberContactProfile(user, false)).name;
}

// Historical notifications used a fixed title. Resolve their actor from the saved notice.
export async function directNoticeTitles(userId: string, senderIds: string[]) {
    if (!senderIds.length) return new Map<string,string>();
    const users = await prisma.user.findMany({where:{id:{in:senderIds},isBanned:false,deletedAt:null,...directVisibility(userId)},select:senderFields});
    const titles = new Map<string,string>();
    for (const user of users) titles.set(user.id,(await memberContactProfile(user,false)).name);
    return titles;
}

export async function directNotificationPreviews(user: {id:string;nostrPubkey:string}, ids: string[]) {
    const notices = await prisma.notification.findMany({where:{id:{in:ids.map(id=>'dm-'+id)},userId:user.id,type:'NEW_MESSAGE'},select:{id:true}});
    const messages = await prisma.communityMessage.findMany({where:{
        id:{in:notices.map(n=>n.id.slice(3))}, recipient:user.nostrPubkey, channel:'direct', removedAt:null,
    },select:{id:true,author:true,recipient:true,envelope:true}});
    if (!messages.length) return [];
    const senders = await prisma.user.findMany({where:{nostrPubkey:{in:messages.map(m=>m.author)},isBanned:false,deletedAt:null,...directVisibility(user.id)},select:senderFields});
    const visible = new Set(senders.filter(person=>hasMembership(person)).map(person=>person.nostrPubkey));
    const key = await hostedKey(user.id);
    try {
        return messages.filter(m=>visible.has(m.author)).flatMap<Record<string,unknown>>(row=>{
            try {
                const envelope = JSON.parse(row.envelope);
                if (!key) return [{id:row.id,author:row.author,recipient:row.recipient,envelope}];
                const message = openHostedDM(key,envelope,row.author,user.nostrPubkey);
                const tags = message.fileTags as string[][] | undefined;
                // Only display metadata leaves this path, never a file decryption key.
                const type = tags?.find(t=>t[0]==='file-type')?.[1] || '';
                const media = tags?.find(t=>t[0]==='bies-media')?.[1];
                const label = media==='voice' ? 'Voice message' : type.startsWith('image/') ? 'Photo' : type.startsWith('video/') ? 'Video' : 'Attachment';
                return [{id:row.id,content:tags ? label : String(message.content).replace(/\s+/gu,' ').trim().slice(0,240)}];
            } catch { return []; }
        });
    } finally { key?.fill(0); }
}
