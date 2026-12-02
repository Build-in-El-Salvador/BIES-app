import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FolderTree, Zap } from 'lucide-react';
import { flagsApi, adminApi } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { useFeatureFlags } from '../../context/FeatureFlagsContext';
import { FEATURE_SLUGS, RETIRED_SLUGS, DEFAULT_FLAGS } from '../../config/featureSlugs';
import { MEMBER_TEST } from '../../config/featureFlags';
import { scopeFlags } from '../../config/appScope';
import { NAV_PAGES } from '../../config/navPages';
import AppGlyph from '../../components/AppGlyph';
import { GroupBox, PageTitle, SectionHead, Switch, STROKE } from '../../design/kit';
import { tileTone } from '../../design/sections';
import { StaffError, StaffNote } from './staffParts';

// The study's groups (releaseSections), by switch; the rest go under "Other pages".
const GROUPS = [
    ['places', ['directory', 'services', 'dining', 'health', 'farms', 'talent', 'projects', 'events', 'marketplace']],
    ['community', ['community', 'messages', 'feed', 'members', 'points']],
    ['tools', ['dashboard', 'courses', MEMBER_TEST ? 'wallet' : 'zaps', 'notifications']],
    ['account', ['hub', 'feedback']],
];
// A switch's page in the menus (its tile), where it has one.
const pageFor = (slug) => NAV_PAGES.find((p) => p.flag === slug);
const OWN_ICONS = { directories: FolderTree, zaps: Zap, wallet: Zap };

/**
 * Staff → Feature controls, as the design study has it: every page with its
 * switch, grouped as in the shortcut menu, each with its own tile. Switching
 * saves at once, one switch at a time. Only admins can switch (the API turns
 * moderators away); retired features are never listed.
 */
export default function AdminFeatures() {
    const { t } = useTranslation();
    const { user } = useAuth();
    const { refresh } = useFeatureFlags();
    const isAdmin = Boolean(user?.isAdmin);
    const [flags, setFlags] = useState(null);
    const [saving, setSaving] = useState('');
    const [error, setError] = useState('');

    useEffect(() => {
        flagsApi.get()
            .then((res) => setFlags({ ...DEFAULT_FLAGS, ...(res || {}) }))
            .catch(() => setFlags({ ...DEFAULT_FLAGS }));
    }, []);

    const live = FEATURE_SLUGS.filter((slug) => !RETIRED_SLUGS.includes(slug));
    const groups = useMemo(() => {
        const listed = new Set(GROUPS.flatMap(([, slugs]) => slugs));
        return [...GROUPS.map(([key, slugs]) => [key, slugs.filter((s) => live.includes(s))]), ['other', live.filter((s) => !listed.has(s))]]
            .filter(([, slugs]) => slugs.length);
    }, []);
    // What the store apps leave off whatever the switch says: it reaches them with an app update.
    const appOnly = scopeFlags(Object.fromEntries(live.map((s) => [s, true])), true, MEMBER_TEST);
    const websiteOnly = live.filter((s) => appOnly[s] === false);
    const name = (slug) => t('lks.features.names.' + slug, t(`features.slugs.${slug}.name`));

    async function toggle(slug, next) {
        // One switch at a time: the others wait while one saves.
        if (!isAdmin || !flags || saving) return;
        setFlags((prev) => ({ ...prev, [slug]: next }));
        setSaving(slug);
        setError('');
        try {
            const updated = await adminApi.updateFlags({ [slug]: next });
            if (updated && typeof updated === 'object') setFlags({ ...DEFAULT_FLAGS, ...updated });
            // The whole app follows at once for the admin who switched.
            refresh();
        } catch {
            setFlags((prev) => ({ ...prev, [slug]: !next }));
            setError(t('lks.features.failed', { name: name(slug) }));
        } finally {
            setSaving('');
        }
    }

    const tile = (slug) => {
        const page = pageFor(slug);
        const Icon = OWN_ICONS[slug];
        return <span className={'lk-app-tile lks-app-tile lk-tone-' + (page ? tileTone(page.id) : 'sand')} aria-hidden="true">
            {page ? <AppGlyph page={page} /> : Icon && <Icon strokeWidth={STROKE} />}
        </span>;
    };

    return <>
        <PageTitle title={t('lks.pages.features')} lede={t('lks.features.lede')} />
        {!isAdmin && <StaffNote>{t('lks.features.adminOnly')}</StaffNote>}
        {error && <StaffError>{error}</StaffError>}
        {!flags ? <p className="lk-meta lks-status" role="status">{t('lks.queue.loading')}</p> : groups.map(([key, slugs]) => <section key={key} aria-labelledby={'lks-features-' + key}>
            <SectionHead title={t('lks.features.groups.' + key)} id={'lks-features-' + key} />
            <GroupBox>
                {slugs.map((slug) => <label key={slug} className="lk-setting lks-release" data-testid={`feature-row-${slug}`}>
                    {tile(slug)}
                    <span>{name(slug)}</span>
                    <Switch checked={flags[slug] !== false} disabled={!isAdmin || !!saving} label={name(slug)}
                        onChange={(next) => toggle(slug, next)} data-testid={`feature-toggle-${slug}`} />
                </label>)}
            </GroupBox>
        </section>)}
        {flags && <>
            <StaffNote>{t('lks.features.propagation')}</StaffNote>
            {websiteOnly.length > 0 && <StaffNote>{t('lks.features.websiteOnly', { list: websiteOnly.map(name).join(', ') })}</StaffNote>}
        </>}
    </>;
}
