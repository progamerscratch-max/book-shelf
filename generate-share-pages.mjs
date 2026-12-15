#!/usr/bin/env node
// Static share-card pages for Book Shalf — no server functions needed.
//
// Crawlers (Facebook, WhatsApp, X, search engines) do not run JavaScript,
// so each book and writer gets a tiny static page with the right Open
// Graph / Twitter card (book title + part of the description, or the
// writer's name) that redirects human visitors into the app:
//
//   book/<bookId>/index.html      ->  /book/<bookId>/
//   writer/<uid>/index.html       ->  /writer/<uid>/
//   books.html                    ->  a plain index of every book (for search engines)
//   sitemap.xml                   ->  home + books.html + every book/writer page
//
// Data is read from Firestore's public REST API (books and profiles are
// world-readable), so no credentials are needed.
//
// Usage:
//   node generate-share-pages.mjs --site https://www.book-shelf.eduspace.space
//   SITE_URL=https://www.book-shelf.eduspace.space node generate-share-pages.mjs
//
// Options: --site <url>  --out <dir, default .>  --project <firebase project id>
// Run it as the build command on Cloudflare Pages, or on a schedule with
// the included GitHub Actions workflow, so new books get pages too.
// It also points index.html / robots.txt / llms.txt at --site and turns
// CLEAN_URLS on in index.html, so "Copy link" hands out the /book/<id>/
// form with the sharing card — no manual edits needed. (Only the
// https:// placeholder domain is replaced; the Firebase authDomain in
// index.html is left untouched.)
import { mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf('--' + name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const SITE = (opt('site', process.env.SITE_URL || 'https://www.book-shelf.eduspace.space')).replace(/\/$/, '');
const OUT = opt('out', '.');
const PROJECT = opt('project', process.env.FIREBASE_PROJECT || 'book-430aa');

const esc = s => String(s || '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const excerpt = s => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 200);

// Firestore REST returns typed values: { stringValue }, { integerValue }, …
const val = f => !f ? '' :
  f.stringValue !== undefined ? f.stringValue :
  f.integerValue !== undefined ? Number(f.integerValue) :
  f.doubleValue !== undefined ? f.doubleValue :
  f.booleanValue !== undefined ? f.booleanValue : '';
const fields = doc => Object.fromEntries(
  Object.entries(doc.fields || {}).map(([k, v]) => [k, val(v)]));
const docId = doc => doc.name.split('/').pop();

async function listCollection(name) {
  const docs = [];
  let pageToken = '';
  do {
    const url = 'https://firestore.googleapis.com/v1/projects/' + PROJECT
      + '/databases/(default)/documents/' + name + '?pageSize=1000'
      + (pageToken ? '&pageToken=' + encodeURIComponent(pageToken) : '');
    const r = await fetch(url);
    if (!r.ok) throw new Error('Firestore ' + name + ': HTTP ' + r.status + ' ' + (await r.text()).slice(0, 200));
    const j = await r.json();
    docs.push(...(j.documents || []));
    pageToken = j.nextPageToken || '';
  } while (pageToken);
  return docs;
}

function cardPage({ title, desc, pagePath, hash, type, ld, lang, image }) {
  const url = SITE + pagePath;
  image = image || (SITE + '/icon-512.png');
  return `<!doctype html>
<html lang="${esc(lang || 'en')}">
<head>
<meta charset="utf-8">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${esc(url)}">
<meta property="og:type" content="${esc(type)}">
<meta property="og:site_name" content="書架仔 Book Shalf">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${esc(url)}">
<meta property="og:image" content="${esc(image)}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(title)}">
<meta name="twitter:description" content="${esc(desc)}">
<meta name="twitter:image" content="${esc(image)}">
<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, '\\u003c')}</script>
<script>location.replace('../../?${hash}');</script>
</head>
<body>
<h1>${esc(title)}</h1>
<p>${esc(desc)}</p>
<p><a href="../../?${hash}">Open in 書架仔 Book Shalf</a></p>
</body>
</html>
`;
}


const charW = ch => /[\u1100-\u11FF\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60]/.test(ch) ? 1 : 0.55;
function wrapText(text, maxEm, maxLines) {
  const lines = []; let line = '', w = 0;
  for (const ch of String(text || '').replace(/\s+/g, ' ').trim()) {
    const cw = charW(ch);
    if (w + cw > maxEm && line) { lines.push(line.trim()); line = ''; w = 0; if (lines.length === maxLines) break; }
    if (ch === ' ' && !line) continue;
    line += ch; w += cw;
  }
  if (lines.length < maxLines && line.trim()) lines.push(line.trim());
  const joined = lines.join(' ');
  if (joined.length < String(text || '').replace(/\s+/g, ' ').trim().length && lines.length) {
    lines[lines.length - 1] = lines[lines.length - 1].replace(/.$/, '…');
  }
  return lines;
}
const LANG_LABEL = { en:'English','zh-Hans':'简体中文','zh-Hant':'繁體中文',hi:'हिन्दी',es:'Español',fr:'Français',ar:'العربية',bn:'বাংলা',pt:'Português',ru:'Русский',ur:'اردو',id:'Bahasa Indonesia',de:'Deutsch',ja:'日本語',mr:'मराठी',te:'తెలుగు',tr:'Türkçe',ta:'தமிழ்',vi:'Tiếng Việt',ko:'한국어' };
function ogCardSvg({ kicker, title, desc, author, pills }) {
  const titleLines = wrapText(title, 11.5, 2);
  const descLines = wrapText(desc, 27, 3);
  const titleSize = titleLines.some(l => [...l].reduce((a, c) => a + charW(c), 0) > 9.5) ? 78 : 94;
  let y = 205;
  const titleSvg = titleLines.map(l => `<text x="72" y="${y += titleSize + 16}" font-size="${titleSize}" font-weight="700" fill="#ffffff">${esc(l)}</text>`).join('\n');
  y += 30;
  const descSvg = descLines.map(l => `<text x="72" y="${y += 50}" font-size="38" fill="#c9ccd4">${esc(l)}</text>`).join('\n');
  const initial = esc([...(author || 'B')][0] || 'B');
  let px = 1160;
  const pillSvg = (pills || []).filter(Boolean).reverse().map(t => {
    const w = Math.round([...t].reduce((a, c) => a + charW(c), 0) * 28) + 50;
    px -= w;
    const g = `<g><rect x="${px}" y="522" width="${w}" height="54" rx="27" fill="#1c1e26" stroke="#33363f"/><text x="${px + w / 2}" y="558" font-size="28" fill="#e8eaf0" text-anchor="middle">${esc(t)}</text></g>`;
    px -= 14;
    return g;
  }).join('\n');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630" font-family="'Noto Sans CJK TC','Noto Sans CJK SC','Noto Sans CJK JP','Noto Sans CJK KR','Noto Sans',sans-serif">
<defs>
<radialGradient id="glow" cx="78%" cy="0%" r="90%">
<stop offset="0%" stop-color="#5a2d3a"/><stop offset="45%" stop-color="#2b1e33"/><stop offset="100%" stop-color="#0d0e13"/>
</radialGradient>
<linearGradient id="fade" x1="0" y1="0" x2="0" y2="1">
<stop offset="55%" stop-color="#0d0e13" stop-opacity="0"/><stop offset="100%" stop-color="#0d0e13" stop-opacity="0.85"/>
</linearGradient>
</defs>
<rect width="1200" height="630" fill="url(#glow)"/>
<rect width="1200" height="630" fill="url(#fade)"/>
<text x="72" y="82" font-size="34" font-weight="700" fill="#e5484d">Book Shalf</text>
${titleSvg}
${descSvg}
<circle cx="100" cy="549" r="28" fill="#146c2e"/>
<text x="100" y="560" font-size="30" font-weight="700" fill="#ffffff" text-anchor="middle">${initial}</text>
<text x="146" y="561" font-size="34" fill="#e8eaf0">${esc(author || '')}</text>
${pillSvg}
</svg>
`;
}
async function fetchSocial() {
  // Ratings + view counts for the card pills, via collection-group query.
  const out = new Map();
  for (const cg of ['ratings', 'views']) {
    try {
      const r = await fetch('https://firestore.googleapis.com/v1/projects/' + PROJECT +
        '/databases/(default)/documents:runQuery', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ structuredQuery: { from: [{ collectionId: cg, allDescendants: true }], limit: 10000 } })
      });
      if (!r.ok) continue;
      for (const row of await r.json()) {
        if (!row.document) continue;
        const parts = row.document.name.split('/');
        const bookId = parts[parts.indexOf('books') + 1];
        const e = out.get(bookId) || { stars: 0, ratings: 0, views: 0 };
        if (cg === 'ratings') { e.stars += Number(val((row.document.fields || {}).stars)) || 0; e.ratings++; }
        else e.views++;
        out.set(bookId, e);
      }
    } catch (e) { /* pills are optional */ }
  }
  return out;
}

async function writePage(rel, html) {
  const file = path.join(OUT, rel);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, html);
}

const [bookDocs, profileDocs, social] = await Promise.all([listCollection('books'), listCollection('profiles'), fetchSocial()]);
const books = bookDocs.map(d => ({ id: docId(d), ...fields(d) }));
const profiles = profileDocs.map(d => ({ id: docId(d), ...fields(d) }));

// Start clean so removed books/writers lose their pages.
await rm(path.join(OUT, 'book'), { recursive: true, force: true });
await rm(path.join(OUT, 'writer'), { recursive: true, force: true });

const urls = [{ loc: SITE + '/', priority: '1.0' }, { loc: SITE + '/info', priority: '0.7' }, { loc: SITE + '/books.html', priority: '0.9' }];

for (const b of books) {
  const title = (b.title || 'Untitled') + ' – Book Shalf';
  const desc = excerpt(b.desc) || ((b.author || b.owner || '') + ' · ' + (b.pages || '') + ' pages');
  const soc = social.get(b.id) || { stars: 0, ratings: 0, views: 0 };
  await writePage(path.join('book', b.id, 'og.svg'), ogCardSvg({
    kicker: 'Book', title: b.title || 'Untitled', desc: excerpt(b.desc),
    author: b.author || b.owner || '',
    pills: [
      soc.ratings ? '★ ' + (soc.stars / soc.ratings).toFixed(1) + ' (' + soc.ratings + ')' : '',
      soc.views ? soc.views + (soc.views === 1 ? ' view' : ' views') : '',
      b.pages ? b.pages + ' pages' : '',
      LANG_LABEL[b.lang] || b.lang || ''
    ]
  }));
  await writePage(path.join('book', b.id, 'index.html'), cardPage({
    title, desc, pagePath: '/book/' + b.id + '/', hash: 'book=' + b.id, type: 'book', lang: b.lang,
    image: SITE + '/book/' + b.id + '/og.png',
    ld: { '@context': 'https://schema.org', '@type': 'Book', name: b.title || 'Untitled',
          author: { '@type': 'Person', name: b.author || b.owner || '' },
          description: excerpt(b.desc), inLanguage: b.lang || 'en', numberOfPages: b.pages || undefined,
          url: SITE + '/book/' + b.id + '/' }
  }));
  urls.push({ loc: SITE + '/book/' + b.id + '/', priority: '0.8' });
}

// Writers: everyone with a profile, plus anyone who has published a book.
const writers = new Map();
for (const p of profiles) writers.set(p.id, { id: p.id, name: p.name || '', bio: p.bio || '' });
for (const b of books) {
  if (b.ownerId && !writers.has(b.ownerId)) writers.set(b.ownerId, { id: b.ownerId, name: b.owner || b.author || '', bio: '' });
}
for (const w of writers.values()) {
  if (!w.name) continue;
  const desc = excerpt(w.bio) || (w.name + ' on 書架仔 Book Shalf');
  const mine = books.filter(b => b.ownerId === w.id);
  await writePage(path.join('writer', w.id, 'og.svg'), ogCardSvg({
    kicker: 'Writer', title: w.name, desc: excerpt(w.bio), author: w.name,
    pills: [mine.length ? mine.length + (mine.length === 1 ? ' book' : ' books') : '']
  }));
  await writePage(path.join('writer', w.id, 'index.html'), cardPage({
    title: w.name + ' – Book Shalf', desc, pagePath: '/writer/' + w.id + '/', hash: 'writer=' + w.id, type: 'profile',
    image: SITE + '/writer/' + w.id + '/og.png',
    ld: { '@context': 'https://schema.org', '@type': 'Person', name: w.name, description: desc, url: SITE + '/writer/' + w.id + '/' }
  }));
  urls.push({ loc: SITE + '/writer/' + w.id + '/', priority: '0.6' });
}

// A plain, crawlable index of every book.
const indexHtml = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>All books – 書架仔 Book Shalf</title>
<meta name="description" content="Every book published on 書架仔 Book Shalf, in Japanese, English, Spanish, Traditional Chinese and Korean.">
<link rel="canonical" href="${esc(SITE)}/books.html">
</head>
<body>
<h1>書架仔 Book Shalf</h1>
<ul>
${books.map(b => '  <li><a href="book/' + esc(b.id) + '/">' + esc(b.title || 'Untitled') + '</a>'
  + (b.author || b.owner ? ' — ' + esc(b.author || b.owner) : '')
  + (b.desc ? '<br>' + esc(excerpt(b.desc)) : '') + '</li>').join('\n')}
</ul>
</body>
</html>
`;
await writePage('books.html', indexHtml);

const sitemap = '<?xml version="1.0" encoding="UTF-8"?>\n'
  + '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
  + urls.map(u => '  <url><loc>' + esc(u.loc) + '</loc><priority>' + u.priority + '</priority></url>').join('\n')
  + '\n</urlset>\n';
await writePage('sitemap.xml', sitemap);

// Point the site files at SITE and enable clean share URLs, so deploying
// is just "run the generator with --site" — no hand-editing the domain in
// three files or flipping CLEAN_URLS afterwards. Safe to re-run, including
// after a domain change.
const PLACEHOLDER = 'https://book-430aa.firebaseapp.com';
async function rewriteSiteFile(name, transform) {
  const file = path.join(OUT, name);
  let text;
  try { text = await readFile(file, 'utf8'); } catch { return; }
  const next = transform(text.split(PLACEHOLDER).join(SITE));
  if (next !== text) await writeFile(file, next);
}
await rewriteSiteFile('index.html', t => t
  .replace(/const CLEAN_URLS = false;/, 'const CLEAN_URLS = true;')
  .replace(/(<link rel="canonical" href=")[^"]*(")/, '$1' + SITE + '/$2')
  .replace(/(<meta property="og:url" content=")[^"]*(")/, '$1' + SITE + '/$2')
  .replace(/(<meta property="og:image" content=")[^"]*(")/, '$1' + SITE + '/icon-512.png$2')
  .replace(/(<meta name="twitter:image" content=")[^"]*(")/, '$1' + SITE + '/icon-512.png$2')
  .replace(/("url":")[^"]*(")/, '$1' + SITE + '/$2')
  .replace(/("target":")[^"]*(")/, '$1' + SITE + '/?q={search_term_string}$2'));
await rewriteSiteFile('robots.txt', t =>
  /^Sitemap:.*$/m.test(t)
    ? t.replace(/^Sitemap:.*$/m, 'Sitemap: ' + SITE + '/sitemap.xml')
    : t.replace(/\s*$/, '\n\nSitemap: ' + SITE + '/sitemap.xml\n'));
await rewriteSiteFile('llms.txt', t => t
  // Re-point the known page links if the domain changed since last run.
  .replace(/https:\/\/[^\s)\]]+?(?=\/(?:#\/(?:rankings|upload)|book\/\{bookId\}\/|writer\/\{uid\}\/|books\.html)|[)\s]|\/[)\s])/g, SITE)
  .replace(/^- Replace the domain above.*\n?/m, ''));

console.log('Generated ' + books.length + ' book pages, ' + writers.size + ' writer pages, books.html and sitemap.xml ('
  + urls.length + ' URLs) for ' + SITE + ' into ' + OUT);
