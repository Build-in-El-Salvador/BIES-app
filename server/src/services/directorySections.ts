import type { Prisma } from '@prisma/client';
import { getFlags } from './featureFlags.service';

/**
 * The directory's sections and their feature switches: Farms (type FARM),
 * Dining (a PROVIDER that's a restaurant, café or bar), Health (a doctor,
 * dentist, clinic, gym… since 2 Dec 2026) and Services (every other
 * PROVIDER). While a section is off, lists leave it out for everyone
 * (sectionsOff), and a single listing in it is there for admins only
 * (sectionOn, as directory.controller.ts getListing and listingSectionOpen
 * use it).
 */
export const DINING_CATEGORIES = ['restaurant', 'cafe', 'bar'];
// "health" is the one category these places had before Health was a section.
export const HEALTH_CATEGORIES = [
    'doctor', 'dentist', 'hospital', 'clinic', 'chiropractor', 'physiotherapy', 'mental-health', 'pharmacy',
    'laboratory', 'eye-care', 'fitness', 'spa', 'health',
];
const OWN_SECTIONS = [...DINING_CATEGORIES, ...HEALTH_CATEGORIES];

export async function sectionOn(listing: { type: string; category?: string | null }): Promise<boolean> {
    const flags = await getFlags();
    if (listing.type === 'FARM') return flags.farms;
    const category = listing.category || '';
    return DINING_CATEGORIES.includes(category) ? flags.dining : HEALTH_CATEGORIES.includes(category) ? flags.health : flags.services;
}

/** Where clauses that leave out the sections switched off. */
export async function sectionsOff(): Promise<Prisma.DirectoryListingWhereInput[]> {
    const flags = await getFlags();
    const off: Prisma.DirectoryListingWhereInput[] = [];
    if (!flags.farms) off.push({ NOT: { type: 'FARM' } });
    if (!flags.dining) off.push({ NOT: { type: 'PROVIDER', category: { in: DINING_CATEGORIES } } });
    if (!flags.health) off.push({ NOT: { type: 'PROVIDER', category: { in: HEALTH_CATEGORIES } } });
    if (!flags.services) off.push({ NOT: { type: 'PROVIDER', category: { notIn: OWN_SECTIONS } } });
    return off;
}
