/**
 * The owner badge on a shared business's preview: its owner is a member
 * with an active membership ("Member verified") or not ("Owner
 * unverified"). None when the preview doesn't say: signed out, the server
 * leaves that out (server/src/controllers/preview.controller.ts getPreview).
 *
 * @returns {'verified' | 'unverified' | null}
 */
export function previewOwnerStatus(found) {
    if (found?.section !== 'trusted' || typeof found.memberVerified !== 'boolean') return null;
    return found.memberVerified ? 'verified' : 'unverified';
}
