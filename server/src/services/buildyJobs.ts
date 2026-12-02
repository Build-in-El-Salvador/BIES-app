import { CronExpressionParser } from 'cron-parser';
import type { BuildyJob, CommunityChannel, Notification, Prisma } from '@prisma/client';
import prisma from '../lib/prisma';
import { communityBot, postAsBuildy } from './buildyPost';
import { deliverNotification } from './notification.service';
import { memberTestServer } from './memberAccess';
import { roomKey } from '../shared/communityAlerts';

export const buildyTimeZone = 'America/El_Salvador';

export function nextBuildyRun(cron:string, after:Date) {
    const fields = cron.trim().split(/\s+/);
    if (fields.length !== 5) throw Error('Expected five cron fields');
    return CronExpressionParser.parse(fields.join(' '), {tz:buildyTimeZone, currentDate:after,hashSeed:cron}).next().toDate();
}

function words(text:string) {
    return text.normalize('NFC').toLocaleLowerCase().match(/[\p{L}\p{N}\p{M}_]+/gu) || [];
}
export function normalizedPhrase(text:string) { return words(text).join(' '); }

// A human top-level post can enqueue one reply. Prefer the longest matching phrase.
export async function queueBuildyReply(tx:Prisma.TransactionClient, room:CommunityChannel, sourceId:string, text:string) {
    const rules = await tx.buildyJob.findMany({where:{kind:'reply',scope:roomKey(room.id),enabled:true,staffOnly:room.staffOnly},
        select:{id:true,phrase:true},orderBy:{id:'asc'}});
    if (!rules.length) return;
    const message = ' ' + normalizedPhrase(text) + ' ';
    let match: {id:string;length:number} | undefined;
    for (const rule of rules) {
        const phrase = normalizedPhrase(rule.phrase || '');
        if (phrase && phrase.length > (match?.length ?? 0) && message.includes(' '+phrase+' ')) match={id:rule.id,length:phrase.length};
    }
    if (match) await tx.buildyReply.create({data:{sourceId,jobId:match.id}});
}

async function destination(tx:Prisma.TransactionClient, job:BuildyJob) {
    const channel = await tx.communityChannel.findUnique({where:{id:job.scope.slice('room:'.length)}});
    if (channel && !channel.archived && channel.staffOnly === job.staffOnly) return channel;
    await tx.buildyJob.update({where:{id:job.id},data:{enabled:false,pausedReason:'destination',nextRunAt:null,revision:{increment:1}}});
    await tx.buildyReply.deleteMany({where:{jobId:job.id}});
}

async function runScheduled(id:string, now:Date) {
    return prisma.$transaction(async tx => {
        const job = await tx.buildyJob.findUnique({where:{id}});
        if (!job?.enabled || !job.cron || !job.nextRunAt || job.nextRunAt > now) return [];
        const room = await destination(tx,job);
        if (!room) return [];
        // Advance the cursor and save the signed post in the same transaction.
        // After downtime publish one due message, then resume at the next future slot.
        const claimed = await tx.buildyJob.updateMany({where:{id,enabled:true,revision:job.revision,nextRunAt:job.nextRunAt},
            data:{lastRunAt:now,nextRunAt:nextBuildyRun(job.cron,now)}});
        if (!claimed.count) return [];
        return (await postAsBuildy(tx,room,job.body)).notices;
    });
}

async function runReply(sourceId:string, now:Date) {
    return prisma.$transaction(async tx => {
        const pending = await tx.buildyReply.findUnique({where:{sourceId},include:{job:true}});
        if (!pending || !(await tx.buildyReply.deleteMany({where:{sourceId}})).count) return [];
        const {job} = pending;
        if (!job.enabled || job.kind !== 'reply') return [];
        const room = await destination(tx,job);
        if (!room) return [];
        const parent = await tx.communityMessage.findFirst({where:{id:sourceId,channel:room.id,parent:null,removedAt:null}});
        if (!parent) return [];
        const post = await postAsBuildy(tx,room,job.body,{parent});
        await tx.buildyJob.update({where:{id:job.id},data:{lastRunAt:now}});
        return post.notices;
    });
}

export async function runBuildyJobs(now = new Date()) {
    if (!communityBot()) return;
    const [scheduled,replies] = await Promise.all([
        prisma.buildyJob.findMany({where:{kind:'scheduled',enabled:true,nextRunAt:{lte:now}},select:{id:true},orderBy:{nextRunAt:'asc'},take:100}),
        prisma.buildyReply.findMany({select:{sourceId:true},orderBy:{createdAt:'asc'},take:100}),
    ]);
    const deliver = async (execute:()=>Promise<Notification[]>) => {
        try {
            const notices = await execute();
            await Promise.all(notices.map(deliverNotification));
        } catch (err) {
            console.warn('[Buildy] Job processing failed', err instanceof Error ? err.name : '');
        }
    };
    for (const job of scheduled) await deliver(()=>runScheduled(job.id,now));
    for (const reply of replies) await deliver(()=>runReply(reply.sourceId,now));
}

export function startBuildyJobs() {
    if (!memberTestServer()) return;
    let running = false;
    const tick = async () => {
        if (running) return;
        running = true;
        try { await runBuildyJobs(); }
        catch { console.warn('[Buildy] Could not read pending jobs'); }
        finally { running = false; }
    };
    void tick();
    setInterval(tick,10000).unref();
}
