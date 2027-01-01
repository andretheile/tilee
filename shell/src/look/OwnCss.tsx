// CSS of the person's own on their board: that of the look they wear, or what they wrote over it in the settings. It is
// theirs alone, so nothing of it is ever on a page of somebody else. It can also hide what the board needs. So it is out
// while anything asks for a yes (parts/own-css.ts), and it goes by itself where it takes away the ways out (`data-way-out`):
// the button and the entry that lead to the settings, and the way back from a look that is only tried.

import { useEffect, useState } from 'react';
import { t } from '../i18n/index.ts';
import { WarningIcon } from '../parts/icons.tsx';
import { useOwnCssIsOut } from '../parts/own-css.ts';
import { openSettings } from '../parts/settings-window.ts';
import { wall } from '../parts/wall.ts';

/** It is looked for so long after the CSS is there: a transition of it may still move something into the way. */
const LOOK_AGAIN_MS = [300, 2000];

/** Whether the person can see a part of the page and press it where it is. Beyond the window's foot they scroll to it. */
function isWithinReach(element: Element): boolean {
  const { left, top, width, height } = element.getBoundingClientRect();
  // Safari has had this question since 17.4. Before, only what is not drawn at all or is covered counts.
  if (width < 8 || height < 8 || element.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) === false) return false;
  const [x, y] = [left + width / 2, top + height / 2];
  if (x < 0 || x > window.innerWidth) return false;
  if (y < 0 || y > window.innerHeight) return y + window.scrollY >= 0 && y + window.scrollY <= document.documentElement.scrollHeight;
  const there = document.elementFromPoint(x, y);
  return there !== null && element.contains(there);
}

const waysOut = () => [...document.querySelectorAll("[data-way-out], [data-entry='settings']")];

/** Whether a way out is there without the sheet and not with it. Both are measured before the page is painted again. */
function takesAWayOut(sheet: CSSStyleSheet): boolean {
  const gone = waysOut().filter((way) => !isWithinReach(way));
  if (gone.length === 0) return false;
  sheet.disabled = true;
  const isItsDoing = gone.some(isWithinReach);
  sheet.disabled = false;
  return isItsDoing;
}

/** What is between semicolons outside of a string, as a browser writes declarations. */
const DECLARATIONS = /(?:"(?:\\.|[^"\\])*"|[^;"])+/g;

/** Makes every declaration win over the page's own rules, which are far more exact than what a person writes. */
function strengthen(rules: CSSRuleList): void {
  for (const rule of rules) {
    if (rule instanceof CSSKeyframesRule || rule instanceof CSSFontFaceRule) continue;
    if ('style' in rule && rule.style instanceof CSSStyleDeclaration) {
      const all = (rule.style.cssText.match(DECLARATIONS) ?? []).map((one) => one.trim()).filter(Boolean);
      rule.style.cssText = all.map((one) => (one.endsWith('!important') ? one : `${one} !important`)).join('; ');
    }
    if ('cssRules' in rule && rule.cssRules instanceof CSSRuleList) strengthen(rule.cssRules);
  }
}

export function OwnCss({ css }: { css: string | undefined }) {
  const isOut = useOwnCssIsOut();
  /** The CSS that took a way out. Any other one is given its chance. */
  const [refused, setRefused] = useState<string | null>(null);
  const shown = isOut || css === refused ? undefined : css;
  useEffect(() => {
    if (!shown) return;
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(shown);
    strengthen(sheet.cssRules);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    const timers = new Set<number>();
    // A press opens what leads on, and a turned phone has other places.
    const look = () => {
      // A wall has no settings to get to.
      if (wall) return;
      for (const after of LOOK_AGAIN_MS) timers.add(window.setTimeout(() => takesAWayOut(sheet) && setRefused(shown), after));
    };
    look();
    window.addEventListener('resize', look);
    window.addEventListener('click', look, true);
    return () => {
      timers.forEach((timer) => window.clearTimeout(timer));
      window.removeEventListener('resize', look);
      window.removeEventListener('click', look, true);
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter((other) => other !== sheet);
    };
  }, [shown]);
  if (!css || css !== refused) return null;
  return (
    <div className="view-banner" role="status">
      <WarningIcon size={15} />
      <p>{t('Your own CSS hides the way to the settings, so your board shows without it.')}</p>
      <button type="button" className="button button-small" onClick={() => openSettings('look')}>
        {t('Look at it')}
      </button>
    </div>
  );
}
