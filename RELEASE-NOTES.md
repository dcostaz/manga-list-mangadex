# MangaDex plugin: release notes

What changed in each release of the MangaDex plugin for Manga List, for the people who use it.

## Unreleased

This version needs a Manga List newer than 1.5.0.

### Added

- Refreshing a MangaDex link brings the latest chapter released there in English, chapters MangaDex lists but hosts elsewhere included, for Manga List to show beside your own.

### Fixed

- A search for a title written in Korean, Japanese, Chinese or another script without Latin letters finds its matches, when linking a title and when searching for a cover. MangaDex answered nothing for such a title.
- A match's score no longer depends on capitals, spaces or punctuation: two titles that differ only in those are the same title, an exact match.
