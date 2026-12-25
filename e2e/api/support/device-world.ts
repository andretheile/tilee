// A server that sends notifications, and people's phones and computers. The push service between them is the stand-in's
// (push-stand-in.ts); a device keeps its keys as a browser does, and reads with them what the service has for it.

import { expect } from 'vitest';
import { decryptAsDevice, makeDevice, pushStandIn, type PushStandIn } from './push-stand-in.ts';
import type { DeviceAllowedResponse } from './types.ts';
import { waitFor } from './wait.ts';
import { createWorld, type Answer, type World, type WorldOptions } from './world.ts';

/** What browsers say of themselves. */
export const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 Mobile/15E148 Safari/604.1';
export const PIXEL = 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36';

/** A message as a browser reads it, and shows it without a word of the page. */
export interface Shown {
  web_push: number;
  notification: { title: string; body: string; navigate: string; lang: string; dir: string; silent: boolean };
  app_badge: string;
}

export class Device {
  /** Its entry in Settings, once somebody allowed it. */
  id = '';
  readonly endpoint: string;
  readonly keys: { p256dh: string; auth: string };
  readonly #push: PushStandIn;
  readonly #secret = makeDevice();
  readonly #path: string;

  constructor(push: PushStandIn, name: string) {
    this.#push = push;
    this.endpoint = push.endpoint(name);
    this.#path = new URL(this.endpoint).pathname;
    this.keys = { p256dh: this.#secret.p256dh, auth: this.#secret.auth };
  }

  /** The person allows it in Settings, in their browser there. */
  allowedBy(world: World, handle: string, userAgent = IPHONE): Promise<Answer<any>> {
    return world.api('POST', '/api/channels/device', { as: handle, headers: { 'user-agent': userAgent }, body: { endpoint: this.endpoint, keys: this.keys } });
  }

  /** What the push service says from now on when something comes for it; `null`: that it has it. */
  answers(how: number | { status: number; retryAfter: number } | null): void {
    if (how === null) this.#push.status.delete(this.#path);
    else this.#push.status.set(this.#path, how);
  }

  /** What came to the push service for it, whatever that said. */
  get came(): PushStandIn['pushed'] {
    return this.#push.pushed.filter(({ path }) => path === this.#path);
  }

  /** The same as it reads it. */
  get shown(): Shown[] {
    return this.came.map(({ body }) => JSON.parse(decryptAsDevice(body, this.#secret).toString()) as Shown);
  }

  /** Waits for this many messages; what each says, its title first. */
  async says(count: number): Promise<[title: string, body: string][]> {
    await waitFor(() => this.came.length >= count);
    return this.shown.map(({ notification: { title, body } }) => [title, body]);
  }
}

export type DeviceWorld<W extends World = World> = W & {
  push: PushStandIn;
  /** A new device, allowed by this person. */
  device(handle: string, userAgent?: string): Promise<Device>;
  /** One that nobody allowed yet. */
  newDevice(): Device;
};

/** `create`: what makes a server that has something else besides, such as a bot (telegram-world.ts). */
export async function createDeviceWorld<W extends World = World>({ env, ...options }: WorldOptions = {}, create = createWorld as (options: WorldOptions) => Promise<W>): Promise<DeviceWorld<W>> {
  const push = await pushStandIn();
  let world: W;
  try {
    world = await create({ ...options, reach: push.reach, env: { DEVICE_NOTIFICATIONS: 'on', ...env } });
  } catch (error) {
    await push.close();
    throw error;
  }
  const close = world.close.bind(world);
  let devices = 0;
  const newDevice = () => new Device(push, `device-${++devices}`);
  return Object.assign(world, {
    push,
    newDevice,
    async device(handle: string, userAgent?: string) {
      const device = newDevice();
      const { status, text, body } = await device.allowedBy(world, handle, userAgent);
      expect(status, text).toBe(201);
      device.id = (body as DeviceAllowedResponse).device.id;
      return device;
    },
    async close() {
      await close();
      await push.close();
    },
  });
}
