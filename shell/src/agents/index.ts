// The person's AIs: connecting one, for how long each is there, whether it is kept from its own sign-in, and with which
// model and how much internet it runs. Every area may know them: which one answers, and what that one can do now.

export { agentOf, agents, chooseAgent, isOffered, models, resumeAgent, setModel } from './agents.ts';
export { AgentsPanel } from './AgentsPanel.tsx';
export { InternetHint, InternetSettings } from './Internet.tsx';
export { ModelSettings, ModelsHint } from './ModelSettings.tsx';
export { InstallButton, InstallStep } from './Program.tsx';
export { beginAtOnce, beginLogin, chooseForLater, closeLogin, hasEnded, runs, startLogin, useSignIn, signIn, whenConnected, type LoginView } from './sign-in.ts';
export { atText, availability, canRun, deadlines, STAY_LABELS, untilText, type Availability } from './availability.ts';
export { SignInDialog, STAY_NOTE } from './SignInDialog.tsx';
export { SignInProgress } from './SignInProgress.tsx';
export { whereNow, whoIsBefore, whoReads, whyAway } from './server-ai.ts';
export { SIGN_IN_TEXT } from './words.ts';
