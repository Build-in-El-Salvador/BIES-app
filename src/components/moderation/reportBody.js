/**
 * What a report sends (POST /api/reports): the thing reported, the reason
 * and any words of the member's own. A member reported from a message in
 * Messages comes with that message's id, so staff can find it; the server
 * keeps only the reference, never the message's words
 * (server/src/services/moderation.service.ts).
 *
 * @param {{ type: string, id: string, event?: object, messageId?: string }} target
 */
export function reportBody(target, reason, details = '') {
    return {
        targetType: target.type,
        targetId: target.id,
        ...(target.event ? { event: target.event } : {}),
        ...(/^[0-9a-f]{64}$/.test(target.messageId || '') ? { messageId: target.messageId } : {}),
        reason,
        ...(details.trim() ? { details: details.trim() } : {}),
    };
}
