// The repository uses relative paths. The extension page loads its images over HTTPS.
const fs = require('node:fs');
const path = require('node:path');

const out = process.argv[2];
if (!out) throw new Error('usage: node scripts/vscode-readme.js <output file>');

const root = path.join(__dirname, '..');
const base = 'https://raw.githubusercontent.com/aladd04/decompr/main/';
const text = fs.readFileSync(path.join(root, 'README.md'), 'utf8').replace(
  /!\[([^\]]*)\]\(([^)]+)\)/g,
  (_, alt, source) => {
    const image = source === 'docs/images/decompr.svg' ? 'docs/images/decompr.png' : source;
    if (!alt.trim() || !/^docs\/images\/[\w-]+\.png$/.test(image)) {
      throw new Error('Expected a PNG with alt text under docs/images/ for ' + source);
    }
    if (!fs.statSync(path.join(root, image)).isFile()) throw new Error('Missing image ' + image);
    return '![' + alt + '](' + base + image + ')';
  }
);

fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
fs.writeFileSync(out, text);
