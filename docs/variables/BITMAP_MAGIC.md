# Variable: BITMAP\_MAGIC

> `const` **BITMAP\_MAGIC**: `826426439` = `0x31424447`

"GDB1" magic number opening the output of `packGaddag`, and its version, like [MAGIC](MAGIC.md).

The format is an array of Int32 in the platform's native byte order, which
`BitmapGaddag` reads in place:

| Field       | Type                 | Content                                         |
| ----------- | -------------------- | ----------------------------------------------- |
| header      | 4 × Int32            | magic, letter count, length of states, root ref |
| `charCodes` | letter count × Int32 | UTF-16 code unit per letter, strictly ascending |
| `states`    | length × Int32       | an unused 0, and then the states                |

Each state takes 2 Int32 with the letters of its arcs as bits, 0..31 and then
32..63, followed by the target state ref of each of these arcs, from the lowest
letter. Letter 0 is the separator. A state ref is `(index << 1) | isWordEnd`,
where `index` is where the state starts in `states`, or 0 when it has no arcs.
States are ordered breadth-first from the root.
