#!/usr/bin/env node
// Static share-card pages for Book Shelf — no server functions needed.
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

function cardPage({ title, desc, pagePath, hash, type, ld, lang }) {
  const url = SITE + pagePath;
  const image = SITE + '/icon-512.png';
  return `<!doctype html>
<html lang="${esc(lang || 'en')}">
<head>
<meta charset="utf-8">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${esc(url)}">
<meta property="og:type" content="${esc(type)}">
<meta property="og:site_name" content="Book Shelf 書架">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${esc(url)}">
<meta property="og:image" content="${esc(image)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(title)}">
<meta name="twitter:description" content="${esc(desc)}">
<meta name="twitter:image" content="${esc(image)}">
<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, '\\u003c')}</script>
<script>location.replace('../../#${hash}');</script>
</head>
<body>
<h1>${esc(title)}</h1>
<p>${esc(desc)}</p>
<p><a href="../../#${hash}">Open in Book Shelf 書架</a></p>
</body>
</html>
`;
}

async function writePage(rel, html) {
  const file = path.join(OUT, rel);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, html);
}

const [bookDocs, profileDocs] = await Promise.all([listCollection('books'), listCollection('profiles')]);
const books = bookDocs.map(d => ({ id: docId(d), ...fields(d) }));
const profiles = profileDocs.map(d => ({ id: docId(d), ...fields(d) }));

// Start clean so removed books/writers lose their pages.
await rm(path.join(OUT, 'book'), { recursive: true, force: true });
await rm(path.join(OUT, 'writer'), { recursive: true, force: true });

const urls = [{ loc: SITE + '/', priority: '1.0' }, { loc: SITE + '/books.html', priority: '0.9' }];

for (const b of books) {
  const title = (b.title || 'Untitled') + ' – Book Shelf';
  const desc = excerpt(b.desc) || ((b.author || b.owner || '') + ' · ' + (b.pages || '') + ' pages');
  await writePage(path.join('book', b.id, 'index.html'), cardPage({
    title, desc, pagePath: '/book/' + b.id + '/', hash: '/book/' + b.id, type: 'book', lang: b.lang,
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
  const desc = excerpt(w.bio) || (w.name + ' on Book Shelf 書架');
  await writePage(path.join('writer', w.id, 'index.html'), cardPage({
    title: w.name + ' – Book Shelf', desc, pagePath: '/writer/' + w.id + '/', hash: '/writer/' + w.id, type: 'profile',
    ld: { '@context': 'https://schema.org', '@type': 'Person', name: w.name, description: desc, url: SITE + '/writer/' + w.id + '/' }
  }));
  urls.push({ loc: SITE + '/writer/' + w.id + '/', priority: '0.6' });
}

// A plain, crawlable index of every book.
const indexHtml = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>All books – Book Shelf 書架</title>
<meta name="description" content="Every book published on Book Shelf 書架, in Japanese, English, Spanish, Traditional Chinese and Korean.">
<link rel="canonical" href="${esc(SITE)}/books.html">
</head>
<body>
<h1>Book Shelf 書架</h1>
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
