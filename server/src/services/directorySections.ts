import type { Prisma } from '@prisma/client';
import { getFlags } from './featureFlags.service';

/**
 * The directory's sections and their feature switches: Farms (type FARM),
 * Dining (a PROVIDER that's a restaurant, café or bar) and Services (every
 * other PROVIDER). While a section is off, lists leave it out for everyone
 * (sectionsOff), and a single listing in it is there for admins only
 * (sectionOn, as directory.controller.ts getListing and listingSectionOpen
 * use it).
 */
export const DINING_CATEGORIES = ['restaurant', 'cafe', 'bar'];

export async function sectionOn(listing: { type: string; category?: string | null }): Promise<boolean> {
    const flags = await getFlags();
    if (listing.type === 'FARM') return flags.farms;
    return DINING_CATEGORIES.includes(listing.category || '') ? flags.dining : flags.services;
}

/** Where clauses that leave out the sections switched off. */
export async function sectionsOff(): Promise<Prisma.DirectoryListingWhereInput[]> {
    const flags = await getFlags();
    const off: Prisma.DirectoryListingWhereInput[] = [];
    if (!flags.farms) off.push({ NOT: { type: 'FARM' } });
    if (!flags.dining) off.push({ NOT: { type: 'PROVIDER', category: { in: DINING_CATEGORIES } } });
    if (!flags.services) off.push({ NOT: { type: 'PROVIDER', category: { notIn: DINING_CATEGORIES } } });
    return off;
}
