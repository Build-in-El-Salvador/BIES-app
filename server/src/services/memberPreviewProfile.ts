import prisma from '../lib/prisma';
import { directVisibility, grantedDisplayName, liveMemberServer, memberTestServer } from './memberAccess';

const PUBLIC_BIES_ORIGIN = 'https://app.buildinelsalvador.com';
const CACHE_MS = 5 * 60_000;

export const hasProfileName = (name?: string | null) => !!name?.trim() && !/^(?:nostr:|npub1[0-9a-z]+(?:…|\.{3}|$)|[a-f0-9]{64}$|[a-f0-9]{8,}(?:…|\.{3})[a-f0-9]*$)/i.test(name.trim());

type PreviewProfile = { name: string; avatar: string; banner: string; bio: string; title: string; company: string; location: string; website: string };
const cachedProfiles = new Map<string, { expires: number; result: Promise<PreviewProfile | null> }>();

function text(value: unknown, max: number) {
    return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function publicLink(value: unknown) {
    if (typeof value !== 'string' || !value.trim()) return '';
    try {
        const url = new URL(value, PUBLIC_BIES_ORIGIN);
        return url.protocol === 'https:' && !url.username && !url.password ? url.href : '';
    } catch { return ''; }
}

async function readPublicProfile(pubkey: string): Promise<PreviewProfile | null> {
    try {
        const response = await fetch(PUBLIC_BIES_ORIGIN + '/api/profiles/' + pubkey, {
            redirect: 'error', signal: AbortSignal.timeout(2500),
        });
        if (!response.ok) return null;
        const profile = await response.json();
        const name = text(profile.name, 100);
        if (profile.user?.nostrPubkey !== pubkey || !hasProfileName(name)) return null;
        return {
            name, avatar: publicLink(profile.avatar), banner: publicLink(profile.banner),
            bio: text(profile.bio, 1000), title: text(profile.title, 100),
            company: text(profile.company, 100), location: text(profile.location, 120),
            website: profile.website?.startsWith?.('https://') ? publicLink(profile.website) : '',
        };
    } catch { return null; }
}

// Public, signed-out lookup by the same Nostr public key. The preview's
// sessions, membership grants, and saved profile data stay on staging.
export function memberPreviewProfile(pubkey: string, load: boolean) {
    if (liveMemberServer() || !/^[0-9a-f]{64}$/.test(pubkey)) return null;
    const now = Date.now();
    const entry = cachedProfiles.get(pubkey);
    if (entry && entry.expires > now) return entry.result;
    if (!load) return null;
    for (const [key, cached] of cachedProfiles) {
        if (cached.expires <= now) cachedProfiles.delete(key);
    }
    const result = readPublicProfile(pubkey);
    cachedProfiles.set(pubkey, { expires: now + CACHE_MS, result });
    return result;
}

export async function memberContactProfile(person: {
    nostrPubkey: string;
    email?: string | null;
    profile?: { name: string; avatar: string } | null;
}, load: boolean, fallback = 'BIES member') {
    const savedName = person.profile?.name?.trim();
    const name = hasProfileName(savedName) ? savedName : undefined;
    const preview = name ? null : await memberPreviewProfile(person.nostrPubkey, load);
    const granted = name || preview?.name ? '' : grantedDisplayName(person);
    return {
        name: name || preview?.name || (hasProfileName(granted) ? granted : fallback),
        avatar: person.profile?.avatar || preview?.avatar || '',
    };
}

const senderFields = { id:true, nostrPubkey:true, email:true, profile:{select:{name:true,avatar:true}} } as const;
export async function memberSenderName(id: string, loadPreview = false) {
    const user = await prisma.user.findUniqueOrThrow({where:{id}, select:senderFields});
    return (await memberContactProfile(user, loadPreview && memberTestServer())).name;
}

// Historical notifications used a fixed title. Resolve their actor from the saved notice.
export async function noticeActorNames(userId: string, senderIds: string[]) {
    if (!senderIds.length) return new Map<string,string>();
    const users = await prisma.user.findMany({where:{id:{in:senderIds},isBanned:false,deletedAt:null,...directVisibility(userId)},select:senderFields});
    const titles = new Map<string,string>();
    await Promise.all(users.map(async user => {
        titles.set(user.id, (await memberContactProfile(user, memberTestServer())).name);
    }));
    return titles;
}
