import { z } from 'zod';

export const communityId = 1000093;
export const day = 86_400_000;
const tiers = new Map([[1000083,'BIES Community'], [1000084,'Builder'], [1000085,'Pioneer']]);
const positive = z.number().int().positive();
const date = z.string().datetime({offset:true}).nullish();
const subscription = z.object({
    id:positive.optional(), accountId:positive, communityId:positive, tierId:positive,
    status:z.string(), period:z.string().nullish(), currentPeriodStart:date, currentPeriodEnd:date,
    cancellationReason:z.string().nullish(),
});
const membership = z.object({
    communityId:positive, accountId:positive, tierId:positive.nullish(), engagementStage:z.string(),
    isExpired:z.boolean(), isInvited:z.boolean(), isBanned:z.boolean().optional(),
    startDate:date, expiryDate:date, openSubscriptions:z.array(subscription).nullish(),
});

type Status = 'active' | 'free' | 'grace' | 'expired' | 'pending' | 'suspended' | 'inactive';
export type Membership = {
    status:Status; tier:string|null; joinedAt:string|null; expiresAt:number|null;
    period:string|null; graceEndsAt:number|null; subscriptionId:number|null;
};
export function membershipStatus(m:Membership, now:number): Status {
    if (m.status !== 'active' || m.expiresAt === null || now < m.expiresAt) return m.status;
    return m.graceEndsAt !== null && now < m.graceEndsAt ? 'grace' : 'expired';
}
export function accessDeadline(m:Membership | undefined, now:number) {
    if (!m || m.status !== 'active') return 0;
    const until = m.graceEndsAt ?? m.expiresAt ?? Infinity;
    return until > now ? until : 0;
}
export function readMembership(raw:unknown, accountId:number, now:number): Membership | undefined {
    const parsed = membership.safeParse(raw);
    if (!parsed.success || parsed.data.accountId !== accountId || parsed.data.communityId !== communityId) return;
    const m = parsed.data;
    const result:Membership = {status:'inactive', tier:tiers.get(m.tierId ?? 0) ?? null,
        joinedAt:m.engagementStage === 'member' ? m.startDate ?? null : null, expiresAt:m.expiryDate ? Date.parse(m.expiryDate) : null,
        period:null, graceEndsAt:null, subscriptionId:null};
    if (m.isBanned) return {...result,status:'suspended'};
    if (m.engagementStage === 'invited' || m.engagementStage === 'membership_requested') return {...result,status:'pending'};
    if (m.engagementStage !== 'member' || (m.startDate && Date.parse(m.startDate)>now)) return result;
    if (m.tierId === 1000083) return {...result,status:m.isExpired ? 'expired' : 'free'};
    if (!result.tier) return result;
    // Satlantis retains isInvited on some accepted members. Require a verified subscription for those paid accounts.
    if (m.isInvited && !m.openSubscriptions?.length) return {...result,status:'pending'};

    if (m.openSubscriptions != null) {
        const same = m.openSubscriptions.filter(s => s.accountId === accountId && s.communityId === communityId && s.tierId === m.tierId);
        const sub = same.find(s => s.status === 'active') ?? same.find(s => s.status === 'past_due')
            ?? same.find(s => s.status === 'cancelled' && s.cancellationReason === 'subscription_expired');
        if (!sub) return {...result,status:same.some(s => s.status.startsWith('pending_')) ? 'pending' : 'inactive'};
        if (sub.currentPeriodStart && Date.parse(sub.currentPeriodStart) > now) return result;
        result.period = sub.period ?? null;
        result.subscriptionId = sub.id ?? null;
        if (sub.currentPeriodEnd) result.expiresAt = Math.min(result.expiresAt ?? Infinity, Date.parse(sub.currentPeriodEnd));
        // Delinquency alone does not establish a previously paid, completed billing period.
        if (sub.status !== 'active' && (!sub.currentPeriodStart || !sub.currentPeriodEnd ||
            Date.parse(sub.currentPeriodStart) >= Date.parse(sub.currentPeriodEnd) || result.expiresAt === null || result.expiresAt > now)) return result;
    }
    if (m.isExpired && (result.expiresAt === null || result.expiresAt > now)) return {...result,status:'expired'};
    result.status = 'active';
    if (result.expiresAt !== null) result.graceEndsAt = result.expiresAt + (result.period === 'annual' ? 30 : 7) * day;
    return result;
}

// Strict paid-through date, independent of BIES's post-expiry grace.
export function paidUntil(raw:unknown, accountId:number, now:number) {
    const m = readMembership(raw,accountId,now);
    return m && membershipStatus(m,now)==='active' ? m.expiresAt ?? Infinity : 0;
}
