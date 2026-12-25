---
"silk": minor
---

Work with the new Silk compiler. Highlighting follows its syntax, including block comments, `var` and `const`, `owned struct`, `test` blocks, C imports and typed number literals. The extension finds `silk` on `PATH` or in `~/.silk/bin`, starts its language server for each folder, and says what to do when the compiler or its server is missing. Hover, go to definition, references, rename, completion, inlay hints and reference counts work, and files that change on disk are picked up. Version pins and `silk use` are gone, as in the compiler.
