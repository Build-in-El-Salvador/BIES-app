import type { Prisma } from '@prisma/client';
import prisma from '../lib/prisma';
import { encryptPrivateKey } from './crypto.service';

export async function newHostedIdentity() {
    const { generateSecretKey, getPublicKey } = await import('nostr-tools/pure');
    const secret = generateSecretKey();
    try {
        return {
            nostrPubkey: getPublicKey(secret),
            encryptedPrivkey: encryptPrivateKey(Buffer.from(secret).toString('hex')),
        };
    } finally {
        secret.fill(0);
    }
}

// An unverified contact cannot claim, change or even discover an existing identity.
export async function reserveMembershipIdentity(email: string) {
    await prisma.$transaction(async tx => {
        const active = await tx.user.findUnique({ where: { email }, select: { id: true } });
        if (active) return;
        const reserved = await tx.membershipReservation.findUnique({ where: { email }, select: { email: true } });
        if (reserved) return;
        await tx.membershipReservation.create({ data: { email, ...await newHostedIdentity() } });
    });
}

export async function claimReservedIdentity(tx: Prisma.TransactionClient, email: string) {
    const reserved = await tx.membershipReservation.findUnique({ where: { email } });
    if (!reserved) return null;
    const { nostrPubkey, encryptedPrivkey } = reserved;
    const user = await tx.user.create({
        data: { email, nostrPubkey, encryptedPrivkey, websiteApplicant: true, role: 'ATTENDEE', profile: { create: { name: '' } } },
        include: { profile: true },
    });
    await tx.membershipReservation.delete({ where: { email } });
    return user;
}

export async function pruneMembershipReservations() {
    const cutoff = new Date();
    cutoff.setUTCFullYear(cutoff.getUTCFullYear() - 1);
    await prisma.membershipReservation.deleteMany({ where: { createdAt: { lte: cutoff } } });
}
