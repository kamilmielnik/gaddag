# Variable: MAX\_WORDS

> `const` **MAX\_WORDS**: `33554432` = `33_554_432`

Maximum number of words (2^25): even if all of them are [MAX\_WORD\_LENGTH](MAX_WORD_LENGTH.md)
letters long, a position among their letters fits in an Int32. `scanWords` —
and so `Gaddag.fromArray` — throws a `RangeError` when more words remain after
skipping empty and overlong ones.
