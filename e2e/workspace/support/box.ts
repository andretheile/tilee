// The box at a person's home that runs the scripts of some of their tiles: the runner as a connector, in a container
// of its own that Docker starts again whenever it ends (compose.connector.yaml).

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { waitFor } from './wait.ts';
import type { World } from '../../api/support/world.ts';
import { newPlace } from './container.ts';
import type { OutThere } from './out-there.ts';
import type { Running } from './workspace.ts';

export class Box {
  readonly #starts: Running[] = [];
  #isOff = false;
  #going: Promise<void> = Promise.resolve();
  /** The exit code of every start that is over. */
  readonly ends: (number | null)[] = [];

  /** One that its person has just set up with this token. `home` is what it finds there, as `Setting` has it. */
  static async turnOn(world: World, token: string, home: Record<string, number> = {}, outThere?: OutThere): Promise<Box> {
    const [box, start] = [new Box(), await newPlace()];
    on.push(box);
    box.#going = box.#keepOn(() => start({ hub: `http://localhost:${world.env.PORT}`, token, more: {}, home, outThere }));
    await Promise.race([waitFor(() => box.#starts.length > 0, 20_000), box.#going]);
    return box;
  }

  async #keepOn(start: () => Promise<Running>): Promise<void> {
    while (!this.#isOff) {
      const running = await start();
      this.#starts.push(running);
      if (this.#isOff) await running.stop();
      this.ends.push(await running.ended);
    }
  }

  /** Waits until it was started again so many times. */
  async startsAgain(times: number): Promise<void> {
    await waitFor(() => this.#starts.length > times, 20_000).catch(() => {
      throw new Error(`it was not started again:\n${this.log.join('\n')}`);
    });
  }

  /** Every line that it logged since it was turned on. */
  get log(): string[] {
    return this.#starts.flatMap(({ log }) => log);
  }

  /** The lines of one event. */
  logged(event: string): string[] {
    return this.log.filter((line) => line.split(' ').includes(event));
  }

  /** Runs a shell script in it as root, who sees everything of it. */
  asRoot(script: string): Promise<string> {
    return this.#starts.at(-1)!.asRoot(script);
  }

  async turnOff(): Promise<void> {
    this.#isOff = true;
    if (this.#starts.length > this.ends.length) await this.#starts.at(-1)!.stop();
    await this.#going;
  }
}

const on: Box[] = [];

/** Turns off every box that a test left on. */
export async function closeBoxes(): Promise<void> {
  await Promise.all(on.splice(0).map((box) => box.turnOff()));
  for (const device of devices.splice(0)) device.close();
}

const devices: http.Server[] = [];

/** Something at home that answers with this, such as a lamp; its port on this machine. */
export async function device(says: string): Promise<number> {
  const server = http.createServer((_, answer) => answer.end(says));
  devices.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as AddressInfo).port;
}
