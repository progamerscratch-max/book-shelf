# Deploying Book Shelf on Pages (no functions)

Everything is static. `index.html` is the app; sharing cards and the
sitemap are pre-generated static pages, so no Cloud Functions / Pages
Functions are needed.

## Files

- `index.html`, `manifest.json`, `icon-192.png`, `icon-512.png`,
  `robots.txt`, `llms.txt` — deploy as-is.
- `firestore.rules` — deploy to Firestore (ratings + rankings need it).
- `generate-share-pages.mjs` — makes `book/<id>/index.html`,
  `writer/<uid>/index.html`, `books.html` and `sitemap.xml` from the
  public Firestore data.
- `.github/workflows/share-pages.yml` — optional, for GitHub Pages.

## Share cards / sitemap

Run the generator whenever books change, or let it run on a schedule:

- **Cloudflare Pages**: build command
  `node generate-share-pages.mjs --site https://www.book-shelf.eduspace.space`,
  output directory `.`
- **GitHub Pages**: set the `SITE_URL` repository variable and enable
  the included workflow (daily + manual). It commits the generated
  pages back to the repo.
- **Anywhere else**: run
  `node generate-share-pages.mjs --site https://www.book-shelf.eduspace.space`
  locally and upload the generated `book/`, `writer/`, `books.html`
  and `sitemap.xml` with the rest of the site.

That's the only setup: the generator also rewrites the domain in
`index.html`, `robots.txt` and `llms.txt` to the `--site` address and
turns `CLEAN_URLS` on in `index.html`, so "Copy link" hands out
`https://www.book-shelf.eduspace.space/book/<id>/` (the form with the sharing card)
instead of the `#/book/<id>` form. No hand-editing needed, and
re-running it after a domain change re-points everything. It works
under a subpath too (e.g. `https://your-name.github.io/book-shelf`).
