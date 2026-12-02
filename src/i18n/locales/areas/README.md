# Area strings

One pair of files per design area, for example `directory.en.json` and `directory.es.json`. They are merged over `../en.json` and `../es.json` when the app starts (`src/i18n/index.js`), so a key here adds a string or overrides the main file's.

Both languages must have the same keys: `tests/unit/areaLocales.test.js` checks this.
