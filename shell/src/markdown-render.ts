// Turns the parsed Markdown of an answer (markdown.ts) into React elements. Every piece of the
// answer's text becomes a text child, which React escapes; no element gets HTML or an event handler,
// and the only style is a table column's alignment, one of three values. A link has a checked http,
// https or mailto address, opens in a new tab without opener or referrer, and always shows its real
// host (for mailto, the address) next to its words, whatever they say.
// Words that look like an address somewhere else are not made a link at all: they are shown
// as plain text, followed by the real address as the link. Code blocks are drawn by a component the
// caller gives, which adds the copy button.

import { createElement, Fragment, type ComponentType, type ReactNode } from 'react';
import { t } from './i18n/index.ts';
import { parseMarkdown, type Block, type Inline } from './markdown.ts';

export interface CodeBlockProps {
  lang: string;
  text: string;
  /** Still being written: no closing fence yet. */
  open: boolean;
}

interface RenderOptions {
  CodeBlock: ComponentType<CodeBlockProps>;
  /** The element of a first-level heading (`# …`): h3 unless said otherwise. */
  topHeading?: number;
  /** What stands at the very end of the text, on its last line (the caret of an answer being written). */
  end?: ReactNode;
}

/** A code block without the copy button, for places that have no DOM. */
function PlainCodeBlock({ text }: CodeBlockProps): ReactNode {
  return createElement('pre', { className: 'md-pre' }, createElement('code', null, text));
}

/** The words of inline nodes, as a reader sees them. */
function wordsOf(nodes: readonly Inline[]): string {
  return nodes
    .map((node) => {
      switch (node.kind) {
        case 'text':
        case 'code':
          return node.text;
        case 'strong':
        case 'em':
        case 'del':
        case 'link':
          return wordsOf(node.children);
        case 'break':
          return ' ';
      }
    })
    .join('');
}

const ADDRESS_WITH_SCHEME = /[a-z][a-z0-9+.-]*:\/\/[^\s<>"'`]+/giu;
const MAIL_ADDRESS = /[^\s@<>()"'`,;:]+@([^\s@<>()"'`,;:]+\.[^\s@<>()"'`,;:]+)/gu;
const DOMAIN = /(?:^|[^\p{L}\p{N}_@.-])((?:[\p{L}\p{N}](?:[\p{L}\p{N}-]{0,61}[\p{L}\p{N}])?[.\u3002\uFF0E\uFF61])+\p{L}[\p{L}\p{N}-]{1,62})(?=$|[^\p{L}\p{N}_-])/gu;
const IPV4 = /(?:^|[^\d.])(\d{1,3}(?:\.\d{1,3}){3})(?=$|[^\d.])/gu;

/** A host as a browser would go to it (lower case, punycode), or null when it is none. */
function hostOf(candidate: string): string | null {
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(candidate) ? candidate : `http://${candidate}`);
    return url.hostname ? url.hostname.toLowerCase().replace(/\.$/, '') : null;
  } catch {
    return null;
  }
}

const sameSite = (a: string, b: string): boolean => a.replace(/^www\./, '') === b.replace(/^www\./, '');

/**
 * Whether the words of a link look like an address other than where it goes: a web address, a
 * domain, an IP address or a mail address. For a mailto link, any other mail address counts.
 */
function namesAnotherPlace(words: string, href: string, host: string): boolean {
  const mail = href.startsWith('mailto:') ? decodeURIComponent(href.slice(7).split('?')[0] ?? '').toLowerCase() : '';
  for (const match of words.matchAll(MAIL_ADDRESS)) {
    if (mail ? match[0].toLowerCase() !== mail : !sameSite(hostOf(match[1] ?? '') ?? '', host)) return true;
  }
  const real = mail ? (mail.split('@')[1] ?? '') : host;
  const hosts: string[] = [];
  for (const match of words.matchAll(ADDRESS_WITH_SCHEME)) hosts.push(hostOf(match[0]) ?? '');
  for (const match of words.replace(MAIL_ADDRESS, ' ').matchAll(DOMAIN)) hosts.push(hostOf(match[1] ?? '') ?? '');
  for (const match of words.matchAll(IPV4)) hosts.push(match[1] ?? '');
  return hosts.some((found) => !sameSite(found, real));
}

/** What a link's badge says: its host, or for mailto the address it writes to. */
function badgeOf(href: string, host: string): string {
  if (host) return host;
  try {
    return decodeURIComponent(href.slice('mailto:'.length).split('?')[0] ?? '');
  } catch {
    return href.slice('mailto:'.length);
  }
}

function inline(nodes: readonly Inline[], key = 'i'): ReactNode[] {
  return nodes.map((node, index) => {
    const k = `${key}${index}`;
    switch (node.kind) {
      case 'text':
        return createElement(Fragment, { key: k }, node.text);
      case 'code':
        return createElement('code', { key: k, className: 'md-code' }, node.text);
      case 'strong':
      case 'em':
      case 'del':
        return createElement(node.kind, { key: k }, ...inline(node.children, `${k}.`));
      case 'break':
        return createElement('br', { key: k });
      case 'link': {
        const label = inline(node.children, `${k}.`);
        // Always the real host, whatever the words say.
        const badge = createElement('span', { className: 'md-host' }, badgeOf(node.href, node.host));
        const props = {
          className: node.image ? 'md-link md-image' : 'md-link',
          href: node.href,
          target: '_blank',
          rel: 'noopener noreferrer', // i18n-ignore
          referrerPolicy: 'no-referrer',
          title: node.title || node.href,
        };
        if (namesAnotherPlace(wordsOf(node.children), node.href, node.host)) {
          // Words that name another place are only words; the link is the real address.
          return createElement(
            Fragment,
            { key: k },
            createElement('span', { className: 'md-claim' }, ...label),
            ' ',
            createElement('a', { ...props, className: 'md-link md-real' }, node.href.startsWith('mailto:') ? badgeOf(node.href, '') : node.href, badge),
          );
        }
        return createElement('a', { key: k, ...props }, ...label, badge);
      }
    }
  });
}

/** `end`: given to the last block only, which puts it on its own last line. */
function block(node: Block, k: string, options: RenderOptions, end: ReactNode = null): ReactNode {
  switch (node.kind) {
    case 'paragraph':
      return createElement('p', { key: k, className: 'md-p' }, ...inline(node.children), end);
    case 'heading':
      // Inside a chat bubble, headings start small.
      return createElement(`h${Math.min(6, node.level + (options.topHeading ?? 3) - 1)}`, { key: k, className: `md-h md-h${node.level}` }, ...inline(node.children), end);
    case 'rule':
      return createElement(Fragment, { key: k }, createElement('hr', { className: 'md-rule' }), end);
    case 'code':
      return createElement(Fragment, { key: k }, createElement(options.CodeBlock, { lang: node.lang, text: node.text, open: node.open }), end);
    case 'quote':
      return createElement('blockquote', { key: k, className: 'md-quote' }, ...blocks(node.children, `${k}.`, options, end));
    case 'list': {
      // An empty item at the list's end is one still being written ("- " and no words yet): not drawn.
      let count = node.items.length;
      while (count > 0 && node.items[count - 1]!.task === null && node.items[count - 1]!.children.length === 0) count--;
      if (count === 0) return createElement(Fragment, { key: k }, end);
      const items = node.items.slice(0, count).map((item, index) =>
        createElement(
          'li',
          { key: `${k}.${index}`, className: item.task === null ? undefined : 'md-task' },
          item.task === null ? null : createElement('span', { className: 'md-box', 'aria-label': item.task ? t('done') : t('not done') }, item.task ? '☑' : '☐'),
          ...blocks(item.children, `${k}.${index}.`, options, index === count - 1 ? end : null),
        ),
      );
      return node.ordered
        ? createElement('ol', { key: k, className: 'md-list', start: node.start === 1 ? undefined : node.start }, ...items)
        : createElement('ul', { key: k, className: 'md-list' }, ...items);
    }
    case 'table': {
      const align = (index: number) => {
        const value = node.align[index];
        return value ? { textAlign: value } : undefined;
      };
      const table = createElement(
        'div',
        { className: 'md-table' },
        createElement(
          'table',
          null,
          createElement('thead', null, createElement('tr', null, ...node.head.map((cell, index) => createElement('th', { key: index, style: align(index) }, ...inline(cell))))),
          createElement(
            'tbody',
            null,
            ...node.rows.map((row, r) => createElement('tr', { key: r }, ...row.map((cell, index) => createElement('td', { key: index, style: align(index) }, ...inline(cell))))),
          ),
        ),
      );
      return createElement(Fragment, { key: k }, table, end);
    }
  }
}

function blocks(nodes: readonly Block[], key: string, options: RenderOptions, end: ReactNode = null): ReactNode[] {
  if (nodes.length === 0) return end === null ? [] : [createElement(Fragment, { key: `${key}end` }, end)];
  return nodes.map((node, index) => block(node, `${key}${index}`, options, index === nodes.length - 1 ? end : null));
}

/** An answer's Markdown as React elements. */
export function renderMarkdown(text: string, options: RenderOptions = { CodeBlock: PlainCodeBlock }): ReactNode[] {
  return blocks(parseMarkdown(text), 'b', options, options.end ?? null);
}
