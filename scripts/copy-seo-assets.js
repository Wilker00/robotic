const fs = require('fs');
const path = require('path');

const rootDir = path.join(__dirname, '..');
const srcDir = path.join(rootDir, 'public');
const outDir = path.join(rootDir, 'dist');

const filesToCopy = ['robots.txt', 'sitemap.xml', '404.html', 'r1.html'];

fs.mkdirSync(outDir, { recursive: true });

for (const filename of filesToCopy) {
  const src = path.join(srcDir, filename);
  const dst = path.join(outDir, filename);
  if (!fs.existsSync(src)) continue;
  fs.copyFileSync(src, dst);
  console.log(`Copied ${filename} -> dist/${filename}`);
}

