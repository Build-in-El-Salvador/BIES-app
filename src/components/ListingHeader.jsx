import { Link } from 'react-router-dom';
import { Plus, SlidersHorizontal } from 'lucide-react';
import { useTranslation } from 'react-i18next';

export default function ListingHeader({ title, createPath, createLabel, onFilter, expanded }) {
    const { t } = useTranslation();
    return (
        <header className="luma-page-head">
            <h1>{title}</h1>
            <button
                type="button"
                aria-label={t('common.filters')}
                aria-expanded={expanded}
                onClick={onFilter}
            >
                <SlidersHorizontal size={17} />
            </button>
            <Link className="luma-add-link" to={createPath} aria-label={createLabel}>
                <Plus size={24} />
            </Link>
        </header>
    );
}
