# Security

## Reporting a vulnerability

Report vulnerabilities privately through [GitHub Security Advisories](https://github.com/kamilmielnik/gaddag/security/advisories/new). Please do not open a public issue for them.

## Scope

The only untrusted input this library is designed to handle is the byte stream given to `Gaddag.deserialize` or `Gaddag.deserializeCompact`. `Gaddag.deserialize` checks the header, the alphabet, and the state boundaries with bounded work, and never allocates more than the input's size plus tables bounded by the UTF-16 code unit range. Everything else in those bytes is trusted until `validate` checks it. Once it has, a traversal terminates, goes at most `MAX_WORD_LENGTH` + 1 arcs deep, and meets at most as many sequences as the largest word list — see [Garbage in, garbage out](https://github.com/kamilmielnik/gaddag#garbage-in-garbage-out) in the README. A report that crafted bytes can make `deserialize`, `validate`, `has`, `hasPrefix`, or `getArc` run unbounded or allocate unbounded memory, or pass `validate` while breaking one of its guarantees, is in scope.

`Gaddag.deserializeCompact` checks its bytes in full, and what it returns passes `validate`. Reading the bytes takes time and memory proportional to their size, but a few hundred bytes can spell billions of words, and building the automaton can take about 30 arcs for each of their letters. The `maxWords` and `maxLetters` arguments are limits checked before the building starts, and `maxArcs` stops it once the automaton grows too large. Set all three: words can be 63 letters long, so `maxWords` alone allows many times the work of a real dictionary, and `maxLetters` bounds the time but still allows many times the memory. A report that crafted bytes get past those limits, or make it return an automaton that `validate` rejects, is in scope. Long builds under high limits, such as the defaults of `MAX_WORDS` words and any number of letters and arcs, are not.

The `Gaddag` constructor performs no validation by design and is out of scope, and so is a traversal you write on top of the arcs beyond what `validate` guarantees: if it visits every path of bytes you did not write, give it a work budget.
