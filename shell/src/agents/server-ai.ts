// What the page says of the server's own AI to whoever may use it: where each of its models runs, who could read along, and
// why one does not answer now.

import { formatDate, t } from '../i18n/index.ts';
import type { ServerAi } from '../server/index.ts';
import { modelTitle, money } from '../words/model-names.ts';

/** Where a model runs, beside its name. */
export function runsOn({ on }: ServerAi): string {
  switch (on.is) {
    case 'server':
      return t('Set up with this server');
    case 'computer':
      return t('On {name}', { name: on.name });
    case 'provider':
      return t('By {maker}, through OpenRouter', { maker: on.maker });
  }
}

/** Who gets to read what is written to a model, before the first word to it. */
export function whoReads({ model, on }: ServerAi): string {
  const title = modelTitle(model);
  switch (on.is) {
    case 'server':
      return t('{model} answers, on a computer of whoever runs this server. They could read along.', { model: title });
    case 'computer':
      return t('{model} answers, on {name}. Whoever has that computer could read along.', { model: title, name: on.name });
    case 'provider':
      return t('{model} answers. What you write goes to OpenRouter and to {maker}.', { model: title, maker: on.maker });
  }
}

/** The first day of the next month, by which the server counts, at noon: it is that day wherever somebody reads it. */
function nextMonth(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1, 12));
}

/** Why a model does not answer now; nothing where it does. */
export function whyAway({ model, on, stands }: ServerAi): string | null {
  switch (stands) {
    case 'there':
      return null;
    case 'away':
      return t('The computer that answers is switched off or asleep. Your question waits for you to ask it again once it is back.');
    case 'comes':
      return t('The computer that answers is still fetching its model, which can take an hour. Ask your question after that.');
    case 'spent': {
      const now = new Date();
      return t('You have used up your {money} for {month}. {model} answers again from {date}.', {
        money: money(on.is === 'provider' ? on.dollars : 0),
        month: formatDate(now, { month: 'long', timeZone: 'UTC' }),
        model: modelTitle(model),
        date: formatDate(nextMonth(now), { day: 'numeric', month: 'long' }),
      });
    }
  }
}

/** The same beside its name, in a list to choose from. */
export function whereNow(ai: ServerAi): string {
  switch (ai.stands) {
    case 'there':
      return runsOn(ai);
    case 'away':
      return t('{where}, switched off now', { where: runsOn(ai) });
    case 'comes':
      return t('{where}, not ready yet', { where: runsOn(ai) });
    case 'spent':
      return t('Used up until {date}', { date: formatDate(nextMonth(new Date()), { day: 'numeric', month: 'long' }) });
  }
}
