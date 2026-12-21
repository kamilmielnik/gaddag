# Function: insertItems()

> **insertItems**(`items`, `wordBytes`, `wordOffsets`): [`GaddagArcs`](../interfaces/GaddagArcs.md)

Feeds the ordered sequences to an incremental minimal-automaton builder
(Daciuk et al., 2000) and returns the resulting arcs. Throws when the items
arrive unsorted — [sortItems](sortItems.md) is what orders them — or `wordOffsets`
could not have come from [encodeWords](encodeWords.md), and a `RangeError` when an item
points outside the words of `wordOffsets`, or when `wordBytes` ends before the
last word does or holds anything but letter indices 1..[MAX\_LETTERS](../variables/MAX_LETTERS.md): a
larger one would spill into a label's flag bits, and 0 is the separator.
Also throws a `RangeError` past 2^30 arcs, the unused sentinel included. On
Bun, about 750 million distinct states are a limit too.
Expects the `items` [generateItems](generateItems.md) made from the same `wordOffsets`.

## Parameters

### items

`Int32Array`

### wordBytes

`Uint8Array`

### wordOffsets

`Int32Array`

## Returns

[`GaddagArcs`](../interfaces/GaddagArcs.md)
