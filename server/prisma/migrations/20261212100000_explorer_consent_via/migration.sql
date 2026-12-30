-- How each applicant agreed to the Membership Terms: the website form's box,
-- or on WhatsApp by tapping I agree (or typing it). Sign-ups in the WhatsApp
-- chat before the I agree step agreed by sending their last answer.
ALTER TABLE explorer_applications ADD COLUMN consent_via TEXT NOT NULL DEFAULT '';
UPDATE explorer_applications SET consent_via = 'whatsapp_answer'
    WHERE 'explorer:' || code IN (SELECT resource FROM audit_logs WHERE action = 'EXPLORER_WHATSAPP_SIGNUP');
UPDATE explorer_applications SET consent_via = 'website' WHERE consent_via = '';
