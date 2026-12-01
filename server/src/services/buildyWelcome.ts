import prisma from '../lib/prisma';
import { config } from '../config';
import { hasMembership, memberTestServer } from './memberAccess';
import { hasProfileName } from './memberPreviewProfile';
import { buildyDirectory, formatWelcome } from './buildyPolicy';
import { postAsBuildy } from './buildyPost';
import { deliverNotification } from './notification.service';
export { communityBot } from './buildyPost';

type JoiningMember = {id:string; nostrPubkey:string; email:string|null;
    isBanned:boolean; deletedAt:Date|null; termsVersion:string|null; termsAcceptedAt:Date|null;
    profile:{name:string; isPublic:boolean}|null};
export async function welcomeMember(user: JoiningMember) {
    const start=Date.parse(process.env.BUILDY_WELCOME_FROM || '');
    // Account records can predate the first app visit (imports and guest upgrades).
    // The activation date gates posting; the receipt records the first eligible visit.
    if (!memberTestServer() || !process.env.BUILDY_SIGNING_KEY_FILE || !Number.isFinite(start) ||
        Date.now()<start || !user.termsAcceptedAt || user.termsVersion!==config.termsVersion ||
        user.isBanned || user.deletedAt || !user.profile?.isPublic || !hasProfileName(user.profile.name) || !hasMembership(user)) return;
    if (await prisma.buildyWelcome.findUnique({where:{userId:user.id}})) return;
    const notifications=await prisma.$transaction(async tx=>{
        if (await tx.buildyWelcome.findUnique({where:{userId:user.id}})) return [];
        const {categories} = await buildyDirectory(tx);
        const prefs = await tx.userSettings.findUnique({where:{userId:user.id},select:{preferences:true}});
        let spanish = false;
        try { spanish = JSON.parse(prefs?.preferences || '{}').language?.startsWith('es') === true; } catch { /* use English */ }
        const notices = [];
        const ids: string[] = [];
        for (const category of categories) {
            const channel = category.rooms.find(room => room.id === category.destination);
            if (!channel) continue;
            const text = formatWelcome(spanish ? channel.effective.welcomeEs : channel.effective.welcomeEn,user.profile!.name);
            const post = await postAsBuildy(tx,{...channel,categoryId:category.id,archived:false},text,{mentionedId:user.id});
            notices.push(...post.notices);
            ids.push(post.id);
        }
        // Every welcome post's id (comma-separated): they name the member, so deleting the account removes them.
        await tx.buildyWelcome.create({data:{userId:user.id,messageId:ids.join(',') || null}});
        return notices;
    });
    await Promise.all(notifications.map(deliverNotification));
}
