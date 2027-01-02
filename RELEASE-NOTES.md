# MangaDex plugin: release notes

What changed in each release of the MangaDex plugin for Manga List, for the people who use it.

## Unreleased

This version needs a Manga List newer than 1.5.0.

### Added

- Refreshing a MangaDex link brings the latest chapter released there in English, chapters MangaDex lists but hosts elsewhere included, for Manga List to show beside your own.
- A title already linked to MangaUpdates finds its MangaDex entry among the results by that link, whatever it is called there.
- A search can ask for some types of series first, so another series of the same name doesn't crowd out the one you look for.

### Fixed

- A series' type is the right one: a Korean series is a manhwa, a Chinese one a manhua and an English one an OEL. It was *Manga*, or how the series is drawn (*Long Strip*), for all of them. A series in another language has no type.
- A search for a title written in Korean, Japanese, Chinese or another script without Latin letters finds its matches, when linking a title and when searching for a cover. MangaDex answered nothing for such a title.
- A match's score no longer depends on capitals, spaces or punctuation: two titles that differ only in those are the same title, an exact match.
