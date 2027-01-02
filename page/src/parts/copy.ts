/**
 * Puts a text on the clipboard. Browsers have `navigator.clipboard` only at a secure address, and a Tilee at home may have a
 * plain one: there the text goes the older way, as what is marked on the page. Fails where the browser lets neither happen.
 */
export async function copyText(text: string): Promise<void> {
  if (navigator.clipboard) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const mark = document.createElement('span');
  mark.textContent = text;
  mark.setAttribute('aria-hidden', 'true');
  mark.style.cssText = 'position: fixed; top: 0; opacity: 0; white-space: pre; user-select: text; -webkit-user-select: text; pointer-events: none;';
  // Nothing outside an open window can be marked.
  (document.activeElement?.closest('dialog, [role="dialog"]') ?? document.body).append(mark);
  const selection = window.getSelection();
  const before = selection?.rangeCount ? selection.getRangeAt(0) : null;
  // The text as it is, whatever the browser makes of what is marked.
  const fill = (event: ClipboardEvent) => {
    event.clipboardData?.setData('text/plain', text);
    event.preventDefault();
    event.stopPropagation();
  };
  document.addEventListener('copy', fill, { capture: true });
  try {
    selection?.removeAllRanges();
    const range = document.createRange();
    range.selectNodeContents(mark);
    selection?.addRange(range);
    if (!document.execCommand('copy')) throw new Error('not copied'); // i18n-ignore
  } finally {
    document.removeEventListener('copy', fill, { capture: true });
    selection?.removeAllRanges();
    if (before) selection?.addRange(before);
    mark.remove();
  }
}
