// The microphone's sound as it comes, in pieces of about 20 ms, from the thread where the browser has it
// to the page's (microphone.ts). A file of its own, as a browser wants it for this.

class Capture extends AudioWorkletProcessor {
  #piece = new Float32Array(1024);
  #filled = 0;

  process([input]) {
    const samples = input[0];
    if (!samples) return true;
    this.#piece.set(samples, this.#filled);
    this.#filled += samples.length;
    if (this.#filled >= this.#piece.length) {
      this.port.postMessage(this.#piece, [this.#piece.buffer]);
      this.#piece = new Float32Array(1024);
      this.#filled = 0;
    }
    return true;
  }
}

registerProcessor('capture', Capture);
