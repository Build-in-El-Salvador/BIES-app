import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
    categoryLabel, categorySection, DINING, DIRECTORY_CATEGORIES, HEALTH, sectionCategories,
} from '../../src/components/directory/categories.js';

// The server's lists, read from its source (this test runs without it).
const serverList = (file, name) => {
    const source = readFileSync(new URL(`../../server/src/${file}`, import.meta.url), 'utf8');
    const body = source.match(new RegExp(`export const ${name} = \\[([^\\]]*)\\]`))?.[1];
    assert.ok(body, `${name} in ${file}`);
    return [...body.matchAll(/'([^']+)'/g)].map((m) => m[1]);
};

test('the app and the server know the same categories, sections included', () => {
    assert.deepEqual(DIRECTORY_CATEGORIES, serverList('controllers/directory.controller.ts', 'DIRECTORY_CATEGORIES'));
    assert.deepEqual(DINING, serverList('services/directorySections.ts', 'DINING_CATEGORIES'));
    assert.deepEqual(HEALTH, serverList('services/directorySections.ts', 'HEALTH_CATEGORIES'));
    for (const c of [...DINING, ...HEALTH]) assert.ok(DIRECTORY_CATEGORIES.includes(c), c);
});

test('each business is in one section: Dining, Health or Services', () => {
    assert.equal(categorySection('cafe'), 'dining');
    assert.equal(categorySection('chiropractor'), 'health');
    assert.equal(categorySection('health'), 'health');
    assert.equal(categorySection('legal'), 'services');
    assert.equal(categorySection(undefined), 'services');
    const services = sectionCategories('services');
    assert.ok(!services.some((c) => DINING.includes(c) || HEALTH.includes(c) || c === 'food'));
    assert.deepEqual(sectionCategories('health'), HEALTH);
    // "Other" comes last in Health, as in Services.
    assert.equal(HEALTH.at(-1), 'health');
    assert.equal(services.at(-1), 'other');
});

test("a health place is named by its own kind, a service by its category", () => {
    const t = (key, opts) => (key.startsWith('lkd.') ? `[${key}]` : opts?.defaultValue ?? `{${key}}`);
    assert.equal(categoryLabel(t, 'dentist'), '[lkd.health.dentist]');
    assert.equal(categoryLabel(t, 'bar'), '[lkd.venue.bar]');
    assert.equal(categoryLabel(t, 'tech'), '{directory.categories.tech}');
});
