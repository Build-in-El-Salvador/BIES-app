/** What production refuses to start with (config/index.ts). */

import { afterEach, describe, expect, it, vi } from 'vitest';

const GOOD = 'mN8vQ2xR7tL4wZ9cJ6hB3kF5pS1dG0yA'; // 32 characters
async function start(env: Record<string, string>) {
    vi.resetModules();
    for (const [name, value] of Object.entries({ NODE_ENV: 'production', JWT_SECRET: GOOD, ENCRYPTION_SECRET: GOOD, TRUST_PROXY: '2', ...env })) vi.stubEnv(name, value);
    return (await import('../config/index.js')).config;
}
afterEach(() => { vi.unstubAllEnvs(); });

describe('production settings', () => {
    it('starts with real secrets and a count of proxies', async () => {
        expect((await start({})).trustProxy).toBe(2);
    });
    it.each(['JWT_SECRET', 'ENCRYPTION_SECRET'])('refuses a weak %s', async (name) => {
        await expect(start({ [name]: 'changeme' })).rejects.toThrow(`${name} is too weak`);
        await expect(start({ [name]: 'ab'.repeat(20) })).rejects.toThrow(`${name} is too weak`);
    });
    it('refuses to believe any address a visitor sends', async () => {
        await expect(start({ TRUST_PROXY: 'true' })).rejects.toThrow('TRUST_PROXY=true');
    });
});
