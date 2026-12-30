import prisma from '../lib/prisma';
import { accessNotRefused, directVisibility } from './memberAccess';
import { readDM } from './communityChat';
import { openAsHostedUser } from './hostedSigner.service';
import { parseEnvelope } from '../utils/giftWrap';

const senderFields = { id:true, nostrPubkey:true, email:true, profile:{select:{name:true,avatar:true}} } as const;

export async function directNotificationPreviews(user: {id:string;nostrPubkey:string}, ids: string[]) {
    const notices = await prisma.notification.findMany({where:{id:{in:ids.map(id=>'dm-'+id)},userId:user.id,type:'NEW_MESSAGE'},select:{id:true}});
    const messages = await prisma.communityMessage.findMany({where:{
        id:{in:notices.map(n=>n.id.slice(3))}, recipient:user.nostrPubkey, channel:'direct', removedAt:null,
    },select:{id:true,author:true,recipient:true,envelope:true}});
    if (!messages.length) return [];
    const senders = await prisma.user.findMany({where:{nostrPubkey:{in:messages.map(m=>m.author)},isBanned:false,deletedAt:null,...directVisibility(user.id)},select:senderFields});
    const visible = new Set(senders.filter(person=>accessNotRefused(person)).map(person=>person.nostrPubkey));
    const shown = messages.filter(m=>visible.has(m.author));
    const envelopes = shown.map(m=>parseEnvelope(m.envelope));
    const opened = await openAsHostedUser(user.id,envelopes);
    return shown.flatMap<Record<string,unknown>>((row,i)=>{
        const envelope = envelopes[i];
        if (envelope === undefined) return [];
        if (!opened) return [{id:row.id,author:row.author,recipient:row.recipient,envelope}];
        try {
            const message = readDM(opened[i],row.author,user.nostrPubkey);
            const tags = message.fileTags as string[][] | undefined;
            // Only display metadata leaves this path, never a file decryption key.
            const type = tags?.find(t=>t[0]==='file-type')?.[1] || '';
            const media = tags?.find(t=>t[0]==='bies-media')?.[1];
            const label = media==='voice' ? 'Voice message' : type.startsWith('image/') ? 'Photo' : type.startsWith('video/') ? 'Video' : 'Attachment';
            return [{id:row.id,content:tags ? label : String(message.content).replace(/\s+/gu,' ').trim().slice(0,240)}];
        } catch { return []; }
    });
}
