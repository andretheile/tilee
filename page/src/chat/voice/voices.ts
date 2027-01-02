// Which of a device's voices reads an answer aloud, and in which language.

export type SpokenLanguage = 'de' | 'en';

/** Words that are frequent in one language and none in the other. */
const FREQUENT: Record<SpokenLanguage, RegExp> = {
  de: /[äöüß]|(?<!\p{L})(?:der|die|das|und|ist|nicht|ich|du|dir|dein|deine|auf|für|mit|ein|eine|einen|zu|den|dem|noch|heute|morgen|habe|hast|wird|sind|kein|keine|wenn|auch|von|im|es)(?!\p{L})/giu,
  en: /(?<!\p{L})(?:the|and|is|not|you|your|of|to|for|with|on|are|it|this|that|have|has|will|today|tomorrow|there|what|from|if|be|can|my|at|a)(?!\p{L})/giu,
};

/** The language of a text: the one more of whose frequent words are in it, and the page's when neither has more. */
export function languageOf(text: string, page: SpokenLanguage): SpokenLanguage {
  const count = (language: SpokenLanguage) => text.match(FREQUENT[language])?.length ?? 0;
  const [de, en] = [count('de'), count('en')];
  return de === en ? page : de > en ? 'de' : 'en';
}

/** Voices for fun, and those that are no person's: what a Mac and an iPhone have beside the others. */
const ODD =
  /^(?:Albert|Bad News|Bahh|Bells|Boing|Bubbles|Cellos|Eddy|Flo|Fred|Good News|Grandma|Grandpa|Jester|Junior|Kathy|Organ|Ralph|Reed|Rocko|Sandy|Shelley|Superstar|Trinoids|Whisper|Wobble|Zarvox)\b/;

type Voice = Pick<SpeechSynthesisVoice, 'name' | 'lang' | 'default' | 'voiceURI'>;

/** The best voice for a language: one that sounds like a person, in the way of speaking of the person's own country. */
export function voiceFor<V extends Voice>(language: SpokenLanguage, voices: readonly V[], preferred: readonly string[]): V | null {
  const tag = (lang: string) => lang.replace('_', '-').toLowerCase();
  const country = preferred.map(tag).find((lang) => lang.startsWith(`${language}-`)) ?? (language === 'de' ? 'de-de' : 'en-us');
  const worth = ({ name, lang, voiceURI, default: isDefault }: V) => {
    const quality = `${name} ${voiceURI}`;
    return (
      (ODD.test(name) || /eloquence/i.test(voiceURI) ? -100 : 0) +
      (/premium/i.test(quality) ? 30 : /enhanced|erweitert|natural|siri/i.test(quality) ? 20 : 0) +
      (tag(lang) === country ? 10 : 0) +
      (isDefault ? 1 : 0)
    );
  };
  const speaks = voices.filter(({ lang }) => tag(lang).split('-')[0] === language);
  return speaks.reduce<V | null>((best, voice) => (best === null || worth(voice) > worth(best) ? voice : best), null);
}
