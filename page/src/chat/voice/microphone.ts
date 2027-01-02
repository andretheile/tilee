// The microphone of the device, open only while somebody is to speak: what it hears is cut into phrases
// here (phrases.ts), and only those go to the server.

import capture from './capture.js?url&no-inline';
import { Phrases, type Heard } from './phrases.ts';
import { Resampler } from './resample.ts';

/** Why nothing can be heard: not allowed, no microphone there, or another program has it. */
export class NoMicrophone extends Error {
  readonly why: 'blocked' | 'none' | 'taken';

  constructor(why: 'blocked' | 'none' | 'taken') {
    super(why);
    this.why = why;
  }
}

/** Whether a page here may ask for a microphone at all: only at https, or on one's own computer. */
export const canListen = (): boolean => typeof AudioWorkletNode !== 'undefined' && typeof navigator.mediaDevices?.getUserMedia === 'function';

export interface Microphone {
  /** Closes it, after what was being said was handed over as a phrase. */
  close(): void;
}

/** Opens the microphone; the browser asks the person the first time. `lost` is called when it goes away by itself. */
export async function openMicrophone(heard: Heard, lost: () => void): Promise<Microphone> {
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  } catch (error) {
    const name = error instanceof DOMException ? error.name : '';
    throw new NoMicrophone(name === 'NotFoundError' || name === 'OverconstrainedError' ? 'none' : name === 'NotReadableError' || name === 'AbortError' ? 'taken' : 'blocked');
  }
  const context = new AudioContext();
  const release = () => {
    for (const track of stream.getTracks()) track.stop();
    void context.close().catch(() => {});
  };
  try {
    await context.audioWorklet.addModule(capture);
    await context.resume();
  } catch (error) {
    release();
    throw error;
  }
  const phrases = new Phrases(heard);
  const resampler = new Resampler(context.sampleRate);
  // It gives out silence, and is connected all the same: not every browser runs what leads nowhere.
  const node = new AudioWorkletNode(context, 'capture');
  node.connect(context.destination);
  node.port.onmessage = ({ data }: MessageEvent<Float32Array>) => phrases.take(resampler.take(data));
  context.createMediaStreamSource(stream).connect(node);
  const close = () => {
    node.port.onmessage = null;
    for (const track of stream.getTracks()) track.onended = null;
    release();
    phrases.end();
  };
  for (const track of stream.getTracks()) {
    track.onended = () => {
      close();
      lost();
    };
  }
  return { close };
}
