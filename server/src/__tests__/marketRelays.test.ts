import { afterEach, describe, expect, it } from 'vitest';
import { config } from '../config';
import { marketplaceRelays, publishesPublicly } from '../services/nostr.service';

const original = { relays: [...config.nostrRelays], env: process.env.NODE_ENV };
afterEach(() => { config.nostrRelays = [...original.relays]; process.env.NODE_ENV = original.env; });

describe('marketplace relays', () => {
    it("a local or demo server never sends listings to Shopstr's public relays", () => {
        process.env.NODE_ENV = 'development';
        config.nostrRelays = ['ws://127.0.0.1:9', 'ws://localhost:7777'];
        expect(publishesPublicly()).toBe(false);
        expect(marketplaceRelays().some((r) => r.includes('damus') || r.includes('nos.lol'))).toBe(false);
    });
    it("a server with public relays publishes listings to Shopstr's too", () => {
        process.env.NODE_ENV = 'production';
        config.nostrRelays = ['wss://relay.primal.net'];
        expect(publishesPublicly()).toBe(true);
        expect(marketplaceRelays()).toEqual(expect.arrayContaining(['wss://relay.primal.net', 'wss://relay.damus.io', 'wss://nos.lol']));
    });
    it('tests never publish publicly', () => {
        process.env.NODE_ENV = 'test';
        config.nostrRelays = ['wss://relay.primal.net'];
        expect(publishesPublicly()).toBe(false);
    });
});
