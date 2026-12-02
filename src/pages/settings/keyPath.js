/** Where "Your Nostr key" goes: Take your key for a key BIES keeps, the key itself otherwise. */
export const keyPagePath = (user) => (user?.hostedKey ? '/settings/your-key' : '/settings/nostr/key');
