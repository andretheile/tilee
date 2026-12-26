// Puts the account where the page shows it: its entries in the settings, the First steps card's question about the look,
// and what signing in needs of the rest of the page.

import { useMemo, useSyncExternalStore, type ReactNode } from 'react';
import { client } from '../board-client.ts';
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
import { DEFAULT_CONVERSATION } from '../shared/index.ts';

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

FirstLook.fill(({ onDone }) => <ChooseLook client={client} onDone={onDone} />);

/** The conversation the first request goes to. */
const firstConversation = ({ noBuilder }: State) => (noBuilder ? 'assistant' : 'builder');

/** What does not change with the state. */
const DOES: Pick<Surroundings, 'downloadTiles' | 'loadWritten' | 'beginRequest'> = {
  downloadTiles: (from) => client.downloadTiles(from),
  loadWritten: () => void client.loadChat(firstConversation(client.getState())),
  beginRequest: () => {
    if (client.getState().noBuilder) client.askAssistant(client.keptChatText(DEFAULT_CONVERSATION) ?? '');
    else client.tellBuilder();
  },
};

/** Everything of a signed-in person's page, with what signing in and the account need of it. */
export function WithEntry({ state, children }: { state: State; children: ReactNode }) {
  const { board, chats } = state;
  // As it is, without a look that is only tried on it.
  const ownTheme = useSyncExternalStore(client.subscribe, () => client.getState().board?.theme ?? null);
  const written = chats[firstConversation(state)]?.messages.some((message) => message.role === 'user');
  const around = useMemo(
    (): Surroundings => ({
      ...DOES,
      appName: board?.appName ?? '',
      accounts: board?.mode === 'server',
      workspace: board?.workspace ?? null,
      ownTheme,
      hasWritten: written,
    }),
    [board, ownTheme, written],
  );
  return <SurroundingsProvider value={around}>{children}</SurroundingsProvider>;
}
