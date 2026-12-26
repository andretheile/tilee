import { useState } from 'react';
import { SwitchRow } from '../components/SwitchRow.tsx';
import { t } from '../i18n/index.ts';
import type { WorkspaceStatus } from '../shared/index.ts';

/**
 * Whether the account's workspace sleeps while nobody uses it, what that
 * means, and the account's own switch (PATCH /api/account). Shown only where the server can put this
 * workspace to sleep (`sleep.possible`); elsewhere, and on a server without sleeping, nothing. In the
 * Agents view, the workspace's entry, where it works while the workspace is away: the hub keeps it.
 */
export function SleepChoice({ sleep, onChange }: { sleep: WorkspaceStatus['sleep']; onChange: (on: boolean) => Promise<void> }) {
  // The choice on its way to the hub shows at once; a choice the hub did not keep goes back.
  const [saving, setSaving] = useState<boolean | null>(null);
  const [failed, setFailed] = useState(false);
  if (!sleep?.possible) return null;
  const on = saving ?? sleep.on;
  const change = async (next: boolean) => {
    setSaving(next);
    setFailed(false);
    try {
      await onChange(next);
    } catch {
      setFailed(true);
    } finally {
      setSaving(null);
    }
  };
  return (
    <section className="settings-section agents-sleep" aria-label={t('Sleeping')} data-testid="sleep-choice" data-on={on ? '' : undefined}>
      {/* Not disabled while it saves, which would take the focus from a keyboard; a change meanwhile waits for the answer. */}
      <SwitchRow
        label={t('Let your AI sleep')}
        hint={t('Your AI sleeps while nobody uses it, and wakes when you open your board or something is due, such as a routine. Waking takes a few seconds.')}
        checked={on}
        busy={saving !== null}
        onChange={(next) => {
          if (saving === null) void change(next);
        }}
      />
      {failed && (
        <p className="field-hint" role="alert">
          {t('Your choice could not be saved. Try again in a moment.')}
        </p>
      )}
    </section>
  );
}
