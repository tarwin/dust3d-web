// Type-checks the app, .vue files included. vue-tsc needs TypeScript's JavaScript
// compiler, which TypeScript 7 (the project's) no longer ships, so it runs on
// TypeScript 6, installed as "typescript6".
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
require('vue-tsc').run(require.resolve('typescript6/lib/tsc'));
