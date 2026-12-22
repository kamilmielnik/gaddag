# Variable: COMPACT\_MAGIC

> `const` **COMPACT\_MAGIC**: `826491975` = `0x31434447`

"GDC1" magic number opening the compact format, and its version, like [MAGIC](MAGIC.md).

The format holds the minimal automaton of the words themselves, from which
`Gaddag.deserializeCompact` builds the GADDAG. Its multi-byte fields are
little-endian on every platform:

| Field       | Type                  | Content                                                                          |
| ----------- | --------------------- | -------------------------------------------------------------------------------- |
| header      | 3 × Uint32            | magic, letter count, arc count                                                   |
| `charCodes` | letter count × Uint16 | UTF-16 code unit per letter, strictly ascending                                  |
| labels      | arc count × Uint8     | letter index per arc, 64 when it completes a word, 128 on the last of its state  |
| targets     | arc count × varint    | 0: nothing follows, 1: a new state, `n` + 1: the `n`th state                     |

The arcs start with those of the root. The arcs of a new state come right
after the arc that leads to it, and before the next arc of the state that arc
belongs to. States are numbered from 1 in the order their last arcs end in. A
varint takes 7 bits per byte, lowest first, with 128 on every byte but the last.
