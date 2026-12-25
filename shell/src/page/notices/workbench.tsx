// Projects, the database, and the scripts that run at home.

import { client } from '../../board-client.ts';
import { TileRunDialog } from '../../components/TileRun.tsx';
import { language, t } from '../../i18n/index.ts';
import { openSettings, tileTitle, type WordsOf } from './words.ts';

export const workbenchNotices: WordsOf<'project-request' | 'setting-proposal' | 'table-grant' | 'tile-run' | 'storage-over'> = {
  'project-request': (notice) => ({
    title: notice.change === 'add' ? t('A project waits for your yes: {name}', { name: notice.title }) : t('An update of {name} waits for your yes', { name: notice.title }),
    sentence: null,
    action: { label: t('Open Projects'), run: () => openSettings('projects') },
  }),
  'setting-proposal': (notice) => {
    const setting = (notice.label && (notice.label[language()] ?? notice.label.en)) || notice.setting;
    return {
      title: notice.by === 'builder' ? t('The builder suggests a value for “{setting}”', { setting }) : t('The assistant suggests a value for “{setting}”', { setting }),
      sentence: t('A setting of the project {project}. Nothing changes until you set it.', { project: notice.projectTitle }),
      action: { label: t('Open Projects'), run: () => openSettings('projects', `[data-project="${CSS.escape(notice.project)}"] .project-proposals`) },
    };
  },
  'table-grant': (notice) => ({
    title: t('The assistant asks to write to the table {table}', { table: notice.table }),
    sentence: t('Say yes or no in the database settings.'),
    action: { label: t('Open Database'), run: () => openSettings('database', '[data-testid="assistant-tables"]') },
  }),
  'tile-run': ({ tile, connector, state }, { board, opens }) => {
    const { widget } = tile;
    const title = tileTitle(board, tile);
    const connectorId = board.widgets[widget]?.runsAt?.connectorId;
    return {
      title: state === 'changed' ? t('{tile} changed: allow it at home again', { tile: title }) : t('{tile} waits for your yes to run at home', { tile: title }),
      sentence: t('It runs at your connector “{connector}”.', { connector }),
      action: {
        label: t('Look at it'),
        run: () =>
          connectorId
            ? opens((close) => <TileRunDialog client={client} connectorId={connectorId} connector={connector} widget={widget} title={title} onClose={close} />)
            : openSettings('connectors'),
      },
    };
  },
  'storage-over': () => ({
    title: t('Your space is full'),
    sentence: t('Scripts that write files and jobs wait until you make room.'),
    action: { label: t('Open Database'), run: () => openSettings('database', '[data-testid="allowance"]') },
  }),
};
