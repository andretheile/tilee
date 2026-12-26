// Puts the account where the page shows it: its entries in the settings, the First steps card's question about the look,
// and what signing in needs of the rest of the page.

import { useMemo, useSyncExternalStore, type ReactNode } from 'react';
import { client, useShownState } from '../board-client.ts';
import { board as ownBoard } from '../board/index.ts';
import { ChooseLook } from '../components/ChooseLook.tsx';
import { settingsSections } from '../components/settings-entries.ts';
import {
  AccountEntry,
  AccountsSettings,
  AddressPanel,
  AppsSettings,
  FirstLook,
  LanguageChoice,
  NewAccountsSettings,
  PageAccountsPanel,
  PasskeysSettings,
  SignInsSettings,
  SignOutPanel,
  SurroundingsProvider,
  TimezonePanel,
  type Surroundings,
} from '../entry/index.ts';
import { useThemeOnItsWay } from '../look/index.ts';
import { waitsForWake } from '../parts/edits.ts';
import type { ThemeFile } from '../shared/index.ts';

type State = ReturnType<typeof client.getState>;

settingsSections.add({ entry: 'language', Content: LanguageChoice });
settingsSections.add({ entry: 'address', Content: AddressPanel });
settingsSections.add({ entry: 'timezone', Content: TimezonePanel });
settingsSections.add({ entry: 'passkeys', Content: PasskeysSettings });
settingsSections.add({ entry: 'sign-ins', Content: SignInsSettings });
settingsSections.add({ entry: 'account', Content: AccountEntry });
settingsSections.add({ entry: 'sign-out', Content: SignOutPanel });
settingsSections.add({ entry: 'apps', Content: AppsSettings });
settingsSections.add({ entry: 'page-accounts', Content: PageAccountsPanel });
settingsSections.add({ entry: 'accounts', Content: AccountsSettings });
settingsSections.add({ entry: 'new-accounts', Content: NewAccountsSettings });

FirstLook.fill(({ onDone }) => {
  const own = ownBoard.use()?.theme;
  const { board } = useShownState();
  const waiting = waitsForWake(useThemeOnItsWay(), board?.workspace);
  return own && board && <ChooseLook own={own as ThemeFile} shown={board.theme} waiting={waiting} onDone={onDone} />;
});

const downloadTiles: Surroundings['downloadTiles'] = (from) => client.downloadTiles(from);

/** Everything of a signed-in person's page, with what signing in and the account need of it. */
export function WithEntry({ state, children }: { state: State; children: ReactNode }) {
  const { board, noBuilder } = state;
  // As it is, without a look that is only tried on it.
  const ownTheme = useSyncExternalStore(client.subscribe, () => client.getState().board?.theme ?? null);
  const around = useMemo(
    (): Surroundings => ({
      appName: board?.appName ?? '',
      accounts: board?.mode === 'server',
      workspace: board?.workspace ?? null,
      ownTheme,
      noBuilder,
      downloadTiles,
    }),
    [board, ownTheme, noBuilder],
  );
  return <SurroundingsProvider value={around}>{children}</SurroundingsProvider>;
}
