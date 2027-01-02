// The layer over a tile or a folder's cover while the grid is arranged: it takes the pointer and the keyboard, so that the
// tile's frame never sees them, and has the corner that sizes the tile.

import type { ComponentProps } from 'react';
import { RemoveIcon, ResizeIcon } from '../parts/icons.tsx';
import { t } from '../i18n/index.ts';
import { isFolder, type PinnedEntry } from '../shared/index.ts';
import { describePlace } from './layout.ts';

interface Props extends Omit<ComponentProps<'div'>, 'children' | 'title' | 'onResize'> {
  entry: PinnedEntry;
  title: string;
  /** The size, shown while it is another one. */
  size: { w: number; h: number } | null;
  /** What letting it go here does, while it is dragged over a folder's cover. */
  over: string | null;
  /** Takes the tile off; none where that is in the tile's own menu. */
  onRemove?: () => void;
  /** What the corner does with the pointer. */
  corner: ComponentProps<'span'>;
}

export function ArrangeLayer({ entry, title, size, over, onRemove, corner, ...layer }: Props) {
  const folder = isFolder(entry);
  const place = describePlace(entry);
  return (
    <div
      className="arrange-layer"
      role="button"
      tabIndex={0}
      aria-roledescription={t('movable tile')}
      aria-label={
        folder
          ? t('Folder {title}, {place}. Arrow keys move it, Shift and arrow keys resize it.', { title, place })
          : onRemove
            ? t('{title}, {place}. Arrow keys move it, Shift and arrow keys resize it, Delete takes it off the page.', { title, place })
            : t('{title}, {place}. Arrow keys move it, Shift and arrow keys resize it.', { title, place })
      }
      data-widget={folder ? undefined : entry.widget}
      data-folder={folder ? entry.folder : undefined}
      {...layer}
    >
      {size && (
        <span className="arrange-size" aria-hidden="true">
          {size.w} × {size.h}
        </span>
      )}
      {over && (
        <span className="arrange-over" aria-hidden="true">
          {over}
        </span>
      )}
      {onRemove && !folder && (
        <button
          type="button"
          className="arrange-remove"
          aria-label={t('Take {title} off the page', { title })}
          title={t('Take off the page (the tile stays on your board)')}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            onRemove();
          }}
        >
          <RemoveIcon size={15} />
        </button>
      )}
      <span className="arrange-resize" aria-hidden="true" title={t('Drag to resize')} {...corner}>
        <ResizeIcon size={13} />
      </span>
    </div>
  );
}
