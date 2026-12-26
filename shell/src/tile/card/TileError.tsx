// What stands in a tile's place when its page cannot be shown.

import type { ReactNode } from 'react';
import { AlertIcon, ReloadIcon } from '../../components/icons.tsx';
import { t } from '../../i18n/index.ts';

interface TileErrorProps {
  heading: string;
  details: { text: string; file?: string }[];
  action?: ReactNode;
  /** Its mark: an alert by default. */
  icon?: ReactNode;
}

export function TileError({ heading, details, action, icon = <AlertIcon size={16} /> }: TileErrorProps) {
  return (
    <div className="tile-error" role="alert">
      <span className="tile-error-icon">{icon}</span>
      <p className="tile-error-heading">{heading}</p>
      <ul className="tile-error-list">
        {details.map((d, i) => (
          <li key={i}>
            {d.file && <code>{d.file}</code>} {d.text}
          </li>
        ))}
      </ul>
      {action}
    </div>
  );
}

export function FaultNotice({ message, onReload }: { message: string; onReload: () => void }) {
  return (
    <TileError
      heading={t('This tile stopped')}
      details={[{ text: message }]}
      action={
        <button type="button" className="button" onClick={onReload}>
          <ReloadIcon size={14} /> {t('Reload')}
        </button>
      }
    />
  );
}
