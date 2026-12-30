/**
 * Does BIES sign for this account, or does the member sign on their own device?
 *
 * Select HOSTED_FIELDS and ask isHosted(), rather than looking at the key
 * column: where a hosted key is kept is the signer's business
 * (hostedSigner.service.ts).
 */
export const HOSTED_FIELDS = { encryptedPrivkey: true } as const;

export interface HostedFields {
    encryptedPrivkey: string | null;
}

export function isHosted(account: HostedFields): boolean {
    return !!account.encryptedPrivkey;
}
