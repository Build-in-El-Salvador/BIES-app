import { useTranslation } from 'react-i18next';
import { ExternalLink, FileText, LifeBuoy, Mail, Shield } from 'lucide-react';
import { GroupBox, Row, SectionHead } from '../../design/kit';
import { openExternal } from '../../utils/openExternal';
import { legalPage, SUPPORT_EMAIL } from '../../config/legal';

/**
 * Settings → Legal and support: help, the support email, the terms and the
 * privacy notice, on buildinelsalvador.com in the app's language. In every
 * Settings, a member's or not (App Review 5.1.1(i) and 1.5).
 */
export default function LegalSupport() {
    const { t, i18n } = useTranslation();
    const page = (name) => legalPage(i18n.language, name);
    const external = (href) => (e) => { e.preventDefault(); openExternal(href); };
    const arrow = <ExternalLink className="lk-arrow" aria-hidden="true" />;
    return <>
        <SectionHead title={t('moderation.settings.legalTitle')} />
        <GroupBox>
            <Row icon={LifeBuoy} tone="sky" title={t('moderation.settings.support')} href={page('support')} onClick={external(page('support'))} end={arrow} />
            <Row icon={Mail} tone="sky" title={t('moderation.settings.email')} meta={SUPPORT_EMAIL} href={`mailto:${SUPPORT_EMAIL}`} />
            <Row icon={FileText} tone="sky" title={t('moderation.settings.terms')} href={page('terms')} onClick={external(page('terms'))} end={arrow} />
            <Row icon={Shield} tone="sky" title={t('moderation.settings.privacy')} href={page('privacy')} onClick={external(page('privacy'))} end={arrow} />
        </GroupBox>
    </>;
}
