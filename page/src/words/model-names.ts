// What a model of the server is called to people, and what it costs. Its own name is what the settings keep and what `/model`
// takes, such as `claude-sonnet-5.6`, `org/qwen4:35b` or `gpt-oss-20b`.

import { formatNumber } from '../i18n/index.ts';

/** How long a name can be that an administrator gives a model. */
export const MODEL_TITLE_MAX = 40;

/** Parts of a name that are short for something. */
const SHORT = new Set(['gpt', 'glm', 'oss', 'vl', 'ai']);

const written = (word: string): string => (SHORT.has(word) || /^\d+(\.\d+)?[bkm]$/.test(word) ? word.toUpperCase() : word.charAt(0).toUpperCase() + word.slice(1));

/** "Claude Sonnet 5.6", "Qwen4 35B", "GPT OSS 20B". */
export function modelTitle(name: string): string {
  const words = name.slice(name.lastIndexOf('/') + 1).split(/[-_:]/).filter((word) => word !== '' && word !== 'latest');
  return words.map(written).join(' ') || name;
}

/** What a model is called here: as an administrator calls it, or by its own name. */
export const calledHere = ({ model, title }: { model: string; title?: string }): string => title ?? modelTitle(model);

/** "$5", "$1.30", "$0.075"; "5 $" in German. */
export function money(dollars: number): string {
  const least = Number.isInteger(dollars) ? 0 : 2;
  return formatNumber(dollars, { style: 'currency', currency: 'USD', currencyDisplay: 'narrowSymbol', minimumFractionDigits: least, maximumFractionDigits: dollars > 0 && dollars < 0.1 ? 3 : 2 });
}
