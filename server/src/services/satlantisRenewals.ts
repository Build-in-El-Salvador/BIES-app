import prisma from '../lib/prisma';
import { hasMembershipException } from './memberAccess';
import { day, membershipStatus, type Membership } from './satlantisMembershipPolicy';
import { membershipForKey, organizerForKey, setRenewalTerms, type RenewalTerm } from './satlantisMemberships';
import { deliverNotification } from './notification.service';

let terms = new Map<number,RenewalTerm>();
export async function loadRenewalTerms() {
    const saved = await prisma.$queryRaw<RenewalTerm[]>`SELECT account_id AS accountId, subscription_id AS subscriptionId,
        tier_id AS tierId, expires_at AS expiresAt FROM satlantis_renewal_terms`;
    terms = new Map(saved.map(t => [Number(t.accountId), {...t,accountId:Number(t.accountId),subscriptionId:Number(t.subscriptionId),tierId:Number(t.tierId)}]));
    setRenewalTerms([...terms.values()]);
}

export function renewalPhase(m:Membership, now:number) {
    if (m.expiresAt === null) return;
    const status = membershipStatus(m,now);
    if (status === 'grace') return 'grace';
    if (status === 'active' && m.expiresAt - now <= 7 * day) return 'upcoming';
}

async function saveTerm(accountId:number, m:Membership) {
    if (m.status !== 'active' || !m.subscriptionId || m.expiresAt === null) return;
    const expiresAt = new Date(m.expiresAt).toISOString();
    const tierId = m.tier === 'Builder' ? 1000084 : 1000085;
    const prev = terms.get(accountId);
    if (prev?.subscriptionId === m.subscriptionId && prev.expiresAt === expiresAt && prev.tierId === tierId) return;
    await prisma.$executeRaw`INSERT INTO satlantis_renewal_terms(account_id,subscription_id,tier_id,expires_at)
        VALUES(${accountId},${m.subscriptionId},${tierId},${expiresAt})
        ON CONFLICT(account_id) DO UPDATE SET subscription_id=excluded.subscription_id,tier_id=excluded.tier_id,expires_at=excluded.expires_at`;
    terms.set(accountId,{accountId,subscriptionId:m.subscriptionId,tierId,expiresAt});
}

export async function remindMember(userId:string, m:Membership, now:number) {
    const phase = renewalPhase(m,now);
    if (!phase || m.expiresAt === null) return;
    const expiry = new Date(m.expiresAt).toISOString();
    const deadline = phase === 'grace' ? m.graceEndsAt : m.expiresAt;
    if (!deadline) return;
    const date = new Intl.DateTimeFormat('en-US',{dateStyle:'medium',timeZone:'America/El_Salvador'}).format(deadline);
    const notice = await prisma.$transaction(async tx => {
        const inserted = await tx.$executeRaw`INSERT INTO satlantis_renewal_notices(user_id,expires_at,phase)
            VALUES (${userId},${expiry},${phase}) ON CONFLICT(user_id,expires_at,phase) DO NOTHING`;
        if (!inserted) return;
        return tx.notification.create({data:{userId,type:'SYSTEM',title:phase === 'grace' ? 'Your BIES membership has expired' : 'Your BIES membership is due for renewal',
            body:phase === 'grace' ? 'Renew on Satlantis by '+date+' to keep member access.' : 'Your current term ends '+date+'. Check your renewal on Satlantis.',
            data:JSON.stringify({link:'/settings/membership'})}});
    });
    if (notice) await deliverNotification(notice);
}

let checking = false;
export async function checkRenewals(accounts:Map<number,Membership>) {
    if (checking) return;
    checking = true;
    try {
        const now = Date.now();
        for (const [id,m] of accounts) await saveTerm(id,m);
        const cutoff = new Date(now - 30*day).toISOString();
        await prisma.$executeRaw`DELETE FROM satlantis_renewal_terms WHERE expires_at <= ${cutoff}`;
        for (const [id,t] of terms) if (t.expiresAt <= cutoff) terms.delete(id);
        setRenewalTerms([...terms.values()]);
        if (![...accounts.values()].some(m => renewalPhase(m,now))) return;
        const users = await prisma.user.findMany({where:{isBanned:false,deletedAt:null,termsAcceptedAt:{not:null}},
            select:{id:true,nostrPubkey:true,email:true}});
        for (const u of users) {
            const m = membershipForKey(u.nostrPubkey,Date.now());
            if (m && renewalPhase(m,now) && !organizerForKey(u.nostrPubkey,now) && !hasMembershipException(u)) await remindMember(u.id,m,now);
        }
    } finally { checking = false; }
}
