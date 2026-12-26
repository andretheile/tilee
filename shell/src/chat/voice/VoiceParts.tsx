// Voice in a chat's composer: the microphone beside the field, and above the field how a conversation by
// voice stands, whether answers are read aloud, and its end.

import { t } from '../../i18n/index.ts';
import type { TalkState } from './talk.ts';
import type { VoiceInChat } from './use-voice.ts';
import { CloseIcon, MicrophoneIcon, SpeakerIcon } from '../../components/icons.tsx';

function stateText(state: TalkState, sendsItself: boolean): string {
  switch (state) {
    case 'opening':
      return t('Opening the microphone…');
    case 'listening':
      return sendsItself ? t('Listening. A pause sends it.') : t('Listening');
    case 'writing':
      return t('Writing it down…');
    case 'sending':
      return t('Sending…');
    case 'waiting':
      return t('Waiting for the answer');
    case 'reading':
      return t('Reading aloud');
    default:
      return t('Paused');
  }
}

export function MicrophoneButton({ voice, disabled }: { voice: VoiceInChat; disabled: boolean }) {
  const { state } = voice.now;
  const isOpen = state === 'opening' || state === 'listening';
  const label = isOpen ? t('Stop listening') : t('Speak');
  return (
    <button
      type="button"
      className="chat-mic"
      ref={voice.button}
      aria-label={label}
      title={label}
      data-open={isOpen ? '' : undefined}
      disabled={disabled && !isOpen}
      // The field keeps the focus where it has it, and a phone's keyboard stays as it is.
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => voice.press()}
    >
      <MicrophoneIcon size={16} />
    </button>
  );
}

export function VoiceLine({ voice }: { voice: VoiceInChat }) {
  const { state, sendsItself } = voice.now;
  return (
    <div className="chat-voice" data-state={state} data-testid="chat-voice">
      <p role="status">{stateText(state, sendsItself)}</p>
      {voice.canRead && (
        <button type="button" className="icon-button" aria-label={t('Read answers aloud')} title={t('Read answers aloud')} aria-pressed={voice.aloud} onClick={() => voice.setAloud(!voice.aloud)}>
          <SpeakerIcon size={16} off={!voice.aloud} />
        </button>
      )}
      <button type="button" className="icon-button" aria-label={t('Stop talking')} title={t('Stop talking')} onClick={() => voice.end()}>
        <CloseIcon size={14} />
      </button>
    </div>
  );
}
