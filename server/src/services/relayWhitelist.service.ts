/**
 * Relay whitelist service — manages the flat-file pubkey whitelist the
 * strfry write-policy plugin reads to authorize publishers on the private
 * BIES relay (shared with the relay container via a docker volume).
 *
 * The same volume carries purge requests: a file per pubkey whose events the
 * relay must delete (relay/purge-loop.sh). And the pubkeys of deleted
 * accounts (vanished.txt): only someone who proves they hold the key, by
 * signing in, can put one back on the whitelist, so nobody else can bring the
 * deleted events back (what NIP-62 asks of a relay).
 */

import fs from 'fs';
import prisma from '../lib/prisma';
import { hasMembership } from './memberAccess';
import path from 'path';

export const HEX_PUBKEY_RE = /^[0-9a-f]{64}$/;

export const WHITELIST_PATH = process.env.RELAY_WHITELIST_PATH || '/app/relay-whitelist/whitelist.txt';

export function startMemberTestRelay(): void {
    const refresh = async () => {
        const eligible = await prisma.user.findMany({ where:{ isBanned:false, deletedAt:null, termsAcceptedAt:{ not:null } },
            select:{email:true,nostrPubkey:true} });
        const contents = eligible.filter(u => hasMembership(u) && HEX_PUBKEY_RE.test(u.nostrPubkey)).map(u=>u.nostrPubkey).join('\n');
        fs.mkdirSync(path.dirname(WHITELIST_PATH),{recursive:true});
        const temp = WHITELIST_PATH + '.staging-' + process.pid;
        fs.writeFileSync(temp, contents);
        fs.renameSync(temp, WHITELIST_PATH);
    };
    const run = () => refresh().catch(() => {
        try { fs.writeFileSync(WHITELIST_PATH,''); } catch { /* fail closed on first start */ }
    });
    void run();
    setInterval(run,5000).unref();
}

export const PURGE_DIR = path.join(path.dirname(WHITELIST_PATH), 'purge');

export const VANISHED_PATH = path.join(path.dirname(WHITELIST_PATH), 'vanished.txt');
// Posts moderators removed, one id a line: the relay's auth proxy refuses
// them, and reposts of them, if anyone sends them again (relay-proxy/writeRules.js).
export const REMOVED_PATH = path.join(path.dirname(WHITELIST_PATH), 'removed.txt');

function readLines(file: string): string[] {
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() !== '') : [];
}

/** Whether this pubkey belongs to a deleted account (see markVanished). */
export function isVanished(pubkey: string): boolean {
    try {
        return readLines(VANISHED_PATH).includes(pubkey);
    } catch (err) {
        console.error('[Relay] Failed to read the vanished list:', err);
        return false;
    }
}

/**
 * Remember that this pubkey's account was deleted, so its events can't come
 * back through a voucher or anything else that grants access without proof.
 */
export function markVanished(pubkey: string): void {
    if (!HEX_PUBKEY_RE.test(pubkey)) return;
    try {
        fs.mkdirSync(path.dirname(VANISHED_PATH), { recursive: true });
        if (!readLines(VANISHED_PATH).includes(pubkey)) fs.appendFileSync(VANISHED_PATH, pubkey + '\n');
    } catch (err) {
        console.error('[Relay] Failed to record a vanished pubkey:', err);
    }
}

/**
 * Add a pubkey to the Nostr relay whitelist file.
 * The strfry write-policy plugin reads this file to authorize publishers.
 *
 * `proven`: the caller has just seen the key's holder prove it (a Nostr or
 * email sign-in). Only then may a deleted account's pubkey come back: its
 * owner is rejoining. Returns whether the pubkey is on the whitelist.
 */
export function addToRelayWhitelist(pubkey: string, { proven = false }: { proven?: boolean } = {}): boolean {
    if (process.env.BIES_MEMBER_TEST === '1') return false; // Staging admissions come exclusively from the verified roster.
    try {
        // Validate pubkey format to prevent injection into whitelist file
        if (!HEX_PUBKEY_RE.test(pubkey)) {
            console.error('[Relay] Invalid pubkey format, refusing to whitelist');
            return false;
        }

        if (isVanished(pubkey)) {
            if (!proven) {
                console.warn(`[Relay] Refused to whitelist ${pubkey.substring(0, 8)}...: its account was deleted`);
                return false;
            }
            const rest = readLines(VANISHED_PATH).filter((line) => line !== pubkey);
            fs.writeFileSync(VANISHED_PATH, rest.join('\n') + (rest.length ? '\n' : ''));
        }

        const dir = path.dirname(WHITELIST_PATH);
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }

        // Read existing whitelist
        let existing = '';
        if (fs.existsSync(WHITELIST_PATH)) {
            existing = fs.readFileSync(WHITELIST_PATH, 'utf8');
        }

        // Only add if not already present
        if (!existing.split('\n').includes(pubkey)) {
            fs.appendFileSync(WHITELIST_PATH, pubkey + '\n');
            console.log(`[Relay] Added ${pubkey.substring(0, 8)}... to whitelist`);
        }
        return true;
    } catch (err) {
        console.error('[Relay] Failed to update whitelist:', err);
        return false;
    }
}

/**
 * Remove a pubkey from the Nostr relay whitelist file.
 * Called when a user is banned to revoke relay access.
 */
export function removeFromRelayWhitelist(pubkey: string): void {
    try {
        if (!fs.existsSync(WHITELIST_PATH)) return;

        const existing = fs.readFileSync(WHITELIST_PATH, 'utf8');
        const lines = existing.split('\n').filter((line) => line !== pubkey && line.trim() !== '');
        fs.writeFileSync(WHITELIST_PATH, lines.join('\n') + (lines.length ? '\n' : ''));
        console.log(`[Relay] Removed ${pubkey.substring(0, 8)}... from whitelist`);
    } catch (err) {
        console.error('[Relay] Failed to remove from whitelist:', err);
    }
}

/**
 * Ask the relay to delete everything this pubkey published, and the gift
 * wraps addressed to it (what NIP-62 asks of a relay), when its account is
 * deleted. The relay container picks the request up within seconds. Remove
 * the pubkey from the whitelist first, so nobody can store its events again.
 * Returns false if the request couldn't be written.
 */
export function requestRelayPurge(pubkey: string): boolean {
    if (!HEX_PUBKEY_RE.test(pubkey)) return false;
    try {
        fs.mkdirSync(PURGE_DIR, { recursive: true });
        // Written under a dot-name, then renamed: the relay never sees half a file.
        const tmp = path.join(PURGE_DIR, `.${pubkey}.tmp`);
        fs.writeFileSync(tmp, `${new Date().toISOString()}\n`);
        fs.renameSync(tmp, path.join(PURGE_DIR, pubkey));
        console.log(`[Relay] Purge requested for ${pubkey.substring(0, 8)}...`);
        return true;
    } catch (err) {
        console.error('[Relay] Failed to request purge:', err);
        return false;
    }
}

/**
 * Ask the relay to delete one event: a post a moderator removed after a
 * report. Same queue as requestRelayPurge, under `event-<id>`.
 */
export function requestEventRemoval(eventId: string): boolean {
    if (!HEX_PUBKEY_RE.test(eventId)) return false; // event ids are 64 hex characters too
    try {
        fs.mkdirSync(PURGE_DIR, { recursive: true });
        const tmp = path.join(PURGE_DIR, `.event-${eventId}.tmp`);
        fs.writeFileSync(tmp, `${new Date().toISOString()}\n`);
        fs.renameSync(tmp, path.join(PURGE_DIR, `event-${eventId}`));
        // Kept out for good: the proxy refuses it, and reposts of it.
        if (!readLines(REMOVED_PATH).includes(eventId)) fs.appendFileSync(REMOVED_PATH, eventId + '\n');
        console.log(`[Relay] Removal requested for event ${eventId.substring(0, 8)}...`);
        return true;
    } catch (err) {
        console.error('[Relay] Failed to request event removal:', err);
        return false;
    }
}
