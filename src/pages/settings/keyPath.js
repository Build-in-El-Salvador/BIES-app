/** Where "Your Nostr key" goes: Take your key for a key BIES keeps, the key itself otherwise. */
export const keyPagePath = (user) => (user?.hostedKey ? '/settings/your-key' : '/settings/nostr/key');

/**
 * Whether "Your Nostr key" and "Take your key" are offered. App Review's
 * demo account keeps the key BIES holds for it, so its email sign-in keeps
 * working; the server refuses there too (account.controller.ts).
 */
export const takeKeyOffered = (user) => !user?.reviewAccount;
