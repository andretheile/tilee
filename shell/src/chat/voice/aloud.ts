// Reading an answer aloud with a voice of the device itself. A voice that a vendor speaks on its servers
// is left out, because the answer would go there; a device without one of its own reads nothing aloud.

import { spokenText } from './spoken-text.ts';
import { languageOf, voiceFor, type SpokenLanguage } from './voices.ts';

const speech = (): SpeechSynthesis | null => (typeof speechSynthesis === 'undefined' ? null : speechSynthesis);

const voices = () => (speech()?.getVoices() ?? []).filter((voice) => voice.localService);

/** Whether this device has a voice of its own, as far as the browser knows by now. */
export const canSpeak = (): boolean => voices().length > 0;

/** Tells when the browser has learned of voices; some do only after the page was loaded. */
export function onVoices(changed: () => void): () => void {
  speech()?.addEventListener?.('voiceschanged', changed);
  return () => speech()?.removeEventListener?.('voiceschanged', changed);
}

/** Says nothing, as an answer to a press: a phone lets a page speak later only when it spoke in one. */
export function primeSpeech(): void {
  speech()?.speak(new SpeechSynthesisUtterance(''));
}

export interface Speaking {
  /** When it was read, or stopped. */
  done: Promise<void>;
  stop(): void;
}

/** Reads an answer aloud, in its own language; null when this device has no voice for that. */
export function readAloud(markdown: string, pageLanguage: SpokenLanguage): Speaking | null {
  const sentences = spokenText(markdown);
  const language = languageOf(sentences.join(' '), pageLanguage);
  const voice = voiceFor(language, voices(), navigator.languages ?? []);
  if (!voice) return null;
  let stopped = false;
  let next = () => {};
  const say = (sentence: string) =>
    new Promise<void>((resolve) => {
      const words = new SpeechSynthesisUtterance(sentence);
      words.voice = voice;
      words.lang = voice.lang;
      // Some browsers now and then forget to say that they are done.
      const late = setTimeout(resolve, 8000 + sentence.length * 150);
      next = () => {
        clearTimeout(late);
        resolve();
      };
      words.onend = next;
      words.onerror = next;
      speech()?.speak(words);
    });
  const read = async () => {
    // Only when there is something to end: a voice that is told to be quiet may miss what comes right after.
    if (speech()?.speaking) speech()?.cancel();
    for (const sentence of sentences) {
      if (stopped) return;
      await say(sentence);
    }
  };
  return {
    done: read(),
    stop() {
      stopped = true;
      speech()?.cancel();
      next();
    },
  };
}
