// What a browser needs for a conversation by voice: a sound for its microphone that the page takes for
// somebody speaking, and a voice of the device that keeps what it is given to read. What the server
// understands is e2e/api/support/speech-service.ts.

import fs from 'node:fs';
import type { BrowserContext, Page } from '@playwright/test';

const RATE = 16_000;

/** Writes a WAV file in which somebody hums from `from` to `to` seconds, and is quiet for a minute after. */
export function writeHum(file: string, from: number, to: number): string {
  const samples = new Int16Array(60 * RATE);
  for (let i = from * RATE; i < to * RATE; i++) samples[i] = 6000 * (Math.sin((2 * Math.PI * 320 * i) / RATE) + 0.5 * Math.sin((2 * Math.PI * 960 * i) / RATE));
  const head = Buffer.alloc(44);
  head.write('RIFF', 0);
  head.writeUInt32LE(36 + samples.byteLength, 4);
  head.write('WAVEfmt ', 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(RATE, 24);
  head.writeUInt32LE(RATE * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write('data', 36);
  head.writeUInt32LE(samples.byteLength, 40);
  fs.writeFileSync(file, Buffer.concat([head, Buffer.from(samples.buffer)]));
  return file;
}

/** The switches with which Chromium takes a file for its microphone, and asks nobody. */
export const microphoneFrom = (file: string): string[] => ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${file}%noloop`];

/** Gives the pages of `on` a voice of the device, for this language, which reads a sentence in 0.1 seconds. */
export async function hasVoice(on: BrowserContext | Page, lang = 'en-US'): Promise<void> {
  await on.addInitScript((lang) => {
    const read: string[] = [];
    const voice = { name: 'Test', lang, localService: true, default: true, voiceURI: 'test' };
    let end: (() => void) | null = null;
    class Utterance {
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      readonly text: string;
      constructor(text: string) {
        this.text = text;
      }
    }
    const speechSynthesis = {
      speaking: false,
      getVoices: () => [voice],
      addEventListener: () => {},
      removeEventListener: () => {},
      speak(words: Utterance) {
        if (words.text) read.push(words.text);
        this.speaking = true;
        end = () => {
          end = null;
          this.speaking = false;
          words.onend?.();
        };
        setTimeout(() => end?.(), (window as { holdsVoice?: boolean }).holdsVoice ? 60_000 : 100);
      },
      cancel: () => end?.(),
    };
    Object.assign(window, { SpeechSynthesisUtterance: Utterance, readAloud: read });
    Object.defineProperty(window, 'speechSynthesis', { value: speechSynthesis });
  }, lang);
}

/** What the device read aloud so far, sentence by sentence. */
export const readAloud = (page: Page): Promise<string[]> => page.evaluate(() => [...(window as unknown as { readAloud: string[] }).readAloud]);
