/**
 * Area string files (src/i18n/locales/areas): every English key has a Spanish
 * one and the other way round, and every file is valid JSON.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

const dir = new URL('../../src/i18n/locales/areas/', import.meta.url);
const keys = (value, prefix = '') => Object.entries(value).flatMap(([key, item]) =>
    item && typeof item === 'object' && !Array.isArray(item) ? keys(item, prefix + key + '.') : [prefix + key]);

test('area string files come in matching English and Spanish pairs', () => {
    const files = readdirSync(dir).filter((name) => name.endsWith('.json'));
    for (const name of files.filter((file) => file.endsWith('.en.json'))) {
        const twin = name.replace(/\.en\.json$/, '.es.json');
        assert.ok(files.includes(twin), `${twin} is missing`);
        const en = keys(JSON.parse(readFileSync(new URL(name, dir), 'utf8'))).sort();
        const es = keys(JSON.parse(readFileSync(new URL(twin, dir), 'utf8'))).sort();
        assert.deepEqual(es, en, `${name} and ${twin} have different keys`);
    }
    for (const name of files.filter((file) => file.endsWith('.es.json'))) {
        assert.ok(files.includes(name.replace(/\.es\.json$/, '.en.json')), `${name} has no English twin`);
    }
});
