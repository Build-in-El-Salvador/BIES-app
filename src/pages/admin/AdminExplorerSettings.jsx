import { useCallback, useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { adminApi } from '../../services/api';
import { Target } from 'lucide-react';
import { Btn, Field, GroupBox, PageTitle, Row, SectionHead, Switch, Tag } from '../../design/kit';
import { StaffError, StaffNote, ago, scoreLine } from './staffParts';

/** The business number as people dial it: "+503 7000 0000". */
function formatNumber(digits) {
    const d = String(digits || '').replace(/\D/g, '');
    if (!d) return '';
    const local = /^503(\d{4})(\d{4})$/.exec(d);
    return local ? '+503 ' + local[1] + ' ' + local[2] : '+' + d;
}

/** Whether the calls applicants book are read from Calendly, and how the last check went. */
function calendlyLine(s, t, calendly) {
    if (!calendly.configured) return s('calendlyMissing');
    if (calendly.problem) return s('calendlyProblem', { problem: calendly.problem });
    return calendly.checkedAt ? s('calendlyOn', { ago: ago(calendly.checkedAt, t) }) : s('calendlyStarting');
}

/** A switch with its label and a line about what it does. */
export function SwitchRow({ label, hint, checked, disabled, onChange }) {
    const id = useId();
    return <div className="lk-setting lks-explorer-setting">
        <label className="lk-rowtext" htmlFor={id}><strong>{label}</strong><small>{hint}</small></label>
        <Switch id={id} checked={checked} disabled={disabled} onChange={onChange} />
    </div>;
}

/**
 * Staff → Buildy → WhatsApp settings (/admin/buildy/interview): whether the
 * BIES WhatsApp number is connected, whether Buildy may send the call link
 * to clear applications on its own and follows up on unfinished interviews,
 * admin notifications, who applicants book a call with and where, the
 * community group's invite link, whether Buildy introduces new members in
 * the group on its own, whether Buildy
 * answers general enquiries with its menu (and the call sponsors and media
 * partners book), and whether Claude writes Buildy's replies, with the notes it
 * may use. Switches save at once; the rest save with their buttons.
 */
export default function AdminExplorerSettings() {
    const { t } = useTranslation();
    const s = (key, options) => t('lks.explorer.settings.' + key, options);
    const [settings, setSettings] = useState(null);
    const [loadFailed, setLoadFailed] = useState(false);
    const [saving, setSaving] = useState('');
    const [error, setError] = useState('');
    const [link, setLink] = useState(null);
    const [linkError, setLinkError] = useState('');
    const [saved, setSaved] = useState(false);
    const [score, setScore] = useState(null);
    const [call, setCall] = useState(null);
    const [callError, setCallError] = useState('');
    const [callSaved, setCallSaved] = useState(false);
    const [partner, setPartner] = useState(null);
    const [partnerError, setPartnerError] = useState('');
    const [partnerSaved, setPartnerSaved] = useState(false);
    const [notes, setNotes] = useState(null);
    const [notesError, setNotesError] = useState('');
    const [notesSaved, setNotesSaved] = useState(false);

    const load = useCallback(async () => {
        setLoadFailed(false);
        adminApi.explorerScore().then(setScore).catch(() => {});
        try { setSettings(await adminApi.explorerSettings()); } catch { setLoadFailed(true); }
    }, []);
    useEffect(() => { load(); }, [load]);

    async function toggle(key, next) {
        // One change at a time.
        if (!settings || saving) return;
        setSettings((prev) => ({ ...prev, [key]: next }));
        setSaving(key);
        setError('');
        try {
            setSettings(await adminApi.saveExplorerSettings({ [key]: next }));
        } catch (err) {
            setSettings((prev) => ({ ...prev, [key]: !next }));
            setError(err?.status === 400 && err.data?.error ? err.data.error : s('failed'));
        } finally {
            setSaving('');
        }
    }

    const dirty = link !== null && link.trim() !== (settings?.inviteLink || '');
    async function saveLink(event) {
        event.preventDefault();
        if (!dirty || saving) return;
        setSaving('inviteLink');
        setLinkError('');
        setSaved(false);
        try {
            setSettings(await adminApi.saveExplorerSettings({ inviteLink: link.trim() }));
            setLink(null);
            setSaved(true);
        } catch (err) {
            setLinkError(err?.status === 400 && err.data?.error ? err.data.error : s('failed'));
        } finally {
            setSaving('');
        }
    }

    // Who approved applicants meet, and the page they book on. Empty goes back to the default.
    const callDraft = call ?? { callWith: settings?.callWith || '', callLink: settings?.callLink || '' };
    const callDirty = call !== null && (call.callWith.trim() !== (settings?.callWith || '') || call.callLink.trim() !== (settings?.callLink || ''));
    async function saveCall(event) {
        event.preventDefault();
        if (!callDirty || saving) return;
        setSaving('call');
        setCallError('');
        setCallSaved(false);
        try {
            setSettings(await adminApi.saveExplorerSettings({ callWith: call.callWith.trim(), callLink: call.callLink.trim() }));
            setCall(null);
            setCallSaved(true);
        } catch (err) {
            setCallError(err?.status === 400 && err.data?.error ? err.data.error : s('failed'));
        } finally {
            setSaving('');
        }
    }
    const editCall = (key) => (e) => { setCall({ ...callDraft, [key]: e.target.value }); setCallError(''); setCallSaved(false); };

    // The call sponsors and media partners book. No link: Buildy passes them to the team.
    const partnerDraft = partner ?? { partnerCallWith: settings?.partnerCallWith || '', partnerCallLink: settings?.partnerCallLink || '' };
    const partnerDirty = partner !== null && (partner.partnerCallWith.trim() !== (settings?.partnerCallWith || '') || partner.partnerCallLink.trim() !== (settings?.partnerCallLink || ''));
    async function savePartner(event) {
        event.preventDefault();
        if (!partnerDirty || saving) return;
        setSaving('partner');
        setPartnerError('');
        setPartnerSaved(false);
        try {
            setSettings(await adminApi.saveExplorerSettings({ partnerCallWith: partner.partnerCallWith.trim(), partnerCallLink: partner.partnerCallLink.trim() }));
            setPartner(null);
            setPartnerSaved(true);
        } catch (err) {
            setPartnerError(err?.status === 400 && err.data?.error ? err.data.error : s('failed'));
        } finally {
            setSaving('');
        }
    }
    const editPartner = (key) => (e) => { setPartner({ ...partnerDraft, [key]: e.target.value }); setPartnerError(''); setPartnerSaved(false); };

    // What the team wants Buildy to know when Claude writes its answers.
    const notesDirty = notes !== null && notes.trim() !== (settings?.buildyNotes || '');
    async function saveNotes(event) {
        event.preventDefault();
        if (!notesDirty || saving) return;
        setSaving('notes');
        setNotesError('');
        setNotesSaved(false);
        try {
            setSettings(await adminApi.saveExplorerSettings({ buildyNotes: notes.trim() }));
            setNotes(null);
            setNotesSaved(true);
        } catch (err) {
            setNotesError(err?.status === 400 && err.data?.error ? err.data.error : s('failed'));
        } finally {
            setSaving('');
        }
    }

    const title = <PageTitle title={t('lks.explorer.settingsTitle')} lede={s('lede')} />;
    if (!settings) return <>{title}{loadFailed ? <StaffError onRetry={load}>{s('loadFailed')}</StaffError>
        : <p className="lk-meta lks-status" role="status">{t('lks.queue.loading')}</p>}</>;

    const wa = settings.whatsapp || {};
    const claude = settings.claude || {};
    const calendly = settings.calendly || {};
    const [state, tone, line] = wa.sending ? ['connected', 'good', formatNumber(wa.number)]
        : wa.dryRun ? ['dryRun', 'warm', s('dryRunHint')] : ['notConnected', undefined, s('connectHint')];

    return <>
        {title}
        <SectionHead title={s('whatsapp')} />
        <GroupBox>
            <div className="lk-setting lks-explorer-setting">
                <span className="lk-rowtext"><strong>{s('number')}</strong>{line && <small>{line}</small>}</span>
                <Tag tone={tone}>{s(state)}</Tag>
            </div>
        </GroupBox>
        {(wa.sending || wa.dryRun) && !wa.webhook && <StaffNote>{s('noWebhook')}</StaffNote>}
        <StaffNote>{settings.updateTemplate ? s('template', { name: settings.updateTemplate }) : s('noTemplate')}</StaffNote>
        <StaffNote>{settings.callReminderTemplate ? s('callReminder', { name: settings.callReminderTemplate }) : s('noCallReminder')}</StaffNote>

        <SectionHead title={s('decisions')} />
        <GroupBox>
            <SwitchRow label={s('autoApprove')} hint={s('autoApproveHint')} checked={settings.autoApprove} disabled={!!saving}
                onChange={(next) => toggle('autoApprove', next)} />
            <SwitchRow label={s('followUps')} hint={s('followUpsHint')} checked={settings.followUps} disabled={!!saving}
                onChange={(next) => toggle('followUps', next)} />
            <SwitchRow label={s('notify')} hint={s('notifyHint')} checked={settings.notifyAdmins} disabled={!!saving}
                onChange={(next) => toggle('notifyAdmins', next)} />
        </GroupBox>
        <GroupBox>
            <Row icon={Target} tone="rose" title={t('lks.explorer.score.title')} meta={scoreLine(t, score)} to="/admin/buildy/explorer/score" />
        </GroupBox>
        {error && <StaffError>{error}</StaffError>}

        <SectionHead title={s('call')} />
        <form className="lks-form" onSubmit={saveCall} noValidate>
            <Field label={s('callWith')} hint={s('callWithHint')} autoComplete="off" maxLength={80}
                value={callDraft.callWith} disabled={saving === 'call'} onChange={editCall('callWith')} />
            <Field label={s('callLink')} hint={s('callLinkHint')} type="url" inputMode="url" autoComplete="off" autoCapitalize="none" spellCheck={false}
                maxLength={300} placeholder="https://calendly.com/…" value={callDraft.callLink} disabled={saving === 'call'}
                aria-invalid={callError ? true : undefined} onChange={editCall('callLink')} />
            {callError && <StaffError>{callError}</StaffError>}
            {callSaved && !callDirty && <StaffNote role="status">{s('saved')}</StaffNote>}
            <Btn type="submit" block disabled={!callDirty || !!saving}>{s('saveCall')}</Btn>
        </form>
        <GroupBox>
            <div className="lk-setting lks-explorer-setting">
                <span className="lk-rowtext"><strong>{s('calendly')}</strong>
                    <small>{calendlyLine(s, t, calendly)}</small></span>
                <Tag tone={calendly.configured && !calendly.problem ? 'good' : undefined}>{s(calendly.configured ? 'connected' : 'notConnected')}</Tag>
            </div>
        </GroupBox>

        <SectionHead title={s('group')} />
        <form className="lks-form" onSubmit={saveLink} noValidate>
            <Field label={s('invite')} hint={s('inviteHint')} type="url" inputMode="url" autoComplete="off" autoCapitalize="none" spellCheck={false}
                maxLength={200} placeholder="https://chat.whatsapp.com/…" value={link ?? settings.inviteLink ?? ''} disabled={saving === 'inviteLink'}
                aria-invalid={linkError ? true : undefined}
                onChange={(e) => { setLink(e.target.value); setLinkError(''); setSaved(false); }} />
            {linkError && <StaffError>{linkError}</StaffError>}
            {saved && !dirty && <StaffNote role="status">{s('saved')}</StaffNote>}
            <Btn type="submit" block disabled={!dirty || !!saving}>{s('save')}</Btn>
        </form>
        <GroupBox>
            <SwitchRow label={s('autoIntroductions')} hint={s('autoIntroductionsHint')} checked={settings.autoIntroductions} disabled={!!saving}
                onChange={(next) => toggle('autoIntroductions', next)} />
        </GroupBox>

        <SectionHead title={s('enquiries')} />
        <GroupBox>
            <SwitchRow label={s('enquiryMenu')} hint={s('enquiryMenuHint')} checked={settings.enquiryMenu} disabled={!!saving}
                onChange={(next) => toggle('enquiryMenu', next)} />
        </GroupBox>
        <StaffNote>{s('greetingNote')}</StaffNote>
        <form className="lks-form" onSubmit={savePartner} noValidate>
            <Field label={s('partnerWith')} hint={s('partnerWithHint')} autoComplete="off" maxLength={80}
                value={partnerDraft.partnerCallWith} disabled={saving === 'partner'} onChange={editPartner('partnerCallWith')} />
            <Field label={s('partnerLink')} hint={s('partnerLinkHint')} type="url" inputMode="url" autoComplete="off" autoCapitalize="none" spellCheck={false}
                maxLength={300} placeholder="https://calendly.com/…" value={partnerDraft.partnerCallLink} disabled={saving === 'partner'}
                aria-invalid={partnerError ? true : undefined} onChange={editPartner('partnerCallLink')} />
            {partnerError && <StaffError>{partnerError}</StaffError>}
            {partnerSaved && !partnerDirty && <StaffNote role="status">{s('saved')}</StaffNote>}
            <Btn type="submit" block disabled={!partnerDirty || !!saving}>{s('savePartner')}</Btn>
        </form>

        <SectionHead title={s('claude')} />
        <GroupBox>
            <div className="lk-setting lks-explorer-setting">
                <span className="lk-rowtext"><strong>{s('claudeKey')}</strong>
                    <small>{claude.configured ? s('claudeModel', { model: claude.model }) : s('claudeMissing')}</small></span>
                <Tag tone={claude.configured ? 'good' : undefined}>{s(claude.configured ? 'connected' : 'notConnected')}</Tag>
            </div>
            <SwitchRow label={s('deskAI')} hint={s('deskAIHint')} checked={settings.deskAI} disabled={!!saving || !claude.configured}
                onChange={(next) => toggle('deskAI', next)} />
            <SwitchRow label={s('interviewAI')} hint={s('interviewAIHint')} checked={settings.interviewAI} disabled={!!saving || !claude.configured}
                onChange={(next) => toggle('interviewAI', next)} />
        </GroupBox>
        <StaffNote>{s('claudeCost')}</StaffNote>
        <form className="lks-form" onSubmit={saveNotes} noValidate>
            <Field label={s('notes')} hint={s('notesHint')} as="textarea" rows={5} maxLength={4000}
                value={notes ?? settings.buildyNotes ?? ''} disabled={saving === 'notes'} aria-invalid={notesError ? true : undefined}
                onChange={(e) => { setNotes(e.target.value); setNotesError(''); setNotesSaved(false); }} />
            {notesError && <StaffError>{notesError}</StaffError>}
            {notesSaved && !notesDirty && <StaffNote role="status">{s('saved')}</StaffNote>}
            <Btn type="submit" block disabled={!notesDirty || !!saving}>{s('saveNotes')}</Btn>
        </form>
    </>;
}
