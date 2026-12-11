// The example site: a total and one option that changes it, in English and German. What it shows is
// kept in its address's fragment (#lang=en&s=extra), so that a link opens it as it was. The language
// chosen is also offered to localStorage, which a page without an origin does not have.
const { BASE, OPTIONS } = await import('./figures-D9fWm2Lp.js');

const WORDS = {
  en: { title: 'Example site', total: 'Total', extra: 'Add the extra item', language: 'Language' },
  de: { title: 'Beispielseite', total: 'Summe', extra: 'Den Zusatz dazunehmen', language: 'Sprache' },
};
const KEY = 'example-site-language';

const params = new URLSearchParams(location.hash.slice(1));
let stored = null;
try {
  stored = localStorage.getItem(KEY);
} catch {
  // No storage: the link keeps the language.
}
const asked = params.get('lang') ?? stored ?? (navigator.language.startsWith('de') ? 'de' : 'en');
const state = {
  lang: asked in WORDS ? asked : 'en',
  on: new Set((params.get('s') ?? '').split(',').filter((name) => name in OPTIONS)),
};

const root = document.getElementById('root');
root.innerHTML =
  '<main><h1></h1><p><span class="label"></span> <output id="total"></output></p>' +
  '<p><button type="button" role="switch" id="extra"></button></p>' +
  '<nav><button type="button" lang="en" data-lang="en">English</button> <button type="button" lang="de" data-lang="de">Deutsch</button></nav></main>';

function show() {
  const words = WORDS[state.lang];
  document.documentElement.lang = state.lang;
  document.title = words.title;
  root.querySelector('h1').textContent = words.title;
  root.querySelector('.label').textContent = words.total;
  const total = BASE + [...state.on].reduce((sum, name) => sum + OPTIONS[name], 0);
  root.querySelector('#total').textContent = new Intl.NumberFormat(state.lang).format(total);
  const extra = root.querySelector('#extra');
  extra.textContent = words.extra;
  extra.setAttribute('aria-checked', String(state.on.has('extra')));
  root.querySelector('nav').setAttribute('aria-label', words.language);
  const next = new URLSearchParams({ lang: state.lang });
  if (state.on.size) next.set('s', [...state.on].join(','));
  history.replaceState(null, '', `#${next}`);
}

root.querySelector('#extra').addEventListener('click', () => {
  if (!state.on.delete('extra')) state.on.add('extra');
  show();
});
for (const button of root.querySelectorAll('[data-lang]')) {
  button.addEventListener('click', () => {
    state.lang = button.dataset.lang;
    try {
      localStorage.setItem(KEY, state.lang);
    } catch {
      // No storage: the link keeps the language.
    }
    show();
  });
}
show();
