// Signing in and the account: every way in, the person's settings of their account, what administrators do with the
// accounts, the first visit, and the apps that may use the board. Every area may know who is signed in.

export { account, chooseLanguage, followAccount, identities, session, setTimezone, useAccount, type Session } from './account.ts';
export { requestWorkspace } from './own-workspace.ts';
export { confirmationFor, usePasswordAgain } from './password-again.tsx';
export { signOut } from './session.ts';
export { SurroundingsProvider, type Surroundings } from './surroundings.ts';

// Without a session.
export { AuthLayout } from './signing-in/AuthLayout.tsx';
export { chosenTile, forgetChosenTile, keepChosenTile } from './signing-in/chosen-tile.ts';
export { ForgotPage } from './signing-in/Forgot.tsx';
export { FrontPage } from './signing-in/FrontPage.tsx';
export { InvitePage, ResetPage } from './signing-in/links.tsx';
export { noBoardLeft } from './mail-words.ts';
export { signinFailureText, useSigninFailure } from './signing-in/providers.tsx';
export { SignInPage } from './signing-in/SignInPage.tsx';
export { SignupPage } from './signing-in/Signup.tsx';
export { takeWayBack } from './signing-in/way-back.ts';

// On the board's pages.
export { AccountMenu } from './AccountMenu.tsx';
export { ActingBanner } from './ActingBanner.tsx';
export { PasskeyNotice } from './PasskeyNotice.tsx';
export { TermsDialog } from './TermsDialog.tsx';

// The first visit.
export { followFirstVisit, firstVisit, welcome } from './first-visit/visit.ts';
export { goToFirstSteps, showFirstSteps, useFirstSteps, useFirstStepsAsked, type FirstStepsCard, type FirstStepsPart } from './first-visit/card.ts';
export { opensChat } from './first-visit/first-request.ts';
export { FirstLook, FirstSteps, FirstTiles } from './first-visit/FirstSteps.tsx';
export { WelcomePage } from './first-visit/Welcome.tsx';
export { useWorkspaceBeingMade } from './first-visit/workspace-step.ts';

// The settings' entries.
export { AccountsSettings } from './admin/Accounts.tsx';
export { retryWorkspace } from './admin/retry-workspace.ts';
export { AddressPanel } from './settings/Address.tsx';
export { AppsSettings } from './apps/Apps.tsx';
export { DeleteAccount } from './settings/DeleteAccount.tsx';
export { ExportHint, ExportSettings } from './settings/Export.tsx';
export { LanguageChoice } from './settings/Language.tsx';
export { NameSettings } from './settings/Name.tsx';
export { NewAccountsSettings } from './admin/NewAccounts.tsx';
export { PageAccountsPanel } from './settings/PageAccounts.tsx';
export { PasswordSettings } from './settings/Password.tsx';
export { PasskeysSettings } from './settings/Passkeys.tsx';
export { ServerAiSettings } from './admin/ServerAi.tsx';
export { SignInsSettings } from './settings/SignIns.tsx';
export { SignOutPanel } from './settings/SignOut.tsx';
export { TimezonePanel } from './settings/Timezone.tsx';

// An app's request for access.
export { AUTHORIZE_ROUTE, keepAuthorization, resumeAuthorization, waitingAuthorization } from './apps/authorization.ts';
export { AuthorizePage } from './apps/Authorize.tsx';
