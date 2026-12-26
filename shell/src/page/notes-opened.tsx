// What shows of the notes only once somebody opens it, with what it needs of other areas. It comes later than the board
// (page/notes.tsx): what a page needs before that does not belong here.

import { LoadingRows } from '../components/Skeleton.tsx';
import { PlaybookBody, usePlaybooks } from '../day/index.ts';
import { account } from '../entry/index.ts';
import { t } from '../i18n/index.ts';
import { InstructionsOf, PersonToShow } from '../notes/index.ts';
import { PersonField } from '../sharing/index.ts';

export { KnowsDialog, MemoryOpen, NoNotesDialog, NotebookGraph, NotesOfDialog, NotesShared } from '../notes/index.ts';

PersonToShow.fill(({ onChoose, ...field }) => <PersonField {...field} serverName={account.get().value?.server ?? null} disabled={false} only="view" onShare={async (handle) => onChoose(handle)} />);

InstructionsOf.fill(({ tiles, titled }) => {
  const { playbooks, error } = usePlaybooks();
  const theirs = playbooks?.filter((playbook) => tiles.includes(playbook.widget)) ?? [];
  if (error) {
    return (
      <p className="form-error" role="alert">
        {error}
      </p>
    );
  }
  if (playbooks === null) return <LoadingRows />;
  if (theirs.length === 0) return <p className="field-hint">{t('None. Your builder writes them when a tile needs them.')}</p>;
  return theirs.map((playbook) => (
    <div key={playbook.widget} className="knows-instructions">
      {titled && <h4>{playbook.title}</h4>}
      <PlaybookBody playbook={playbook} />
    </div>
  ));
});
