/**
 * Kinds of business in BIES Trusted, as the server's DIRECTORY_CATEGORIES
 * (server/src/controllers/directory.controller.ts). Labels:
 * directory.categories.* in the locale files.
 */
export const DINING = ['restaurant', 'cafe', 'bar'];
export const sectionCategories = section => section === 'dining' ? DINING : section === 'services'
    ? DIRECTORY_CATEGORIES.filter(c => !DINING.includes(c) && c !== 'food') : DIRECTORY_CATEGORIES;
export const DIRECTORY_CATEGORIES = [
    'restaurant', 'cafe', 'bar', 'food', 'home', 'construction', 'legal', 'finance', 'real-estate', 'health', 'beauty',
    'auto', 'tech', 'education', 'travel', 'transport', 'shopping', 'professional', 'other',
];
