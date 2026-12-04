/**
 * Adds the favicon to the page Theia generates, which has no hook for it. Without it, browsers ask for
 * /favicon.ico at the root of the domain, outside the application's folder on GitHub Pages.
 */
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const frontend = resolve(here, 'lib', 'frontend');
const link = '<link rel="icon" type="image/svg+xml" href="./favicon.svg">';

copyFileSync(resolve(here, 'resources', 'favicon.svg'), resolve(frontend, 'favicon.svg'));
const index = resolve(frontend, 'index.html');
const html = readFileSync(index, 'utf8');
if (!html.includes(link)) {
    writeFileSync(index, html.replace('</head>', `  ${link}\n</head>`));
}
console.log('Favicon added');
