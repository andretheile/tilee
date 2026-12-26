import { t } from '../i18n/index.ts';
import { visibleSegments } from '../rules/text.ts';

/**
 * Text of a file as it is, with every character that would hide or turn text around shown as its
 * code point in a mark of its own (invisible and direction-changing characters
 * made visible in the views of files).
 */
export function ShownText({ text }: { text: string }) {
  return (
    <>
      {visibleSegments(text).map((segment, index) =>
        typeof segment === 'string' ? (
          segment
        ) : (
          <span key={index} className="code-invisible" title={t('An invisible character, or one that changes the direction of text')}>
            {segment.code}
          </span>
        ),
      )}
    </>
  );
}
