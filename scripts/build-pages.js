// Writes one HTML file per page (dist/product.html, dist/technology.html, ...) from the built index.html,
// each with its own title, description, canonical URL and the right view shown first, so search engines
// can index every page. Also writes sitemap.xml for the indexable pages.
const fs = require('fs');
const path = require('path');

const rootDir = path.join(__dirname, '..');
const outDir = path.join(rootDir, 'dist');
const routes = JSON.parse(fs.readFileSync(path.join(rootDir, 'public', 'js', 'routes.js'), 'utf8').replace(/^[\s\S]*?export default/, '').replace(/;\s*$/, ''));
const SITE = 'https://orbsurv.com';
const indexHtml = fs.readFileSync(path.join(outDir, 'index.html'), 'utf8');

const esc = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

function setAttr(html, pattern, value) {
  if (!pattern.test(html)) throw new Error(`build-pages: pattern not found: ${pattern}`);
  return html.replace(pattern, (m, pre, _old, post) => `${pre}${esc(value)}${post}`);
}

function pageHtml(view, r) {
  const url = SITE + r.path;
  let html = indexHtml;
  html = html.replace(/<title>[^<]*<\/title>/, `<title>${esc(r.title)}</title>`);
  html = setAttr(html, /(<meta name="description"\s+content=")([^"]*)(")/, r.description);
  html = setAttr(html, /(<link rel="canonical" href=")([^"]*)(")/, url);
  html = setAttr(html, /(<meta property="og:url" content=")([^"]*)(")/, url);
  html = setAttr(html, /(<meta property="og:title" content=")([^"]*)(")/, r.title);
  html = setAttr(html, /(<meta property="og:description"\s+content=")([^"]*)(")/, r.description);
  html = setAttr(html, /(<meta name="twitter:url" content=")([^"]*)(")/, url);
  html = setAttr(html, /(<meta name="twitter:title" content=")([^"]*)(")/, r.title);
  html = setAttr(html, /(<meta name="twitter:description"\s+content=")([^"]*)(")/, r.description);
  if (r.noindex) html = setAttr(html, /(<meta name="robots" content=")([^"]*)(")/, 'noindex, follow');
  if (view !== 'home') {
    html = html.replace('id="view-home" class="view-section active-view"', 'id="view-home" class="view-section"');
    const re = new RegExp(`id="view-${view}" class="view-section"`);
    if (!re.test(html)) throw new Error(`build-pages: view not found: ${view}`);
    html = html.replace(re, `id="view-${view}" class="view-section active-view"`);
  }
  return html;
}

for (const [view, r] of Object.entries(routes)) {
  const html = pageHtml(view, r);
  const file = r.path === '/' ? 'index.html' : `${r.path.slice(1)}.html`;
  fs.writeFileSync(path.join(outDir, file), html);
  console.log(`Page ${r.path} -> dist/${file}`);
}

const today = new Date().toISOString().slice(0, 10);
const urls = Object.values(routes)
  .filter((r) => !r.noindex)
  .map((r) => `  <url>\n    <loc>${SITE}${r.path}</loc>\n    <lastmod>${today}</lastmod>\n    <priority>${r.path === '/' ? '1.0' : '0.8'}</priority>\n  </url>`)
  .join('\n');
fs.writeFileSync(path.join(outDir, 'sitemap.xml'),
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`);
console.log('Wrote dist/sitemap.xml');
