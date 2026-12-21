# Function: insertItems()

> **insertItems**(`items`, `wordBytes`, `wordOffsets`): [`GaddagArcs`](../interfaces/GaddagArcs.md)

Feeds the ordered sequences to an incremental minimal-automaton builder
(Daciuk et al., 2000) and returns the resulting arcs. Throws when the items
arrive unsorted — [sortItems](sortItems.md) is what orders them. Expects the `items`
[generateItems](generateItems.md) made from the same `wordOffsets`.

## Parameters

### items

`Int32Array`

### wordBytes

`Uint8Array`

### wordOffsets

`Int32Array`

## Returns

[`GaddagArcs`](../interfaces/GaddagArcs.md)
