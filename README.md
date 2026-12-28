# manga-list-mangadex

[![tests](https://github.com/dcostaz/manga-list-mangadex/actions/workflows/tests.yml/badge.svg?branch=main)](https://github.com/dcostaz/manga-list-mangadex/actions/workflows/tests.yml)
[![release-runtime-zip](https://github.com/dcostaz/manga-list-mangadex/actions/workflows/release-runtime-zip.yml/badge.svg?branch=main)](https://github.com/dcostaz/manga-list-mangadex/actions/workflows/release-runtime-zip.yml)
[![download-runtime-zip](https://img.shields.io/badge/download-runtime_zip-0969da?logo=github)](https://github.com/dcostaz/manga-list-mangadex/releases/download/runtime-latest/manga-list-mangadex-runtime.zip)

The [Manga List](https://dozlab.net/) tracker plugin for [MangaDex](https://mangadex.org), a manga reading site with a public API, a
per-account followed list with reading statuses and ratings, and chapters it hosts itself. Contract **4.12.0**
(`docs/plugins/host-capability-contract.md` in the host repo), built on `@manga-list/plugin-sdk` in the template's
shape (`Plan-2026Q4-tracker-plugin-standardization.md`, Phase 4; the sync refactor's amendments A27–A30,
`Plan-2026Q4-sync-refactor.md`). 4.4.0 (§2.4.1, A32–A38; `Plan-2026Q4-interface-refactor-tracker-search.md`, Phase 2)
adds what Tracker Search shows: each candidate's record, `lookup`'s display part, `cancelled`, and every hit on
`allHits`. 4.5.0 (A39; `Plan-2026Q3-viewer-reading-experience.md`, Phase 6) has each chapter of `listChapters` carry its
number and its pages where MangaDex states them, for the Viewer's chapter list.

Settings reference: [docs/settings.md](docs/settings.md). What happened to each 3.x method:
[docs/nothing-lost.md](docs/nothing-lost.md).

This plugin is listed on Manga List's [Plugins page](https://dozlab.net/plugins/); [Install a
plugin](https://dozlab.net/docs/plugins/#install-a-plugin) in its Docs says how to add it to the app.

## Shape

```
src/runtime/apiwrappers/reg-mangadex/
  client-mangadex.cjs     L4: api.mangadex.org — the password/refresh grants, the endpoints, the 100-id batches,
                          the feed's pages, the at-home servers, the HTML-edge normalizer
  mapping-mangadex.cjs    L3b: pure — MangaDex's shapes → the contract's DTOs (and the search ranking); the
                          client never imports it
  plugin-mangadex.cjs     L3a: the template's generic definition (bindings by convention), plus two explicit
                          bindings: summarizeEntries batched, searchCovers' title match
  plugin-package.json     the manifest
  mangadex-api-settings.{definition,values}.json
  images/mangadex-icon.svg
```

Every offer the contract has for a tracker is declared and bound: `credential`, `search.query`, `search.lookup`,
`enrich`, `enrich.cover`, `sync.pull`, `sync.push`, `sync.list`, `subscribe.add`, `subscribe.remove`, `watch.entry`,
`watch.list`, `watch.summary`, `retrieve.chapterList`, `retrieve.chapterPages`.

## What MangaDex is, as this plugin relies on it

From MangaDex's API documentation and the 3.x wrapper's live-confirmed behaviour:

- **Sign-in** is OAuth2 against `auth.mangadex.org`'s realm with a *personal API client*: the password grant
  (`username`, `password`, `client_id`, `client_secret`, form-encoded) mints a 15-minute access token and a refresh
  token; the refresh grant renews the access token. The plugin renews an expired token with the refresh grant, falls
  back to the password grant when the refresh is refused, and re-signs in once (and replays once) when MangaDex
  rejects a token (401). Tokens stay in memory, per credential slot; the host never stores them.
- **Search is authenticated** (owner ruling 2026-07-17): `searchOptions.requiresCredential: true`. One
  `GET /manga?title=` with `includes[]` author, artist and cover_art carries everything a candidate needs, its
  record (`detail`, A32) included: titles with their language (main, alternate, native, romanized), descriptions per
  language as plain text, the cover's sizes, original language, demographic, content rating, final volume and chapter,
  tags with their group, related works, external links and translated languages; what a row lacks is absent. Without
  `allHits` the rows are ranked and filtered by the `search.*` settings, as for *Link a source*; with it (A35, Tracker
  Search only) the given title is asked for `search.resultCap` rows (25 by default, A36) and every content rating,
  every row answered, cached apart from the filtered answer.
- **Lookup** (A33) answers the manga in full and, a second read of one id, its statistics
  (`GET /statistics/manga/{id}`): MangaDex's average rating out of 10 with its votes, and its follows. A failed
  statistics read leaves the rest. A series MangaDex marks `cancelled` is `cancelled` (A34).
- **The reading list**: `GET /manga/status` answers every manga the account has a reading status for, in one call;
  titles and alternate titles come from `GET /manga?ids[]=` and ratings from `GET /rating?manga[]=`, 100 ids per call.
  Every entry carries `altTitles` (A30): the manga's alternate titles, the primary left out, from that same title
  lookup (no further request); `null` for a manga the lookup did not answer or whose attributes carry none. An empty
  map arrives as `[]` and is an empty list; an answer without its map or its `data[]` is a `source_error`, never an
  empty list (A25).
- **Reading statuses** are `reading`, `on_hold`, `plan_to_read`, `dropped`, `re_reading`, `completed` — the
  manifest's `push` and `pull` tables, one to one (the 3.x manifest's `paused` and `RE_READING → reading` were wrong,
  F9). The host resolves them; the plugin passes MangaDex's own token both ways.
- **Progress** is a rating only, an integer 1–10 (`progressAxes` `{ axis: 'rating', scale: 'integer' }`); MangaDex
  has no series-level chapter progress. The host's 0 ("cleared") is a `DELETE /rating/{id}`.
- **Subscribing** follows the manga, then sets its status. **Unsubscribing** takes the manga off every list the
  account has at MangaDex (A29, owner Decision 20): `POST /manga/{id}/status` with `status: null` removes its reading
  status — the map the list read answers — then `DELETE /manga/{id}/follow` removes the follow. Either one already
  absent (404) is success; a call failing is that entry's error (a failed status write leaves the follow untouched).
  Retries stay inside the SDK's transport: one call per act (A26).
- **Chapters** (`/manga/{id}/feed`, 500 per page), a manga's languages (`/manga/{id}`) and pages (the at-home
  server, valid 15 minutes for its chapter, resolved on every call; full quality `data[]`) are public:
  `retrieveOptions.requiresCredential: false`, so Retrieving calls them anonymously. Chapters hosted elsewhere
  (`externalUrl`) are left out.
- **Watching**: `queryLive` and `summarizeEntries` report the manga's own state (publication status, last change),
  never the user's list; `queryLive` also its latest chapter (`watchOptions.latestChapter`, A50): the highest number in
  its English chapters, one request to the feed, those hosted elsewhere counted; a manga MangaDex does not return is `not_found`. The system's list
  (`watch.list`) is the system account's reading list, not MangaDex's catalogue: `watchOptions.wholeHolding: false`
  (A28), so a manga missing from it is never taken as missing from MangaDex.

## Build and test

```bash
npm test                    # client, mapping, build, and the contract suite (fixture: tests/fixtures/mangadex-source.cjs)
npm run typecheck           # tsc --noEmit against the SDK's types
npm run check:nothing-lost  # every 3.x public method classified (docs/nothing-lost.md)
npm run build               # dist/manga-list-mangadex-runtime-<version>.zip
```

The zip holds the three files, the manifest (at the root and beside the module), the merged settings and the icon;
never the SDK, which the host places beside the plugin runtime root.

The build writes the manifest's `packageVersion` from `package.json`'s `version` (contract §1.4, A40); never write it
by hand. With two packages of the plugin on disk, the host loads the one with the higher `packageVersion`, so every
release moves the version: major and minor follow the manifest's `pluginContractVersion`, the patch counts the
releases at that contract.

What changed for the people who use the plugin is in [RELEASE-NOTES.md](RELEASE-NOTES.md): `## Unreleased` first, then
one section per release. A change a user notices adds its line there with the change, in plain words: no code name,
setting key or file path.

Live checks, by hand, never in CI (`tests/integration/live.manual.cjs`, read-only):

```bash
ENABLE_REAL_SEARCH_TEST=1 MDX_TEST_USERNAME=… MDX_TEST_PASSWORD=… MDX_TEST_CLIENT_ID=… MDX_TEST_CLIENT_SECRET=… \
  [MDX_TEST_SEARCH_QUERY="..."] npm run test:integration
ENABLE_REAL_LIBRARY_TEST=1 MDX_TEST_USERNAME=… (the same four) npm run test:integration
ENABLE_REAL_RETRIEVE_TEST=1 [MDX_TEST_MANGA_ID=<uuid>] npm run test:integration
```

`@manga-list/plugin-sdk` is a devDependency pinned to the contract's tag
(`git+https://github.com/dozlab-net/manga-list-plugin-sdk.git#v4.12.0`).
