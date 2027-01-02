// Projects, the database, and the scripts that run at home.

import { language, t } from '../../i18n/index.ts';
import { TileRunDialog } from '../../workbench/index.ts';
import { openSettings, tileTitle, type WordsOf } from './words.ts';

export const workbenchNotices: WordsOf<'project-request' | 'setting-proposal' | 'table-grant' | 'tile-run' | 'storage-over'> = {
  'project-request': (notice) => ({
    title: notice.change === 'add' ? t('Allow the project {name}?', { name: notice.title }) : t('Allow the update of {name}?', { name: notice.title }),
    sentence: null,
    action: { label: t('Open Projects'), run: () => openSettings('projects') },
  }),
  'setting-proposal': (notice) => {
    const setting = (notice.label && (notice.label[language()] ?? notice.label.en)) || notice.setting;
    return {
      title: notice.by === 'builder' ? t('The builder suggests a value for “{setting}”', { setting }) : t('The assistant suggests a value for “{setting}”', { setting }),
      sentence: t('A setting of the project {project}. Nothing changes until you save it.', { project: notice.projectTitle }),
      action: { label: t('Open Projects'), run: () => openSettings('projects', `[data-project="${CSS.escape(notice.project)}"] .project-proposals`) },
    };
  },
  'table-grant': (notice) => ({
    title: t('The assistant wants to write to the table {table}', { table: notice.table }),
    sentence: t('You decide this in the database settings.'),
    action: { label: t('Open Database'), run: () => openSettings('database', '[data-testid="assistant-tables"]') },
  }),
  'tile-run': ({ tile, connector, state }, { board, opens }) => {
    const { widget } = tile;
    const title = tileTitle(board, tile);
    const connectorId = board.widgets[widget]?.runsAt?.connectorId;
    return {
      title: state === 'changed' ? t('{tile} has changed. Allow it at home again?', { tile: title }) : t('Allow {tile} to run at home?', { tile: title }),
      sentence: t('It runs at your connector “{connector}”.', { connector }),
      action: {
        label: t('Look at it'),
        run: () =>
          connectorId
            ? opens((close) => <TileRunDialog connectorId={connectorId} connector={connector} tile={widget} title={title} onClose={close} />)
            : openSettings('connectors'),
      },
    };
  },
  'storage-over': () => ({
    title: t('Your space is full'),
    sentence: t('Jobs and scripts that write files wait until you free up some space.'),
    action: { label: t('Open Database'), run: () => openSettings('database', '[data-testid="allowance"]') },
  }),
};
