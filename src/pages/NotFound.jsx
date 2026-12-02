import { useTranslation } from 'react-i18next';
import { Compass } from 'lucide-react';
import { useFeatureFlags } from '../context/FeatureFlagsContext';
import { StatePage } from '../design/kit';

/**
 * A page that isn't there, or isn't on for this account or copy of the app
 * (FeatureRoute): the design study's state page. Its action opens the
 * Directory, or the first section that's on when the Directory is off.
 */
const NotFound = () => {
    const { t } = useTranslation();
    const { flags } = useFeatureFlags();
    const [key, to] = [['openDirectory', '/directory', 'directory'], ['openEvents', '/events', 'events'], ['openMembers', '/members', 'members']]
        .find(([, , flag]) => flags[flag] !== false) || ['openSettings', '/settings'];
    return <StatePage title={t('lk.notFound.title')} icon={Compass} tone="sand" body={t('lk.notFound.body')}
        action={{ label: t('lk.notFound.' + key), to }} />;
};

export default NotFound;
