// What a test of speaking to Tilee needs: a stand-in for the service that turns speech into words
// (speech/server.py), a sound for the browser's microphone that the page takes for somebody speaking, and a
// voice of the device that keeps what it is given to read.

import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page } from '@playwright/test';

const RATE = 16_000;

export class SpeechStandIn {
  readonly #server: http.Server;
  /** What it understands next, one for each phrase; nothing when there is none left. */
  words: string[] = [];
  /** It answers that it is not ready. */
  isAway = false;
  /** How long each sound was that it got, in seconds. */
  readonly heard: number[] = [];

  private constructor() {
    this.#server = http.createServer((request, response) => {
      void request.toArray().then((parts) => {
        const says = (status: number, body: unknown) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
        if (this.isAway) return says(503, { error: { code: 'loading', message: 'the model is loading' } });
        if (request.method !== 'POST' || request.url !== '/v1/words') return says(404, { error: { code: 'not_found', message: '' } });
        this.heard.push(Buffer.concat(parts as Buffer[]).length / 2 / RATE);
        return says(200, { model: 'stand-in', text: this.words.shift() ?? '' });
      });
    });
  }

  static async start(): Promise<SpeechStandIn> {
    const service = new SpeechStandIn();
    await new Promise<void>((resolve) => service.#server.listen(0, '127.0.0.1', resolve));
    return service;
  }

  /** Its address, as the server's SPEECH_URL has it. */
  get address(): string {
    return `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`;
  }

  async close(): Promise<void> {
    this.#server.closeAllConnections();
    await new Promise((resolve) => this.#server.close(resolve));
  }
}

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
