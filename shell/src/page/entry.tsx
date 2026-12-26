// Puts the account where the page shows it: its entries in the settings, the First steps card's question about the look,
// and what signing in needs of the rest of the page.

import { useMemo, type ReactNode } from 'react';
import { board as ownBoard, shownBoard } from '../board/index.ts';
import { ChooseLook, useThemeOnItsWay } from '../look/index.ts';
import { settingsSections } from '../settings/index.ts';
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
import { waitsForWake } from '../parts/edits.ts';
import type { BoardResponse } from '../server/index.ts';
import type { ThemeFile } from '../shared/index.ts';
import { useWorkspace } from '../workspace/index.ts';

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
  const board = shownBoard.use();
  const waiting = waitsForWake(useThemeOnItsWay(), useWorkspace());
  return own && board && <ChooseLook own={own as ThemeFile} shown={board.theme} waiting={waiting} onDone={onDone} />;
});

/** Everything of a signed-in person's page, with what signing in and the account need of it. */
export function WithEntry({ board: { appName, mode }, children }: { board: BoardResponse; children: ReactNode }) {
  // As it is, without a look that is only tried on it.
  const ownTheme = ownBoard.use()?.theme ?? null;
  const around = useMemo((): Surroundings => ({ appName, accounts: mode === 'server', ownTheme }), [appName, mode, ownTheme]);
  return <SurroundingsProvider value={around}>{children}</SurroundingsProvider>;
}
