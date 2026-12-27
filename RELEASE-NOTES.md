# MangaDex plugin: release notes

What changed in each release of the MangaDex plugin for Manga List, for the people who use it.

## Unreleased

### Fixed

- A search for a title written in Korean, Japanese, Chinese or another script without Latin letters finds its matches, when linking a title and when searching for a cover. MangaDex answered nothing for such a title.
- A match's score no longer depends on capitals, spaces or punctuation: two titles that differ only in those are the same title, an exact match.
