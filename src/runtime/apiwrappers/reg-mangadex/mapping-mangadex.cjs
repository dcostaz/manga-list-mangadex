'use strict';

/**
 * L3b — MangaDex's mapping: MAP (Plan-2026Q4-tracker-plugin-standardization §1.2). Pure functions: MangaDex's
 * shapes in, the contract's DTOs out (host-capability-contract.md §2, §2.6). One function per contract method,
 * named after it. Reading-status tokens pass through as MangaDex's own (`reading`, `on_hold`, `re_reading`, …): the
 * host resolves them through the manifest's statusVocabulary (§2.2), never the plugin.
 *
 * MangaDex shapes this file reads (api.mangadex.org, JSON:API style):
 *  - a Manga resource `{ id, type: 'manga', attributes: { title: { <lang>: string }, altTitles: [{ <lang>: string }],
 *    description: { <lang>: string }, status, year, lastChapter, updatedAt, tags: [{ attributes: { group, name: { en } } }],
 *    availableTranslatedLanguages }, relationships: [{ id, type, attributes? }] }` — `author`, `artist` and
 *    `cover_art` relationships carry their attributes when the request asked `includes[]` for them;
 *  - a Cover resource `{ id, attributes: { fileName, volume, width?, height? } }`;
 *  - a Chapter resource `{ id, attributes: { volume, chapter, title, translatedLanguage, externalUrl } }`;
 *  - ratings `{ <mangaId>: number }` (integers 1–10, only for rated manga), the reading-status map
 *    `{ <mangaId>: token }`.
 *  - From contract 4.4.0 (§2.4.1) the record a search candidate carries (A32) and lookup's display part (A33) also read
 *    the Manga's `originalLanguage`, `publicationDemographic`, `contentRating`, `lastVolume`, `links`
 *    (`{ <key>: id | slug | full URL }`), its `manga` relationships' `related`, and the statistics the client reads
 *    for lookup (MangaDexStatistics in client-mangadex.cjs).
 */

const { markCached, notFoundEntry, linkedEntryIds, isTypeWanted, CONTENT_RATINGS } = require('@manga-list/plugin-sdk');

/** @typedef {import('@manga-list/plugin-sdk').PluginMatchCandidate} PluginMatchCandidate */
/** @typedef {import('@manga-list/plugin-sdk').PluginEntryRecord} PluginEntryRecord */
/** @typedef {import('@manga-list/plugin-sdk').PluginEntryDetail} PluginEntryDetail */
/** @typedef {import('@manga-list/plugin-sdk').PluginEntryIdentity} PluginEntryIdentity */
/** @typedef {import('@manga-list/plugin-sdk').PluginSearchOptions} PluginSearchOptions */
/** @typedef {import('@manga-list/plugin-sdk').PluginEntryDisplay} PluginEntryDisplay */
/** @typedef {import('@manga-list/plugin-sdk').PluginDisplayTitle} PluginDisplayTitle */
/** @typedef {import('@manga-list/plugin-sdk').PluginDisplayTag} PluginDisplayTag */
/** @typedef {import('@manga-list/plugin-sdk').PluginDisplayLink} PluginDisplayLink */
/** @typedef {import('@manga-list/plugin-sdk').PluginDisplayRelation} PluginDisplayRelation */
/** @typedef {import('@manga-list/plugin-sdk').PluginDisplayRating} PluginDisplayRating */
/** @typedef {import('@manga-list/plugin-sdk').PluginSeriesStatus} PluginSeriesStatus */
/** @typedef {import('@manga-list/plugin-sdk').PluginContentRating} PluginContentRating */
/** @typedef {import('./client-mangadex.cjs').MangaDexManga} MangaDexManga */
/** @typedef {import('./client-mangadex.cjs').MangaDexStatistics} MangaDexStatistics */
/** @typedef {import('./client-mangadex.cjs').MangaDexSearchAnswer} MangaDexSearchAnswer */
/** @typedef {import('./client-mangadex.cjs').MangaDexLookupRead} MangaDexLookupRead */
/**
 * A candidate as MangaDex answers it: the contract's, and the 256px cover thumbnail the host's card reads (kept
 * from before 4.4.0, outside the typedef).
 * @typedef {PluginMatchCandidate & { coverUrl?: string }} MangaDexCandidate
 */

const SITE = 'https://mangadex.org';
const UPLOADS = 'https://uploads.mangadex.org';

/** @param {unknown} value @returns {string} */
const text = (value) => (typeof value === 'string' ? value.trim() : '');

/** @param {string | number} id @returns {string} */
const canonicalUrl = (id) => `${SITE}/title/${id}`;

/** @param {any} manga @returns {Record<string, any>} */
const attrs = (manga) => (manga && manga.attributes && typeof manga.attributes === 'object' ? manga.attributes : {});

/** Every non-empty value of a `{ <lang>: string }` map, in order. @param {unknown} map @returns {string[]} */
function localized(map) {
    if (!map || typeof map !== 'object') return [];
    return Object.values(/** @type {Record<string, unknown>} */ (map)).map(text).filter(Boolean);
}

/** The display title: the first value of `attributes.title`. @param {any} manga @returns {string} */
function primaryTitle(manga) {
    return localized(attrs(manga).title)[0] || '';
}

/** Every other title the manga carries, the primary left out, no duplicates. @param {any} manga @returns {string[]} */
function altTitles(manga) {
    const primary = primaryTitle(manga);
    const list = Array.isArray(attrs(manga).altTitles) ? attrs(manga).altTitles : [];
    const all = list.flatMap((/** @type {unknown} */ entry) => localized(entry));
    return [...new Set(all)].filter((title) => title !== primary);
}

/** Every title of a search row, primary first, case-insensitively unique. @param {any} manga @returns {string[]} */
function candidateTitles(manga) {
    const list = Array.isArray(attrs(manga).altTitles) ? attrs(manga).altTitles : [];
    const all = [...localized(attrs(manga).title), ...list.flatMap((/** @type {unknown} */ entry) => localized(entry))];
    /** @type {string[]} */
    const out = [];
    const seen = new Set();
    for (const title of all) {
        const key = title.toLowerCase();
        if (!seen.has(key)) {
            seen.add(key);
            out.push(title);
        }
    }
    return out;
}

/** The host's `sanitizeForSearch`: the one fold titles are compared by. @typedef {(text: string) => string} Fold */

/**
 * A title's words, each folded by the host's fold; a word the fold empties is dropped.
 * @param {unknown} value @param {Fold} sanitize @returns {string[]}
 */
function foldedWords(value, sanitize) {
    return typeof value === 'string' ? value.split(/\s+/).map((word) => sanitize(word)).filter(Boolean) : [];
}

/**
 * How well a row's titles match the wanted titles, every title folded by the host's `sanitizeForSearch` and by nothing
 * else, so case, spacing and punctuation never tell two titles apart: equal is 1; one containing the other is the
 * containment score; else the overlap of their folded words (Jaccard).
 * @param {string[]} wanted @param {string[]} titles @param {number} containmentScore @param {Fold} sanitize
 * @returns {{ exact: boolean, similarity: number }}
 */
function similarity(wanted, titles, containmentScore, sanitize) {
    let exact = false;
    let best = 0;
    for (const want of wanted) {
        const a = typeof want === 'string' ? sanitize(want) : '';
        if (!a) continue;
        for (const title of titles) {
            const b = typeof title === 'string' ? sanitize(title) : '';
            if (!b) continue;
            if (a === b) {
                exact = true;
                best = 1;
                continue;
            }
            let s = 0;
            if (a.includes(b) || b.includes(a)) {
                s = containmentScore;
            } else {
                const setA = new Set(foldedWords(want, sanitize));
                const setB = new Set(foldedWords(title, sanitize));
                const shared = [...setA].filter((w) => setB.has(w)).length;
                const union = new Set([...setA, ...setB]).size;
                s = union ? shared / union : 0;
            }
            if (s > best) best = s;
        }
    }
    return { exact, similarity: best };
}

/**
 * @typedef {import('./client-mangadex.cjs').SearchPolicy} SearchPolicy
 * @typedef {{ row: any, matchType: 'exact' | 'fuzzy', similarity: number, index: number }} RankedRow
 */

/**
 * Rank MangaDex search rows against the wanted titles: exact matches only when there is one, else the rows at or
 * above the fuzzy threshold; best first, MangaDex's own order breaking ties; at most `candidateLimit`.
 * @param {any[]} rows @param {string[]} wanted @param {SearchPolicy} policy @param {Fold} sanitize @returns {RankedRow[]}
 */
function rankRows(rows, wanted, policy, sanitize) {
    /** @type {RankedRow[]} */
    const exact = [];
    /** @type {RankedRow[]} */
    const fuzzy = [];
    (Array.isArray(rows) ? rows : []).forEach((row, index) => {
        if (!row || typeof row.id !== 'string') return;
        const match = similarity(wanted, candidateTitles(row), policy.containmentScore, sanitize);
        if (match.exact) exact.push({ row, matchType: 'exact', similarity: 1, index });
        else if (match.similarity >= policy.fuzzyThreshold) fuzzy.push({ row, matchType: 'fuzzy', similarity: match.similarity, index });
    });
    const chosen = exact.length ? exact : fuzzy;
    chosen.sort((a, b) => (b.similarity - a.similarity) || (a.index - b.index));
    return chosen.slice(0, Math.max(1, policy.candidateLimit));
}

/**
 * searchCovers' title mode, one searched title at a time: the best-ranked row of this title's rows against the best so
 * far — an exact match beats a fuzzy one, a higher similarity beats a lower one of the same kind. `done` says to stop
 * searching: an exact match under the `first` policy.
 * @param {RankedRow | null} best @param {any[]} rows @param {string[]} wanted @param {SearchPolicy} policy
 * @param {Fold} sanitize
 * @returns {{ best: RankedRow | null, done: boolean }}
 */
function pickMatch(best, rows, wanted, policy, sanitize) {
    const top = rankRows(rows, wanted, policy, sanitize)[0];
    if (!top) return { best, done: false };
    const better = !best || (top.matchType === 'exact' && best.matchType !== 'exact')
        || (top.matchType === best.matchType && top.similarity > best.similarity);
    return { best: better ? top : best, done: policy.exactMatchPolicy !== 'highestScore' && top.matchType === 'exact' };
}

/** @param {any} manga @param {string} type @returns {any[]} */
const related = (manga, type) => (manga && Array.isArray(manga.relationships)
    ? manga.relationships.filter((/** @type {any} */ r) => r && r.type === type)
    : []);

/** The main cover's file name, from the `cover_art` relationship's attributes. @param {any} manga @returns {string} */
const coverFileName = (manga) => {
    const art = related(manga, 'cover_art').find((r) => r.attributes && text(r.attributes.fileName));
    return art ? text(art.attributes.fileName) : '';
};

/** @param {any} manga @returns {string | null} the 256px thumbnail of the main cover */
function coverUrl(manga) {
    const fileName = coverFileName(manga);
    return fileName && manga && typeof manga.id === 'string' ? `${UPLOADS}/covers/${manga.id}/${fileName}.256.jpg` : null;
}

/**
 * MangaDex's publication status → the contribution's closed set (A34: `cancelled` is its own from 4.4.0).
 * @param {unknown} status @returns {PluginSeriesStatus}
 */
function seriesStatus(status) {
    const s = typeof status === 'string' ? status.toLowerCase() : '';
    if (s === 'completed' || s === 'hiatus' || s === 'ongoing' || s === 'cancelled') return s;
    return 'unknown';
}

/** @param {any} tag @returns {string} */
const tagName = (tag) => (tag && tag.attributes && tag.attributes.name ? text(tag.attributes.name.en) : '');

/**
 * Authors and artists are both `author` resources at MangaDex; the role exists only on the manga's relationship
 * (`author` | `artist`), and the name only when the request asked `includes[]` for them.
 * @param {any} manga @param {'author' | 'artist'} type @returns {Array<{ name: string, type: string }>}
 */
function contributors(manga, type) {
    const role = type === 'artist' ? 'Artist' : 'Author';
    return related(manga, type)
        .map((r) => (r.attributes ? text(r.attributes.name) : ''))
        .filter(Boolean)
        .map((name) => ({ name, type: role }));
}

/**
 * The series' type, from the language it was first written in, the one thing MangaDex holds that says it (its format
 * tags, *Long Strip* or *Oneshot*, are how it is drawn or published). Undefined for a language with no name for its
 * comics here, never *Manga* for want of one.
 * @param {any} manga @returns {string | undefined}
 */
function seriesType(manga) {
    const language = text(attrs(manga).originalLanguage).toLowerCase();
    if (language === 'zh' || language.startsWith('zh-')) return 'Manhua';
    return Object.prototype.hasOwnProperty.call(TYPE_OF_LANGUAGE, language) ? TYPE_OF_LANGUAGE[language] : undefined;
}

/** @type {Readonly<Record<string, string>>} */
const TYPE_OF_LANGUAGE = Object.freeze({ ja: 'Manga', ko: 'Manhwa', en: 'OEL' });

/**
 * A56: what the record says the series is at MangaUpdates (`links.mu`), as MangaUpdates' plugin writes it: the site's
 * own number, which MangaDex holds in base 36 at seven characters. Undefined where the record names none; an older,
 * shorter identifier is of a form MangaUpdates no longer uses, and names none either.
 * @param {any} manga @returns {PluginEntryIdentity[] | undefined}
 */
function sameAs(manga) {
    const links = attrs(manga).links;
    const held = links && typeof links === 'object' ? text(links.mu) : '';
    const id = /^[0-9a-z]{7}$/i.test(held) ? parseInt(held, 36) : 0;
    return id > 0 ? [{ pluginName: 'mangaupdates', pluginEntryId: String(id) }] : undefined;
}

/** @param {any} manga @returns {import('@manga-list/plugin-sdk').PluginLinkContribution} */
function contribution(manga) {
    const a = attrs(manga);
    const id = String(manga.id);
    const tags = Array.isArray(a.tags) ? a.tags : [];
    const genres = tags.filter((/** @type {any} */ t) => t && t.attributes && t.attributes.group === 'genre').map(tagName).filter(Boolean);
    const others = tags.filter((/** @type {any} */ t) => t && t.attributes && t.attributes.group !== 'genre').map(tagName).filter(Boolean);
    /** @type {import('@manga-list/plugin-sdk').PluginLinkContribution} */
    const out = { pluginEntryId: id, syncedAt: new Date().toISOString(), seriesStatus: seriesStatus(a.status) };
    const title = primaryTitle(manga);
    if (title) out.displayTitle = title;
    const alts = altTitles(manga);
    if (alts.length) out.altTitles = alts;
    const authors = contributors(manga, 'author');
    if (authors.length) out.authors = authors;
    const artists = contributors(manga, 'artist');
    if (artists.length) out.artists = artists;
    if (genres.length) out.genres = genres;
    if (others.length) out.tags = others;
    const description = a.description && typeof a.description === 'object' ? text(a.description.en) : '';
    if (description) out.description = description;
    const cover = coverUrl(manga);
    if (cover) out.coverUrl = cover;
    if (typeof a.year === 'number' && Number.isFinite(a.year)) out.year = a.year;
    const type = seriesType(manga);
    if (type) out.seriesType = type;
    out.sourceLinks = [{ siteId: 'mangadex', siteLabel: 'MangaDex', seriesUrl: canonicalUrl(id), isPrimary: true }];
    const elsewhere = sameAs(manga);
    if (elsewhere) out.sameAs = elsewhere;
    return out;
}

// ── the record and its display part (contract 4.4.0, §2.4.1: A32, A33) ───────────────────────────────────────

/**
 * Drop what MangaDex does not hold: a field is absent, never null, '', [] or {} (A32).
 * @template {object} T
 * @param {T} obj
 * @returns {T}
 */
function held(obj) {
    /** @type {Record<string, unknown>} */
    const out = {};
    for (const [key, value] of Object.entries(obj)) {
        if (value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0)) continue;
        if (typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 0) continue;
        out[key] = value;
    }
    // Only keys of obj were copied, each with its own value: out is obj less the fields it does not hold.
    return /** @type {T} */ (out);
}

/** @param {unknown} value @returns {value is Record<string, unknown>} */
const isRecord = (value) => !!value && typeof value === 'object' && !Array.isArray(value);

/** A Manga's attributes, or none. @param {MangaDexManga} manga @returns {Record<string, unknown>} */
const attributesOf = (manga) => (isRecord(manga.attributes) ? manga.attributes : {});

/** Each `[language, text]` of a `{ <lang>: string }` map with a value, in MangaDex's order. @param {unknown} map @returns {Array<[string, string]>} */
function languageEntries(map) {
    if (!isRecord(map)) return [];
    /** @type {Array<[string, string]>} */
    const out = [];
    for (const [language, value] of Object.entries(map)) {
        const t = text(value);
        if (t) out.push([language, t]);
    }
    return out;
}

/** @param {unknown} value @returns {number | undefined} a number MangaDex wrote as a string (lastChapter, lastVolume) */
function numeric(value) {
    const t = text(value);
    const n = t ? Number(t) : NaN;
    return Number.isFinite(n) ? n : undefined;
}

/** The language part of a code (`zh-hk` → `zh`). @param {string} code */
const baseLanguage = (code) => code.toLowerCase().split('-')[0];

/**
 * A title's kind: MangaDex marks a romanization with `-ro` (`ja-ro`, `ko-ro`, `zh-ro`); a title in the work's original
 * language is its native title; any other is an alternate.
 * @param {string} language @param {string} original @returns {PluginDisplayTitle['kind']}
 */
function titleKind(language, original) {
    if (/-ro$/i.test(language)) return 'romanized';
    if (original && baseLanguage(language) === baseLanguage(original)) return 'native';
    return 'alternate';
}

/**
 * Every title with its language: the main title (`attributes.title`) first, then `altTitles` in MangaDex's order,
 * a title repeated left out.
 * @param {MangaDexManga} manga @returns {PluginDisplayTitle[]}
 */
function displayTitles(manga) {
    const a = attributesOf(manga);
    const original = text(a.originalLanguage);
    /** @type {PluginDisplayTitle[]} */
    const out = [];
    const seen = new Set();
    /** @param {string} title @param {string} language @param {PluginDisplayTitle['kind']} kind */
    const add = (title, language, kind) => {
        if (seen.has(title)) return;
        seen.add(title);
        out.push(language ? { title, language, kind } : { title, kind });
    };
    languageEntries(a.title).forEach(([language, title], index) => add(title, language, index === 0 ? 'main' : titleKind(language, original)));
    for (const entry of Array.isArray(a.altTitles) ? a.altTitles : []) {
        for (const [language, title] of languageEntries(entry)) add(title, language, titleKind(language, original));
    }
    return out;
}

/**
 * MangaDex writes descriptions in Markdown; the contract's text is plain, its line breaks kept (§2.6): a link
 * becomes its text, emphasis and heading marks and rule lines go.
 * @param {string} markdown @returns {string}
 */
function plainText(markdown) {
    return markdown
        .replace(/\r\n?/g, '\n')
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/(\*\*|__)(.+?)\1/g, '$2')
        .replace(/^#{1,6}\s+/gm, '')
        .replace(/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/gm, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

/** The tags with their group (genre, theme, format, content). @param {MangaDexManga} manga @returns {PluginDisplayTag[]} */
function displayTags(manga) {
    const list = attributesOf(manga).tags;
    /** @type {PluginDisplayTag[]} */
    const out = [];
    for (const tag of Array.isArray(list) ? list : []) {
        const name = tagName(tag);
        if (!name) continue;
        const group = isRecord(tag) && isRecord(tag.attributes) ? text(tag.attributes.group) : '';
        out.push(group ? { name, group } : { name });
    }
    return out;
}

/**
 * MangaDex's external link keys (its API documentation, "Manga links data"): a label, and how a stored id or slug
 * becomes a link; a key stored as a full URL needs none. `kt`: the documentation names Kitsu's API addresses; the
 * site's own page (`kitsu.io/manga/<id or slug>`) is used instead, UNVERIFIED. A key the documentation does not
 * name (`bl`, seen live) is shown only when its value is a full URL.
 * @type {Record<string, { label: string, url?: (value: string) => string }>}
 */
const LINK_KEYS = {
    al: { label: 'AniList', url: (v) => `https://anilist.co/manga/${v}` },
    ap: { label: 'Anime-Planet', url: (v) => `https://www.anime-planet.com/manga/${v}` },
    bw: { label: 'BookWalker', url: (v) => `https://bookwalker.jp/${v}` },
    mu: { label: 'MangaUpdates', url: (v) => `https://www.mangaupdates.com/series.html?id=${v}` },
    nu: { label: 'NovelUpdates', url: (v) => `https://www.novelupdates.com/series/${v}` },
    kt: { label: 'Kitsu', url: (v) => `https://kitsu.io/manga/${v}` },
    mal: { label: 'MyAnimeList', url: (v) => `https://myanimelist.net/manga/${v}` },
    amz: { label: 'Amazon' },
    ebj: { label: 'eBookJapan' },
    cdj: { label: 'CDJapan' },
    raw: { label: 'Official raw' },
    engtl: { label: 'Official English' },
};

/** @param {string} value */
const isUrl = (value) => /^https?:\/\//i.test(value);

/** MangaDex's external links, each a label and a link. @param {MangaDexManga} manga @returns {PluginDisplayLink[]} */
function displayLinks(manga) {
    const links = attributesOf(manga).links;
    /** @type {PluginDisplayLink[]} */
    const out = [];
    if (!isRecord(links)) return out;
    for (const [key, raw] of Object.entries(links)) {
        const value = text(raw);
        if (!value) continue;
        const known = Object.prototype.hasOwnProperty.call(LINK_KEYS, key) ? LINK_KEYS[key] : null;
        if (isUrl(value)) out.push({ label: known ? known.label : key, url: value });
        else if (known && known.url) out.push({ label: known.label, url: known.url(encodeURI(value)) });
    }
    return out;
}

/** The related works: the relation and the id (their titles need a read of each). @param {MangaDexManga} manga @returns {PluginDisplayRelation[]} */
function displayRelations(manga) {
    /** @type {PluginDisplayRelation[]} */
    const out = [];
    for (const r of Array.isArray(manga.relationships) ? manga.relationships : []) {
        const relation = text(r.related);
        if (r.type === 'manga' && relation && typeof r.id === 'string' && r.id) out.push({ relation, pluginEntryId: r.id, url: canonicalUrl(r.id) });
    }
    return out;
}

/**
 * The main cover's sizes: MangaDex's 256px and 512px thumbnails and the original (the thumbnails' widths are their
 * file names'; the original's is not in the answer).
 * @param {MangaDexManga} manga @returns {PluginEntryDisplay['cover']}
 */
function displayCover(manga) {
    const fileName = coverFileName(manga);
    if (!fileName) return undefined;
    const original = `${UPLOADS}/covers/${manga.id}/${fileName}`;
    return { sizes: [{ url: `${original}.256.jpg`, width: 256 }, { url: `${original}.512.jpg`, width: 512 }, { url: original }] };
}

/** @param {unknown} value @returns {PluginContentRating | undefined} */
function contentRating(value) {
    return CONTENT_RATINGS.find((rating) => rating === value);
}

/**
 * The display part (A33): what the Manga resource holds beyond the contribution, as MangaDex holds it; with the
 * statistics (a lookup's second read), MangaDex's rating out of 10 and its follows. The rating is the average of the
 * users' votes, the figure the card brief's samples give (§4.1, §9: 8.73 average beside an 8.54 Bayesian).
 * @param {MangaDexManga} manga @param {MangaDexStatistics | null} [statistics] @returns {PluginEntryDisplay}
 */
function display(manga, statistics = null) {
    const a = attributesOf(manga);
    const rating = statistics && statistics.rating;
    /** @type {PluginDisplayRating[]} */
    const ratings = rating && rating.average !== null && rating.average >= 0 && rating.average <= 10
        ? [rating.votes !== null ? { source: 'MangaDex', value: rating.average, scale: 10, votes: rating.votes } : { source: 'MangaDex', value: rating.average, scale: 10 }]
        : [];
    const languages = Array.isArray(a.availableTranslatedLanguages) ? a.availableTranslatedLanguages.map(text).filter(Boolean) : [];
    /** @type {PluginEntryDisplay} */
    const out = {
        titles: displayTitles(manga),
        descriptions: languageEntries(a.description).map(([language, t]) => ({ text: plainText(t), language })).filter((d) => d.text),
        cover: displayCover(manga),
        originalLanguage: text(a.originalLanguage),
        demographic: text(a.publicationDemographic),
        contentRating: contentRating(a.contentRating),
        dates: held({ updated: text(a.updatedAt) }),
        volumes: held({ final: numeric(a.lastVolume) }),
        chapters: held({ final: numeric(a.lastChapter) }),
        tags: displayTags(manga),
        ratings,
        popularity: statistics && statistics.follows !== null ? { follows: statistics.follows } : undefined,
        relations: displayRelations(manga),
        links: displayLinks(manga),
        translations: [...new Set(languages)].map((language) => ({ language })),
    };
    return held(out);
}

/**
 * A32: the record a search candidate carries, from the search answer's row alone, without its identity (the
 * candidate holds pluginEntryId, canonicalUrl, cached, fetchedAt) and without placeholders: no `seriesType` where
 * the original language says none, no `seriesStatus` where it has no status.
 * @param {MangaDexManga} manga @returns {PluginEntryRecord}
 */
function record(manga) {
    const a = attributesOf(manga);
    const tags = displayTags(manga);
    const status = text(a.status);
    /** @type {PluginEntryRecord} */
    const out = {
        displayTitle: primaryTitle(manga),
        altTitles: altTitles(manga),
        authors: contributors(manga, 'author'),
        artists: contributors(manga, 'artist'),
        description: isRecord(a.description) ? text(a.description.en) : undefined,
        coverUrl: coverUrl(manga) || undefined,
        seriesStatus: status ? seriesStatus(status) : undefined,
        genres: tags.filter((t) => t.group === 'genre').map((t) => t.name),
        tags: tags.filter((t) => t.group !== 'genre').map((t) => t.name),
        year: typeof a.year === 'number' && Number.isFinite(a.year) ? a.year : undefined,
        seriesType: seriesType(manga),
        sameAs: sameAs(manga),
        display: display(manga),
    };
    return held(out);
}

/**
 * One candidate: the contract's fields, the cover thumbnail, and the record (A32); a cached answer says so.
 * @param {MangaDexManga} row @param {number} score @param {MangaDexSearchAnswer} found @returns {MangaDexCandidate}
 */
function candidate(row, score, found) {
    const cover = coverUrl(row);
    /** @type {MangaDexCandidate} */
    const out = {
        pluginEntryId: String(row.id),
        title: primaryTitle(row),
        altTitles: altTitles(row),
        confidence: Math.round(score * 100) / 100,
        canonicalUrl: canonicalUrl(row.id),
        ...(cover ? { coverUrl: cover } : {}),
        detail: record(row),
    };
    return found.cached ? markCached(out, found.fetchedAt) : out;
}

/**
 * A35: every row MangaDex answered for the query, in its order, at most the cap (A36); none filtered out. Each
 * row's confidence is still its similarity to the query.
 * @param {MangaDexSearchAnswer} found @returns {Array<{ row: MangaDexManga, score: number }>}
 */
function everyRow(found) {
    return found.rows.slice(0, found.cap).map((row) => {
        const match = similarity([found.query], candidateTitles(row), found.policy.containmentScore, found.sanitize);
        return { row, score: match.exact ? 1 : match.similarity };
    });
}

/**
 * The rows of a search without `allHits`, ranked and filtered by the search.* settings, as always. Two things are kept
 * from that filter: a row that names one of the title's linked MangaUpdates entries (A57) comes first, whatever its
 * name; and a row of a type not wanted (A58) is ranked apart, after the others, so it takes no place of theirs and its
 * exact name doesn't shut them out.
 * @param {MangaDexSearchAnswer} found @param {PluginSearchOptions | undefined} options
 * @returns {Array<{ row: MangaDexManga, score: number }>}
 */
function filteredRows(found, options) {
    const linked = new Set(linkedEntryIds(options, 'mangaupdates'));
    const named = (/** @type {MangaDexManga} */ row) => (sameAs(row) || []).some((entry) => linked.has(entry.pluginEntryId));
    const rest = found.rows.filter((row) => !named(row));
    const wanted = (/** @type {MangaDexManga} */ row) => isTypeWanted(seriesType(row), options);
    const ranked = (/** @type {MangaDexManga[]} */ rows) => rankRows(rows, [found.query], found.policy, found.sanitize)
        .map(({ row, similarity: score }) => ({ row, score }));
    return [
        ...found.rows.filter(named).map((row) => ({ row, score: similarity([found.query], candidateTitles(row), found.policy.containmentScore, found.sanitize).similarity }))
            .sort((a, b) => b.score - a.score),
        ...ranked(rest.filter(wanted)),
        ...ranked(rest.filter((row) => !wanted(row))),
    ];
}

/**
 * A50 (4.12.0): the latest chapter, the highest number among the feed's rows; null where none has a number. A chapter
 * MangaDex lists but hosts elsewhere is released there too, and counts.
 * @param {unknown} rows
 * @returns {number | null}
 */
function latestChapterOf(rows) {
    const numbers = (Array.isArray(rows) ? rows : [])
        .map((row) => (row && row.attributes && typeof row.attributes === 'object' ? chapterNumberOf(row.attributes) : undefined))
        .filter((n) => n !== undefined);
    return numbers.length ? Math.max(.../** @type {number[]} */ (numbers)) : null;
}

/**
 * The series' volatile state (A4): its publication status and last change. No latest chapter: the manga itself says
 * only a finished series' final chapter, and this read makes no request per manga for it (A50).
 * @param {any} manga
 */
function cardSummary(manga) {
    const a = attrs(manga);
    const status = typeof a.status === 'string' && a.status ? a.status : null;
    return {
        label: status ? status.charAt(0).toUpperCase() + status.slice(1) : null,
        status,
        latestChapter: null,
        lastUpdated: typeof a.updatedAt === 'string' && a.updatedAt ? a.updatedAt : null,
    };
}

/**
 * A human-readable chapter label: `Vol. <v> Ch. <c> - <title>`; a chapter with no number is a oneshot. Volume,
 * chapter and title are each independently nullable at MangaDex.
 * @param {Record<string, any>} a
 */
function chapterLabel(a) {
    const volume = text(a.volume);
    const chapter = text(a.chapter);
    const title = text(a.title);
    let label = `${volume ? `Vol. ${volume} ` : ''}${chapter ? `Ch. ${chapter}` : 'Oneshot'}`;
    if (title) label += ` - ${title}`;
    return label;
}

/**
 * A39 (4.5.0): the chapter's number as MangaDex numbers it, a decimal kept (`10.5`); none for a oneshot or a number
 * that doesn't read as one (`10a`), never guessed.
 * @param {Record<string, any>} a
 * @returns {number | undefined}
 */
function chapterNumberOf(a) {
    const chapter = text(a.chapter);
    return chapter && /^\d+(\.\d+)?$/.test(chapter) ? Number(chapter) : undefined;
}

/**
 * A39 (4.5.0): the pages MangaDex states the chapter has; none where it states none.
 * @param {Record<string, any>} a
 * @returns {number | undefined}
 */
function pageCountOf(a) {
    return Number.isInteger(a.pages) && a.pages >= 0 ? a.pages : undefined;
}

/** @param {unknown} volume @returns {number} */
const volumeOrder = (volume) => {
    const n = parseFloat(typeof volume === 'string' ? volume : '');
    return Number.isFinite(n) ? n : Number.POSITIVE_INFINITY;
};

module.exports = {
    /**
     * Without `allHits`, the rows ranked and filtered by the search.* settings (*Link a source*), a linked entry's row
     * and the types wanted apart (`filteredRows`); with it (A35, Tracker Search), every row MangaDex answered. Each
     * candidate carries its record (A32).
     * @param {MangaDexSearchAnswer} found @param {string} [_query] @param {PluginSearchOptions} [options]
     * @returns {MangaDexCandidate[]}
     */
    search(found, _query, options) {
        const chosen = found.allHits ? everyRow(found) : filteredRows(found, options);
        return chosen.map(({ row, score }) => candidate(row, score, found));
    },

    /**
     * `search.lookup` (A33): the entry in full, its display part with MangaDex's statistics where that read answered.
     * @param {MangaDexLookupRead} read @returns {PluginEntryDetail}
     */
    lookup(read) {
        const shown = display(read.manga, read.statistics);
        /** @type {PluginEntryDetail} */
        const detail = { ...contribution(read.manga), canonicalUrl: canonicalUrl(read.manga.id) };
        return Object.keys(shown).length ? { ...detail, display: shown } : detail;
    },

    /**
     * A31: a contribution answered from the cache says so, and when it was fetched.
     * @param {{ value: any, cached: boolean, fetchedAt: string | null }} read
     */
    enrich: (read) => {
        const out = contribution(read.value);
        if (!read.cached) return { contribution: out };
        return { contribution: read.fetchedAt ? { ...out, cached: true, fetchedAt: read.fetchedAt } : { ...out, cached: true } };
    },

    /**
     * Every cover MangaDex holds for the manga, by volume (no volume last), keyed `mangaId/fileName` — the form
     * downloadCover() takes.
     * @param {{ mangaId: string | null, covers: any[] }} found @param {unknown} _query @param {{ limit?: number }} [options]
     */
    searchCovers(found, _query, options) {
        if (!found || !found.mangaId) return [];
        const mangaId = found.mangaId;
        const out = (Array.isArray(found.covers) ? found.covers : [])
            .map((cover) => ({ a: attrs(cover) }))
            .filter(({ a }) => text(a.fileName))
            .sort((x, y) => volumeOrder(x.a.volume) - volumeOrder(y.a.volume))
            .map(({ a }) => {
                const fileName = text(a.fileName);
                const width = Number(a.width);
                const height = Number(a.height);
                const volume = parseFloat(text(a.volume));
                return {
                    coverId: `${mangaId}/${fileName}`,
                    imageUrl: `${UPLOADS}/covers/${mangaId}/${fileName}`,
                    thumbnailUrl: `${UPLOADS}/covers/${mangaId}/${fileName}.256.jpg`,
                    ...(Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0 ? { width, height } : {}),
                    ...(Number.isFinite(volume) ? { volumeNumber: volume } : {}),
                };
            });
        const limit = options && typeof options.limit === 'number' && options.limit > 0 ? Math.trunc(options.limit) : out.length;
        return out.slice(0, limit);
    },

    /**
     * MangaDex holds a reading status and a rating per manga; no chapter progress (no series-level chapter API).
     * @param {{ status: string | null, rating: number | null }} raw @param {string} id
     */
    pullProgress: (raw, id) => ({
        pluginEntryId: String(id),
        status: raw && typeof raw.status === 'string' && raw.status ? raw.status : null,
        chapter: null,
        rating: raw && typeof raw.rating === 'number' ? raw.rating : null,
        lastUpdated: null,
    }),

    /** What landed: the integer rating MangaDex now holds, or 0 for a rating cleared. @param {{ rating?: number }} sent */
    pushProgress: (sent) => ({ applied: typeof sent.rating === 'number' ? { rating: sent.rating } : {} }),

    /**
     * The reading list: MangaDex's own status token per manga, the title and alternate titles from the batched manga
     * lookup the list read already makes, the user's rating where they gave one. `altTitles` (A30) is null for a
     * manga the lookup did not answer or whose attributes carry none. MangaDex's list carries no chapter, volume, list
     * id, priority or change time.
     * @param {{ statuses: Record<string, string>, manga: any[], ratings: Record<string, number> }} raw
     */
    getReadingList(raw) {
        /** @type {Map<string, any>} */
        const byId = new Map();
        for (const manga of Array.isArray(raw.manga) ? raw.manga : []) {
            if (manga && typeof manga.id === 'string') byId.set(manga.id, manga);
        }
        const ratings = raw.ratings || {};
        return Object.entries(raw.statuses || {})
            .filter(([id, status]) => id && typeof status === 'string' && status)
            .map(([id, status]) => ({
                pluginEntryId: id,
                title: primaryTitle(byId.get(id)) || null,
                altTitles: byId.has(id) && Array.isArray(attrs(byId.get(id)).altTitles) ? altTitles(byId.get(id)) : null,
                canonicalUrl: canonicalUrl(id),
                status,
                chapter: null,
                rating: typeof ratings[id] === 'number' ? ratings[id] : null,
                volume: null,
                listId: null,
                priority: null,
                lastUpdated: null,
            }));
    },

    /** MangaDex has one list per account: no list id. @param {{ status: string | null }} out */
    subscribe: (out) => ({ listId: null, status: out && typeof out.status === 'string' ? out.status : null }),

    /** @param {{ manga: any, latest: any[] }} read @param {string} id */
    queryLive({ manga, latest }, id) {
        const a = attrs(manga);
        const latestChapter = latestChapterOf(latest);
        const status = typeof a.status === 'string' && a.status ? a.status : null;
        return {
            status: 'ok',
            data: {
                pluginEntryId: String(id),
                displayTitle: primaryTitle(manga) || undefined,
                statusLabel: status || undefined,
                fetchedAt: new Date().toISOString(),
                sections: [
                    {
                        type: 'stat-grid',
                        label: 'Overview',
                        fields: [
                            { label: 'Series status', value: status || '—' },
                            { label: 'Type', value: /** @type {string} */ (contribution(manga).seriesType) },
                            { label: 'Year', value: typeof a.year === 'number' ? a.year : '—' },
                            { label: 'Latest chapter', value: latestChapter ?? '—' },
                            { label: 'Alt titles', value: altTitles(manga).length },
                        ],
                    },
                    { type: 'link-list', label: 'Links', links: [{ label: 'MangaDex', url: canonicalUrl(id) }] },
                ],
                latestChapter,
            },
        };
    },

    /**
     * The batched answer for a host-named set (explicit binding in plugin-mangadex.cjs): one result per id, in the
     * host's order; an id MangaDex's batch did not return is `not_found` — a report, never a link verdict (A4).
     * @param {any[]} rows @param {string[]} ids
     */
    summarizeEntries(rows, ids) {
        /** @type {Map<string, any>} */
        const byId = new Map();
        for (const manga of Array.isArray(rows) ? rows : []) if (manga && typeof manga.id === 'string') byId.set(manga.id, manga);
        return (Array.isArray(ids) ? ids : []).map((raw) => {
            const id = String(raw);
            const manga = byId.get(id);
            return manga
                ? { pluginEntryId: id, success: true, summary: cardSummary(manga) }
                : notFoundEntry(id, `MangaDex has no manga ${id}`);
        });
    },

    /**
     * External chapters (`externalUrl` set: hosted outside MangaDex, no pages) are left out; `ordering` is the feed's
     * own order (asked `order[chapter]=asc`). From 4.5.0 (A39) each carries its number and its pages where MangaDex
     * states them, else neither.
     * @param {{ rows: any[], language: string, manga: any | null }} raw
     */
    listChapters(raw) {
        const chapters = (Array.isArray(raw.rows) ? raw.rows : [])
            .filter((row) => row && row.attributes && typeof row.attributes === 'object' && row.attributes.externalUrl == null)
            .map((row, index) => {
                const chapterNumber = chapterNumberOf(row.attributes);
                const pageCount = pageCountOf(row.attributes);
                return {
                    id: String(row.id),
                    label: chapterLabel(row.attributes),
                    ordering: index,
                    language: text(row.attributes.translatedLanguage) || raw.language,
                    ...(chapterNumber !== undefined ? { chapterNumber } : {}),
                    ...(pageCount !== undefined ? { pageCount } : {}),
                };
            });
        const languages = raw.manga && Array.isArray(attrs(raw.manga).availableTranslatedLanguages)
            ? attrs(raw.manga).availableTranslatedLanguages.filter((/** @type {unknown} */ l) => typeof l === 'string')
            : [];
        return { chapters, availableLanguages: languages };
    },

    /** Full quality (`data[]`), never `dataSaver[]`; the page number is the reading order. @param {{ chapter: { data: string[] } }} server */
    listPages: (server) => server.chapter.data.map((pageKey, index) => ({ pageKey, pageNumber: index })),

    // searchCovers' match decision (the explicit binding in plugin-mangadex.cjs) and the mapping tests
    rankRows,
    pickMatch,
    _similarity: similarity,
    _altTitles: altTitles,
    _chapterLabel: chapterLabel,
    _chapterNumberOf: chapterNumberOf,
    _plainText: plainText,
};
