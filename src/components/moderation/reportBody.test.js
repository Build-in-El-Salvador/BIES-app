import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reportBody } from './reportBody.js';

test('a report from a message in Messages names that message; others are as before', () => {
    const id = 'a'.repeat(64), message = 'b'.repeat(64);
    assert.deepEqual(reportBody({ type: 'user', id, messageId: message }, 'harassment', ' Rude '),
        { targetType: 'user', targetId: id, messageId: message, reason: 'harassment', details: 'Rude' });
    assert.deepEqual(reportBody({ type: 'group', id: 'g-' + id }, 'scam_spam'), { targetType: 'group', targetId: 'g-' + id, reason: 'scam_spam' });
    // Not a stored message's id (a message still sending): the report goes without it.
    assert.deepEqual(reportBody({ type: 'user', id, messageId: 'local-1' }, 'other'), { targetType: 'user', targetId: id, reason: 'other' });
});
