# The page in English and German

1. Write the English sentence in the code through `t`: `t('Save')`, `t('Delete {title}?', { title })`. The English is the key; it is what an English page shows, word for word.
2. A sentence with a number has both forms and `{n}`: `t('{n} widget|{n} widgets', { n: count })`. Never glue a sentence from parts (`n + ' widgets'`, `'Delete ' + name`); put the whole sentence in, with places.
3. Values that are elements (a name in bold, a link) go through `tx`: `tx('Remove {name} from the list?', { name: <strong>{name}</strong> })`.
4. Add the German to `de.ts`, under the heading of the screen it is on (a short word many screens use goes to the first section), from the glossary at the top of that file: one German word for one thing, "du", short. Typecheck fails until a key is there.
5. One English word that needs two German ones gets a context: `t('Open#menu')`; the page shows "Open".
6. A table of sentences holds functions, so that each is read in the page's language when it is shown: `const LABELS: Record<Kind, () => string> = { done: () => t('Done') }`, rendered as `LABELS[kind]()`. A key is always a plain string inside `t(...)`, never a variable.
7. Dates, times, numbers and sizes go through `formatDate`, `formatRelative`, `formatNumber` and `formatFixed`, never `toLocaleString()` or `Intl` with `undefined`.
8. An error from the hub is shown with `errorSentence(error)` (client.ts), which uses the page's sentence for its code from `errors.ts`; add a sentence there for a new code the page can get.
9. A sentence of the hub or the runner (a notice, why a run ended, a routine's last result) comes as its English text `x` and `xSaid`, a code with its values: show it with `saidText(x, xSaid)` (`said.ts`), never as it comes and never by matching its English. A new code gets its English in `hub/src/said.ts` or `runner/src/said.ts` and the page's sentence with the same English in `said.ts`, under the heading of its part; `hub/test/said.test.ts` checks the two. A sentence the page keeps in its state to show later is a `Told` (`toldText`), so that a switch of the language changes it too.
10. A text that is not words for a person (a product's name, code, a value for a machine, a message to a widget's developer) gets a comment `i18n-ignore` on its line or the line before (`{/* i18n-ignore */}` in JSX).
11. `pnpm test` runs `hub/test/i18n.test.ts`: it fails on a sentence without German, on text shown without `t`, on places or forms that differ, and on German nothing uses. `node hub/test/i18n-scan.ts File.tsx` lists what is left in a file.
