import { linkTo } from '../parts/hooks.ts';
import { t } from '../i18n/index.ts';

/**
 * Where help ends: the operator's own texts, where the server has them, by the names the
 * page's foot gives them; the imprint first, since it says who runs the server.
 */
export function OperatorTexts({ imprint, privacy }: { imprint: boolean; privacy: boolean }) {
  const texts = [imprint && { id: 'imprint', href: '/imprint', label: t('Imprint') }, privacy && { id: 'privacy', href: '/privacy', label: t('Privacy') }].filter(
    (text) => text !== false,
  );
  if (texts.length === 0) return null;
  return (
    <ul className="help-operator">
      {texts.map((text) => (
        <li key={text.id}>
          <a className="auth-link" href={text.href} onClick={linkTo(text.href)} data-testid={`help-${text.id}`}>
            {text.label}
          </a>
        </li>
      ))}
    </ul>
  );
}
