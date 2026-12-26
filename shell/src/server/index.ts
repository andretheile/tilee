// The hub, for every part of the page. `ask` makes one call, `kept` has an answer that stays current by itself, `hear`
// tells one kind of live news, and `outcomeOf` how something ended that a workspace was asked to do. What lies behind them is
// nobody else's matter: waiting while the hub is away, trying again, the live stream and its gaps, and forgetting everything
// when the person is signed out.
//
// api.ts is written from the hub's routes.

export type * from './api.ts';
export { askSigninOptions, askSigninOptionsOnce, knownAppName, knownSigninOptions, subscribeSigninOptions, useOfSigninOptions, useSigninOptions } from './about.ts';
export { ask, askLeaving, askOnce, askWithBytes, type Answer } from './ask.ts';
export { endedRun, type ChatEvent } from './chat-event.ts';
export { kept, useKept, useLoaded, useOf, type Kept, type Seen } from './kept.ts';
export { outcomeOf, outcomeThere, type TriggerOutcome } from './outcomes.ts';
export { hear, onceUp, useHeard, whenFirstUp, whenMissed } from './stream.ts';
export { leaving, onceForgotten, signedIn, whenLeaving, whenSignedIn, whenSignedOut } from './session.ts';

// For whoever has the session (page/session.ts).
export { sendsBy, signedOut } from './session.ts';
export { closeStream, openStream, streamOpen, type StreamHolder } from './stream.ts';
