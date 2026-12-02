/**
 * Kinds of business in BIES Trusted, as the server's DIRECTORY_CATEGORIES
 * (server/src/controllers/directory.controller.ts). Labels:
 * directory.categories.* in the locale files.
 */
export const DINING = ['restaurant', 'cafe', 'bar'];
// Health & wellness, a section of its own since 2 Dec 2026 (Mike). "health"
// is the one category these places had before: in the section it's "Other".
export const HEALTH = [
    'doctor', 'dentist', 'hospital', 'clinic', 'chiropractor', 'physiotherapy', 'mental-health', 'pharmacy',
    'laboratory', 'eye-care', 'fitness', 'spa', 'health',
];
export const DIRECTORY_CATEGORIES = [
    'restaurant', 'cafe', 'bar', 'food', 'home', 'construction', 'legal', 'finance', 'real-estate', 'health', 'beauty',
    'auto', 'tech', 'education', 'travel', 'transport', 'shopping', 'professional', 'other',
    ...HEALTH.filter(c => c !== 'health'),
];
/** The section a business is in, by its category: Dining, Health or Services. */
export const categorySection = category => DINING.includes(category) ? 'dining' : HEALTH.includes(category) ? 'health' : 'services';
export const sectionCategories = section => section === 'dining' ? DINING : section === 'health' ? HEALTH : section === 'services'
    ? DIRECTORY_CATEGORIES.filter(c => categorySection(c) === 'services' && c !== 'food') : DIRECTORY_CATEGORIES;
/** A business's kind, as its section names it: a venue's type, a health place's kind, else its category. */
export const categoryLabel = (t, category) => {
    const section = categorySection(category);
    if (section === 'services') return t(`directory.categories.${category}`);
    return t((section === 'dining' ? 'lkd.venue.' : 'lkd.health.') + category, { defaultValue: t(`directory.categories.${category}`) });
};
