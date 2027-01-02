'use strict';

/**
 * MangaDex's mapping: pure, MangaDex's shapes in, the contract's DTOs out. Ported from the 3.x mapper, search-cover,
 * readinglist, querylive, summarizeentries and retrieve tests. Changed on purpose: the status token is MangaDex's
 * own and the host resolves it (A6), where the 3.x wrapper sent the host's enum; confidence is 0–1 (was 0–100); a
 * manga MangaDex does not know is `not_found` in a summary (was `linkState: 'error'`, A4).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { validateResult } = require('@manga-list/plugin-sdk');
const { locateTracker } = require('../../scripts/build-runtime-plugin-package.cjs');
const { manga, mangaId, chapters, TOKENS } = require('../fixtures/mangadex-source.cjs');

const tracker = locateTracker();
const mapping = require(path.join(tracker.dir, `mapping-${tracker.id}.cjs`));

/** @type {import('../../src/runtime/apiwrappers/reg-mangadex/mapping-mangadex.cjs').SearchPolicy} */
const POLICY = { fuzzyThreshold: 0.6, containmentScore: 0.85, candidateLimit: 5, exactMatchPolicy: 'first' };
/** The host's `sanitizeForSearch`, as far as these titles need it: marks, case, spacing and punctuation dropped. @param {string} text */
const FOLD = (text) => text.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
/** @param {string} id @param {string} title @param {Array<Record<string, string>>} [altTitles] */
const row = (id, title, altTitles = []) => ({ id, type: 'manga', attributes: { title: { en: title }, altTitles } });

test('search: candidates carry pluginEntryId, a 0–1 confidence, the canonical URL and the cover thumbnail', () => {
    const out = mapping.search({ query: 'Series 5', rows: [manga(5)], cached: false, fetchedAt: null, policy: POLICY, sanitize: FOLD });
    assert.deepEqual(validateResult('search', out), []);
    assert.equal(out[0].pluginEntryId, mangaId(5));
    assert.equal(out[0].title, 'Series 5');
    assert.equal(out[0].confidence, 1);
    assert.equal(out[0].canonicalUrl, `https://mangadex.org/title/${mangaId(5)}`);
    assert.equal(out[0].coverUrl, `https://uploads.mangadex.org/covers/${mangaId(5)}/cover-5.jpg.256.jpg`);
    assert.deepEqual(out[0].altTitles, ['シリーズ 5', 'Shiriizu 5']);
});

test('search: an exact match (title or alternate) shuts out the fuzzy rows; ties keep MangaDex\'s order', () => {
    const rows = [row('fuzzy', 'Solo Leveling Side Story'), row('alias', 'Na Honjaman Level Up', [{ en: 'Solo Leveling' }]), row('exact', 'Solo Leveling')];
    const out = mapping.search({ query: 'Solo Leveling', rows, cached: false, fetchedAt: null, policy: POLICY, sanitize: FOLD });
    assert.deepEqual(out.map((/** @type {any} */ c) => [c.pluginEntryId, c.confidence]), [['alias', 1], ['exact', 1]]);
});

test('search: without an exact match, rows at or above the fuzzy threshold, best first; containment scores the setting', () => {
    const rows = [row('weak', 'Weak Hero Primary'), row('contains', 'Weak Primary Chronicles'), row('poor', 'Unrelated')];
    const out = mapping.search({ query: 'Weak Primary', rows, cached: false, fetchedAt: null, policy: POLICY, sanitize: FOLD });
    assert.deepEqual(out.map((/** @type {any} */ c) => [c.pluginEntryId, c.confidence]), [['contains', 0.85], ['weak', 0.67]]);
    assert.deepEqual(mapping.search({ query: 'Weak Primary', rows, cached: false, fetchedAt: null, policy: { ...POLICY, fuzzyThreshold: 0.9 }, sanitize: FOLD }), []);
});

test('search: the candidate limit bounds the answer; a cached answer says so, with its fetch time when it has one', () => {
    const rows = Array.from({ length: 8 }, (_, i) => row(`r${i}`, 'Same Title'));
    assert.equal(mapping.search({ query: 'Same Title', rows, cached: false, fetchedAt: null, policy: { ...POLICY, candidateLimit: 3 }, sanitize: FOLD }).length, 3);
    const withTime = mapping.search({ query: 'Series 1', rows: [manga(1)], cached: true, fetchedAt: '2026-01-01T00:00:00Z', policy: POLICY, sanitize: FOLD });
    assert.equal(withTime[0].cached, true);
    assert.equal(withTime[0].fetchedAt, '2026-01-01T00:00:00Z');
    const noTime = mapping.search({ query: 'Series 1', rows: [manga(1)], cached: true, fetchedAt: null, policy: POLICY, sanitize: FOLD });
    assert.equal(noTime[0].cached, true);
    assert.equal(noTime[0].fetchedAt, undefined);
});

test('similarity: titles compare by the host\'s fold, blind to case, spacing and punctuation; containment and word overlap are partial', () => {
    assert.deepEqual(mapping._similarity(['One-Punch Man!'], ['one punch man'], 0.85, FOLD), { exact: true, similarity: 1 });
    assert.deepEqual(mapping._similarity(['Re:Zero'], ['RE ZERO'], 0.85, FOLD), { exact: true, similarity: 1 }, 'spacing apart');
    assert.deepEqual(mapping._similarity(['나 혼자만 레벨업'], ['나혼자만 레벨업'], 0.85, FOLD), { exact: true, similarity: 1 }, 'a title in another script is compared too');
    assert.deepEqual(mapping._similarity(['Berserk'], ['Berserk of Gluttony'], 0.85, FOLD), { exact: false, similarity: 0.85 });
    assert.equal(mapping._similarity(['a b c'], ['a b d'], 0.85, FOLD).similarity, 0.5);
    assert.equal(mapping._similarity(['Weak, Primary'], ['WEAK hero primary!'], 0.85, FOLD).similarity, 2 / 3, 'each word folded the same way');
});

test('lookup and enrich: the contribution — roles from the relationships, genres apart from tags, the format among the tags, the cover thumbnail', () => {
    const detail = mapping.lookup({ manga: manga(3), statistics: null });
    assert.deepEqual(validateResult('lookup', detail), []);
    assert.equal(detail.canonicalUrl, `https://mangadex.org/title/${mangaId(3)}`);
    assert.equal(detail.displayTitle, 'Series 3');
    assert.deepEqual(detail.altTitles, ['シリーズ 3', 'Shiriizu 3']);
    assert.deepEqual(detail.authors, [{ name: 'Author 3', type: 'Author' }]);
    assert.deepEqual(detail.artists, [{ name: 'Artist 3', type: 'Artist' }]);
    assert.deepEqual(detail.genres, ['Action']);
    assert.deepEqual(detail.tags, ['School Life', 'Long Strip']);
    assert.equal(detail.seriesType, 'Manga');
    assert.equal(detail.seriesStatus, 'completed');
    assert.equal(detail.year, 2003);
    assert.equal(detail.description, 'Series 3, a manga.');
    assert.equal(detail.coverUrl, `https://uploads.mangadex.org/covers/${mangaId(3)}/cover-3.jpg.256.jpg`);
    assert.deepEqual(detail.sourceLinks, [{ siteId: 'mangadex', siteLabel: 'MangaDex', seriesUrl: `https://mangadex.org/title/${mangaId(3)}`, isPrimary: true }]);
    assert.equal(mapping.enrich({ value: manga(3), cached: false, fetchedAt: null }).contribution.pluginEntryId, mangaId(3));
    assert.equal(mapping.enrich({ value: manga(3), cached: false, fetchedAt: null }).contribution.canonicalUrl, undefined, 'enrich carries the contribution only');
    // A31: a cached read says so, and when it was fetched; one cached before the time was kept says it was cached alone.
    const cached = mapping.enrich({ value: manga(3), cached: true, fetchedAt: '2026-11-15T00:00:00.000Z' }).contribution;
    assert.deepEqual([cached.cached, cached.fetchedAt], [true, '2026-11-15T00:00:00.000Z']);
    const old = mapping.enrich({ value: manga(3), cached: true, fetchedAt: null }).contribution;
    assert.deepEqual([old.cached, 'fetchedAt' in old], [true, false]);
});

test('lookup: no original language is no type; an unknown publication status is "unknown"; relationships without names add no contributors', () => {
    const bare = { id: 'bare', attributes: { title: { ja: 'タイトル' }, status: 'abandoned', tags: [] }, relationships: [{ id: 'x', type: 'author' }] };
    const detail = mapping.lookup({ manga: bare, statistics: null });
    assert.deepEqual(validateResult('lookup', detail), []);
    assert.equal(detail.seriesType, undefined);
    assert.equal(detail.seriesStatus, 'unknown');
    assert.equal(detail.authors, undefined);
    assert.equal(detail.coverUrl, undefined);
    assert.equal(detail.displayTitle, 'タイトル');
    assert.deepEqual(detail.display, { titles: [{ title: 'タイトル', language: 'ja', kind: 'main' }] }, 'a thin manga\'s display holds its title alone');
});

// ── contract 4.4.0: cancelled, the record, the display part (§2.4.1) ─────────────────────────────────────────

test('seriesStatus: MangaDex\'s cancelled is cancelled (A34), in the contribution, the record and every status mapper', () => {
    const cancelled = manga(7);
    assert.equal(cancelled.attributes.status, 'cancelled');
    assert.equal(mapping.lookup({ manga: cancelled, statistics: null }).seriesStatus, 'cancelled');
    assert.equal(mapping.enrich({ value: cancelled, cached: false, fetchedAt: null }).contribution.seriesStatus, 'cancelled');
    const [candidate] = mapping.search({ query: 'Series 7', rows: [cancelled], cached: false, fetchedAt: null, policy: POLICY, sanitize: FOLD, allHits: false, cap: 25 });
    assert.equal(candidate.detail.seriesStatus, 'cancelled');
});

test('search: each candidate carries the record its row holds, without its identity, and the display part the answer holds (A32)', () => {
    const out = mapping.search({ query: 'Series 3', rows: [manga(3)], cached: true, fetchedAt: '2026-11-20T00:00:00.000Z', policy: POLICY, sanitize: FOLD, allHits: false, cap: 25 });
    assert.deepEqual(validateResult('search', out), []);
    const detail = out[0].detail;
    for (const key of ['pluginEntryId', 'canonicalUrl', 'syncedAt', 'cached', 'fetchedAt', 'sourceLinks']) assert.equal(detail[key], undefined, `${key} is the candidate's`);
    assert.deepEqual([out[0].cached, out[0].fetchedAt], [true, '2026-11-20T00:00:00.000Z']);
    assert.deepEqual(
        { ...detail, display: undefined },
        {
            displayTitle: 'Series 3', altTitles: ['シリーズ 3', 'Shiriizu 3'], authors: [{ name: 'Author 3', type: 'Author' }],
            artists: [{ name: 'Artist 3', type: 'Artist' }], description: 'Series 3, a manga.',
            coverUrl: `https://uploads.mangadex.org/covers/${mangaId(3)}/cover-3.jpg.256.jpg`, seriesStatus: 'completed',
            genres: ['Action'], tags: ['School Life', 'Long Strip'], year: 2003, seriesType: 'Manga', sameAs: [{ pluginName: 'mangaupdates', pluginEntryId: '3' }], display: undefined,
        },
    );
    const cover = `https://uploads.mangadex.org/covers/${mangaId(3)}/cover-3.jpg`;
    assert.deepEqual(detail.display, {
        titles: [
            { title: 'Series 3', language: 'en', kind: 'main' },
            { title: 'シリーズ 3', language: 'ja', kind: 'native' },
            { title: 'Shiriizu 3', language: 'ja-ro', kind: 'romanized' },
        ],
        descriptions: [{ text: 'Series 3, a manga.', language: 'en' }, { text: 'Série 3, um mangá.\n\nSite', language: 'pt-br' }],
        cover: { sizes: [{ url: `${cover}.256.jpg`, width: 256 }, { url: `${cover}.512.jpg`, width: 512 }, { url: cover }] },
        originalLanguage: 'ja',
        contentRating: 'safe',
        dates: { updated: '2026-10-01T00:00:00+00:00' },
        volumes: { final: 7 },
        chapters: { final: 43 },
        tags: [{ name: 'Action', group: 'genre' }, { name: 'School Life', group: 'theme' }, { name: 'Long Strip', group: 'format' }],
        relations: [{ relation: 'sequel', pluginEntryId: mangaId(4), url: `https://mangadex.org/title/${mangaId(4)}` }],
        links: [
            { label: 'AniList', url: 'https://anilist.co/manga/1003' },
            { label: 'MangaUpdates', url: 'https://www.mangaupdates.com/series.html?id=0000003' },
            { label: 'Amazon', url: 'https://www.amazon.co.jp/dp/B3' },
        ],
        translations: [{ language: 'en' }, { language: 'ja' }],
    }, 'no ratings or follows: they need the statistics read (Decision 20); bl, an id MangaDex does not document, has no link');
    assert.equal(detail.display.demographic, undefined, 'a manga with no demographic has none, never null');
    assert.equal(mapping.search({ query: 'Series 4', rows: [manga(4)], cached: false, fetchedAt: null, policy: POLICY, sanitize: FOLD, allHits: false, cap: 25 })[0].detail.display.demographic, 'seinen');
});

test('search: a thin row holds what it holds, nothing empty, no placeholder type or status (A32)', () => {
    const out = mapping.search({ query: 'Thin', rows: [row('thin', 'Thin')], cached: false, fetchedAt: null, policy: POLICY, sanitize: FOLD, allHits: false, cap: 25 });
    assert.deepEqual(validateResult('search', out), []);
    assert.deepEqual(out[0].detail, { displayTitle: 'Thin', display: { titles: [{ title: 'Thin', language: 'en', kind: 'main' }] } });
});

test('search with allHits (A35): every row MangaDex answered, in its order, none filtered out, at most the cap (A36)', () => {
    const rows = [row('poor', 'Something Else Entirely'), row('exact', 'Weak Primary'), row('fuzzy', 'Weak Hero Primary'), ...Array.from({ length: 30 }, (_, i) => row(`r${i}`, `Other ${i}`))];
    const filtered = mapping.search({ query: 'Weak Primary', rows, cached: false, fetchedAt: null, policy: POLICY, sanitize: FOLD, allHits: false, cap: 25 });
    assert.deepEqual(filtered.map((/** @type {any} */ c) => c.pluginEntryId), ['exact'], 'without allHits, the exact match alone, as always');
    const every = mapping.search({ query: 'Weak Primary', rows, cached: false, fetchedAt: null, policy: POLICY, sanitize: FOLD, allHits: true, cap: 25 });
    assert.deepEqual(validateResult('search', every), []);
    assert.equal(every.length, 25);
    assert.deepEqual(every.slice(0, 3).map((/** @type {any} */ c) => [c.pluginEntryId, c.confidence]), [['poor', 0], ['exact', 1], ['fuzzy', 0.67]]);
    assert.ok(every.every((/** @type {any} */ c) => c.detail && c.detail.displayTitle));
});

test('lookup (A33): the record in full with MangaDex\'s statistics — its average out of 10 with the votes, and its follows', () => {
    const detail = mapping.lookup({ manga: manga(3), statistics: { rating: { average: 8.73, bayesian: 8.54, votes: 1200 }, follows: 2297 } });
    assert.deepEqual(validateResult('lookup', detail), []);
    assert.deepEqual(detail.display.ratings, [{ source: 'MangaDex', value: 8.73, scale: 10, votes: 1200 }]);
    assert.deepEqual(detail.display.popularity, { follows: 2297 });
    assert.equal(detail.display.titles[0].kind, 'main');
    const unvoted = mapping.lookup({ manga: manga(3), statistics: { rating: { average: null, bayesian: null, votes: 0 }, follows: 0 } });
    assert.equal(unvoted.display.ratings, undefined, 'no average: no rating, never a 0');
    assert.deepEqual(unvoted.display.popularity, { follows: 0 });
    const failed = mapping.lookup({ manga: manga(3), statistics: null });
    assert.deepEqual([failed.display.ratings, failed.display.popularity, failed.displayTitle], [undefined, undefined, 'Series 3'], 'a failed statistics read leaves the rest');
});

test('plain text: MangaDex\'s Markdown loses its marks, links become their text, line breaks stay', () => {
    assert.equal(mapping._plainText('**Bold** and __strong__\r\n\r\n\r\n# Heading\n---\n[A link](https://x.org) ![img](https://x.org/i.png)'), 'Bold and strong\n\nHeading\n\nA link img');
});

test('getReadingList: MangaDex\'s own status token passes through — on_hold, re_reading included (A6); titles and ratings joined by id', () => {
    const statuses = { [mangaId(1)]: 'on_hold', [mangaId(2)]: 're_reading', [mangaId(3)]: 'plan_to_read' };
    const out = mapping.getReadingList({ statuses, manga: [manga(1), manga(3)], ratings: { [mangaId(3)]: 7 } });
    assert.deepEqual(validateResult('getReadingList', out, { manifest: tracker.manifest }), []);
    assert.deepEqual(out.map((/** @type {any} */ e) => [e.status, e.title, e.rating]), [['on_hold', 'Series 1', null], ['re_reading', null, null], ['plan_to_read', 'Series 3', 7]]);
    assert.deepEqual(Object.keys(out[0]).sort(), ['altTitles', 'canonicalUrl', 'chapter', 'lastUpdated', 'listId', 'pluginEntryId', 'priority', 'rating', 'status', 'title', 'volume']);
    assert.equal(out[0].canonicalUrl, `https://mangadex.org/title/${mangaId(1)}`);
    assert.equal(out[0].chapter, null, 'MangaDex has no series-level chapter progress');
});

test('getReadingList: altTitles from the manga\'s attributes, the primary left out; null where the lookup carries none (A30)', () => {
    const bare = { id: mangaId(4), type: 'manga', attributes: { title: { en: 'Series 4' } } };
    const statuses = { [mangaId(1)]: 'reading', [mangaId(2)]: 'reading', [mangaId(4)]: 'reading', [mangaId(5)]: 'reading' };
    const out = mapping.getReadingList({ statuses, manga: [manga(1), bare, row(mangaId(5), 'Series 5')], ratings: {} });
    assert.deepEqual(validateResult('getReadingList', out, { manifest: tracker.manifest }), []);
    assert.deepEqual(out.map((/** @type {any} */ e) => e.altTitles), [['シリーズ 1', 'Shiriizu 1'], null, null, []]);
    assert.equal(tracker.manifest.pluginContractVersion, '4.14.0', 'validated as a 4.14.0 package: altTitles required (from 4.3.0)');
    const missing = mapping.getReadingList({ statuses: { [mangaId(1)]: 'reading' }, manga: [], ratings: {} }).map((/** @type {any} */ e) => { const { altTitles, ...rest } = e; return rest; });
    assert.ok(validateResult('getReadingList', missing, { manifest: tracker.manifest }).some((p) => /altTitles/.test(p)), 'an entry without altTitles fails validation from 4.3.0');
});

test('every status MangaDex returns is a key of the manifest\'s pull table, and push writes exactly those (F9: on_hold and re_reading, never paused)', () => {
    const { push, pull } = tracker.manifest.syncOptions.statusVocabulary;
    assert.deepEqual(Object.keys(pull).sort(), [...TOKENS].sort());
    assert.deepEqual(Object.values(push).sort(), [...TOKENS].sort());
    for (const [local, token] of Object.entries(push)) assert.equal(pull[/** @type {string} */ (token)], local);
    assert.deepEqual(tracker.manifest.syncOptions.progressAxes.push, [{ axis: 'rating', scale: 'integer' }], 'MangaDex ratings are integers 1–10 (A11)');
});

test('pullProgress: the token and rating; nothing is all-null', () => {
    const out = mapping.pullProgress({ status: 'dropped', rating: 6 }, 'x');
    assert.deepEqual(validateResult('pullProgress', out, { manifest: tracker.manifest }), []);
    assert.deepEqual(out, { pluginEntryId: 'x', status: 'dropped', chapter: null, rating: 6, lastUpdated: null });
    assert.deepEqual(mapping.pullProgress({ status: null, rating: null }, 'x'), { pluginEntryId: 'x', status: null, chapter: null, rating: null, lastUpdated: null });
});

test('pushProgress and subscribe: what landed, in MangaDex\'s terms', () => {
    assert.deepEqual(mapping.pushProgress({ rating: 9 }), { applied: { rating: 9 } });
    assert.deepEqual(mapping.pushProgress({}), { applied: {} });
    assert.deepEqual(mapping.subscribe({ status: 'reading' }), { listId: null, status: 'reading' });
    assert.deepEqual(mapping.subscribe({ status: null }), { listId: null, status: null });
});

test('queryLive: an ok arm with an overview and a link, no link state', () => {
    const out = mapping.queryLive({ manga: manga(1), latest: [] }, mangaId(1));
    assert.deepEqual(validateResult('queryLive', out, { manifest: tracker.manifest }), []);
    assert.equal(out.data.statusLabel, 'ongoing');
    assert.deepEqual(out.data.sections[0].fields.map((/** @type {any} */ f) => f.label), ['Series status', 'Type', 'Year', 'Latest chapter', 'Alt titles']);
    assert.equal(out.data.sections[1].links[0].url, `https://mangadex.org/title/${mangaId(1)}`);
});

test('queryLive: the latest chapter is the highest number the feed answers, never a finished series\' final chapter (A50)', () => {
    const feedRow = (/** @type {string | null} */ chapter, /** @type {string | null} */ externalUrl = null) => ({ id: `c-${chapter}`, attributes: { chapter, externalUrl } });
    const latest = (/** @type {any[]} */ rows) => mapping.queryLive({ manga: manga(3), latest: rows }, mangaId(3)).data.latestChapter;
    assert.equal(manga(3).attributes.lastChapter, '43');
    assert.equal(latest([feedRow('12.5'), feedRow('12'), feedRow(null)]), 12.5);
    assert.equal(latest([feedRow('1202', 'https://example.org/viewer/1')]), 1202, 'listed at MangaDex, hosted elsewhere');
    assert.equal(latest([feedRow('S2'), feedRow('9')]), 9);
    assert.equal(latest([feedRow(null)]), null);
    assert.equal(latest([]), null);
});

test('summarizeEntries: the series\' volatile state per id in the host\'s order; an id the batch lacks is not_found, never a link state', () => {
    const out = mapping.summarizeEntries([manga(1), manga(3)], [mangaId(3), 'gone', mangaId(1)]);
    assert.deepEqual(validateResult('summarizeEntries', out, { inputIds: [mangaId(3), 'gone', mangaId(1)] }), []);
    assert.deepEqual(out[0].summary, { label: 'Completed', status: 'completed', latestChapter: null, lastUpdated: '2026-10-01T00:00:00+00:00' }, 'the final chapter is not the latest released (A50)');
    assert.deepEqual(out[2].summary, { label: 'Ongoing', status: 'ongoing', latestChapter: null, lastUpdated: '2026-10-01T00:00:00+00:00' });
    assert.equal(out[1].success, false);
    assert.equal(out[1].error.code, 'not_found');
});

test('chapter labels: volume, chapter and title are each optional; no chapter number is a oneshot', () => {
    assert.equal(mapping._chapterLabel({ volume: '2', chapter: '10.5', title: ' Extra ' }), 'Vol. 2 Ch. 10.5 - Extra');
    assert.equal(mapping._chapterLabel({ volume: null, chapter: '3', title: null }), 'Ch. 3');
    assert.equal(mapping._chapterLabel({ volume: null, chapter: null, title: 'The One' }), 'Oneshot - The One');
});

test('listChapters: external chapters left out, ordering the feed\'s, the languages the manga lists; none without the manga', () => {
    const out = mapping.listChapters({ rows: chapters(1), language: 'en', manga: manga(1) });
    assert.deepEqual(validateResult('listChapters', out), []);
    assert.deepEqual(out.chapters.map((/** @type {any} */ c) => [c.ordering, c.language]), [[0, 'en'], [1, 'en'], [2, 'ja']]);
    assert.deepEqual(out.availableLanguages, ['en', 'ja']);
    assert.deepEqual(mapping.listChapters({ rows: [], language: 'en', manga: null }), { chapters: [], availableLanguages: [] });
});

test('searchCovers: every cover by volume (none last), keyed mangaId/fileName with its full and 256px URLs; limit honoured', () => {
    const covers = [
        { attributes: { fileName: 'b.jpg', volume: '10' } },
        { attributes: { fileName: 'x.jpg', volume: null } },
        { attributes: { fileName: 'a.jpg', volume: '2', width: 800, height: 1200 } },
        { attributes: { fileName: '', volume: '1' } },
    ];
    const out = mapping.searchCovers({ mangaId: 'm', covers });
    assert.deepEqual(validateResult('searchCovers', out), []);
    assert.deepEqual(out.map((/** @type {any} */ c) => c.coverId), ['m/a.jpg', 'm/b.jpg', 'm/x.jpg']);
    assert.deepEqual(out[0], { coverId: 'm/a.jpg', imageUrl: 'https://uploads.mangadex.org/covers/m/a.jpg', thumbnailUrl: 'https://uploads.mangadex.org/covers/m/a.jpg.256.jpg', width: 800, height: 1200, volumeNumber: 2 });
    assert.equal(mapping.searchCovers({ mangaId: 'm', covers }, {}, { limit: 1 }).length, 1);
    assert.deepEqual(mapping.searchCovers({ mangaId: null, covers: [] }), []);
});

test('listPages: data[] in reading order, numbered from 0', () => {
    assert.deepEqual(mapping.listPages({ chapter: { data: ['p1.png', 'p2.png'] } }), [{ pageKey: 'p1.png', pageNumber: 0 }, { pageKey: 'p2.png', pageNumber: 1 }]);
});

test('pickMatch: an exact match beats a fuzzy one and stops the search under "first", not under "highestScore"', () => {
    const fuzzy = mapping.pickMatch(null, [row('f', 'Weak Hero Primary')], ['Weak Primary'], POLICY, FOLD);
    assert.equal(fuzzy.best.row.id, 'f');
    assert.equal(fuzzy.done, false);
    const exact = mapping.pickMatch(fuzzy.best, [row('e', 'Weak Primary')], ['Weak Primary'], POLICY, FOLD);
    assert.deepEqual([exact.best.row.id, exact.done], ['e', true]);
    assert.equal(mapping.pickMatch(fuzzy.best, [row('e', 'Weak Primary')], ['Weak Primary'], { ...POLICY, exactMatchPolicy: 'highestScore' }, FOLD).done, false);
    assert.equal(mapping.pickMatch(exact.best, [row('g', 'Weak Primary Hero')], ['Weak Primary'], POLICY, FOLD).best.row.id, 'e', 'a fuzzy row never displaces an exact one');
    assert.deepEqual(mapping.pickMatch(null, [], ['x'], POLICY, FOLD), { best: null, done: false });
});

test('listChapters: each chapter\'s number and pages where MangaDex states them, else neither (A39, 4.5.0)', () => {
    const row = (/** @type {Record<string, unknown>} */ a) => ({ id: 'c', type: 'chapter', attributes: { volume: null, title: null, translatedLanguage: 'en', externalUrl: null, ...a } });
    const out = mapping.listChapters({ rows: [row({ chapter: '10.5', pages: 20 }), row({ chapter: null, title: 'The One' }), row({ chapter: '10a', pages: 0 })], language: 'en', manga: null });
    assert.deepEqual(validateResult('listChapters', out), []);
    assert.deepEqual([out.chapters[0].chapterNumber, out.chapters[0].pageCount], [10.5, 20]);
    assert.ok(!('chapterNumber' in out.chapters[1]) && !('pageCount' in out.chapters[1]), 'a oneshot: neither, never 0 or null');
    assert.deepEqual([('chapterNumber' in out.chapters[2]), out.chapters[2].pageCount], [false, 0], 'a number that does not read as one is left out; a stated 0 is kept');
});

/** A search row with the fields 4.14.0 reads. @param {string} id @param {string} title @param {{ language?: string, mu?: string }} has */
const typedRow = (id, title, { language, mu }) => ({ id, type: 'manga', attributes: { title: { en: title }, altTitles: [], originalLanguage: language, links: mu ? { mu } : null } });
/** @param {any[]} rows @param {any} [options] @param {string} [query] */
const searched = (rows, options, query = 'Same Title') => mapping.search({ query, rows, cached: false, fetchedAt: null, policy: POLICY, sanitize: FOLD }, query, options)
    .map((/** @type {any} */ c) => c.pluginEntryId);

test("the series' type is from its original language, never a format tag, and never Manga for want of one", () => {
    for (const [language, type] of [['ja', 'Manga'], ['ko', 'Manhwa'], ['zh', 'Manhua'], ['zh-hk', 'Manhua'], ['en', 'OEL'], ['fr', undefined], [undefined, undefined]]) {
        const raw = { ...manga(1), attributes: { ...manga(1).attributes, originalLanguage: language } };
        assert.equal(mapping.lookup({ manga: raw, statistics: null }).seriesType, type, String(language));
        assert.equal(mapping.search({ query: 'Series 1', rows: [raw], cached: false, fetchedAt: null, policy: POLICY, sanitize: FOLD })[0].detail.seriesType, type, String(language));
    }
});

test("A56: the record's MangaUpdates entry is given as MangaUpdates' plugin writes it; an older form names none", () => {
    const of = (/** @type {unknown} */ links) => mapping.lookup({ manga: { ...manga(1), attributes: { ...manga(1).attributes, links } }, statistics: null });
    assert.deepEqual(of({ mu: '7z3yqqk' }).sameAs, [{ pluginName: 'mangaupdates', pluginEntryId: String(parseInt('7z3yqqk', 36)) }]);
    assert.deepEqual(mapping.enrich({ value: manga(2), cached: false, fetchedAt: null }).contribution.sameAs, [{ pluginName: 'mangaupdates', pluginEntryId: '2' }]);
    for (const none of [null, {}, { mu: '' }, { mu: '12345' }, { mu: '0000000' }, { mu: 'https://x' }]) assert.equal('sameAs' in of(none), false, JSON.stringify(none));
});

test("search (A57): a row that names the title's linked entry is kept, past the exact matches and the limit", () => {
    const rows = [...Array.from({ length: 6 }, (_, i) => typedRow(`exact${i}`, 'Same Title', { language: 'ja' })), typedRow('linked', 'Another Name', { language: 'ko', mu: '00000zz' })];
    const sameAs = [{ pluginName: 'mangaupdates', pluginEntryId: '1295' }];
    assert.deepEqual(searched(rows), ['exact0', 'exact1', 'exact2', 'exact3', 'exact4'], 'left out of a search handed nothing');
    assert.deepEqual(searched(rows, { sameAs }), ['linked', 'exact0', 'exact1', 'exact2', 'exact3', 'exact4']);
    assert.deepEqual(searched(rows, { sameAs, types: ['Manga'] })[0], 'linked', 'whatever its type');
    const edition = { ...rows[6], id: 'edition' };
    const series = { ...typedRow('series', 'Same Title', { language: 'ja' }), attributes: { ...typedRow('series', 'Same Title', { language: 'ja' }).attributes, links: rows[6].attributes.links } };
    assert.deepEqual(searched([edition, series], { sameAs }), ['series', 'edition'], 'of several that name it, the best name first');
    assert.equal(searched(rows, { sameAs: [{ pluginName: 'mangabaka', pluginEntryId: '1295' }] }).includes('linked'), false, "another source's entry says nothing here");
});

test('search (A58): a type not wanted comes after, and its exact name hides nothing', () => {
    const rows = [typedRow('oel', 'Same Title', { language: 'en' }), typedRow('close', 'Same Title Again', { language: 'ja' }), typedRow('untyped', 'The Same Title', { language: 'fr' })];
    assert.deepEqual(searched(rows), ['oel'], 'an exact match alone, as always');
    assert.deepEqual(searched(rows, { types: ['manga'] }), ['close', 'untyped', 'oel']);
});
