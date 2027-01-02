// Talk emits utterances. Live emits consecutive one-second PCM blocks, including pauses.
const RATE = 16_000;
const FRAME = RATE / 50;
const PRE_ROLL = FRAME * 18;
const MAX_SAMPLES = RATE * 120;

class TalkCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.enabled = false;
    this.speaking = false;
    this.tail = 0;
    this.floor = 0.002;
    this.epoch = 0;
    this.window = new Int16Array(FRAME);
    this.before = new Int16Array(PRE_ROLL);
    this.samples = null;
    this.length = 0;
    this.meter = 0;
    this.reset();
    this.port.addEventListener('message', ({ data }) => {
      if (data.type === 'speaking') {
        if (this.speaking && !data.active) this.tail = 10;
        this.speaking = data.active;
      } else {
        this.reset();
        this.enabled = data.type === 'listen' && data.enabled;
        this.epoch = data.epoch;
        this.block = this.enabled && data.stream ? new Int16Array(RATE) : null;
        this.samples =
          this.enabled && !data.stream ? new Int16Array(MAX_SAMPLES) : null;
        this.used = 0;
      }
    });
    this.port.start();
  }

  reset() {
    this.samples?.fill(0, 0, this.length);
    this.before.fill(0);
    this.window.fill(0);
    this.offset = this.energy = this.position = this.lead = 0;
    this.length = this.voiced = this.quiet = this.pause = 0;
    this.reference = this.steady = 0;
    this.interrupted = false;
  }

  fail(reason) {
    this.enabled = false;
    this.reset();
    this.send({ type: 'error', reason });
    return false;
  }

  send(message, transfer = []) {
    this.port.postMessage({ ...message, epoch: this.epoch }, transfer);
  }

  // Look for a recurring waveform around 90–400 Hz only at a soft onset.
  // A fan or rising hiss can stay above the volume threshold for a long time.
  hasPitch() {
    for (let lag = 40; lag <= 180; lag += 4) {
      let pairs = 0;
      let energy = 0;
      for (let i = lag; i < FRAME; i += 2) {
        const x = this.window[i];
        const y = this.window[i - lag];
        pairs += x * y;
        energy += x * x + y * y;
      }
      if (2 * pairs > 0.55 * energy) return true;
    }
    return false;
  }

  analyze(rms) {
    const louder = this.speaking || this.tail > 0;
    const onset = louder ? 6 : 4;
    if (this.tail > 0) this.tail--;
    if (++this.meter === 5) {
      this.meter = 0;
      this.send({ type: 'level', rms });
    }
    // Learn steady room tone quickly at startup, slowly during held vowels.
    if (Math.abs(rms - this.reference) > this.reference * 0.15) {
      this.reference = rms;
      this.steady = 1;
    } else if (++this.steady >= (this.length ? 15 : onset) && rms < 0.05) {
      this.floor = rms;
    }
    const gate = Math.max(0.0055, this.floor * 1.75);
    if (!this.length) {
      this.before.set(this.window, this.position);
      this.position = (this.position + FRAME) % PRE_ROLL;
      this.lead = Math.min(this.lead + FRAME, PRE_ROLL);
      const threshold = louder ? Math.max(0.013, gate * 1.3) : gate;
      if (rms >= threshold) this.voiced++;
      else {
        this.voiced = Math.max(0, this.voiced - 2);
        if (!louder) this.floor += (Math.min(rms, 0.025) - this.floor) * 0.05;
      }
      if (this.voiced < onset) return;
      if (rms < 0.055 && !this.hasPitch()) {
        this.voiced -= 2;
        return;
      }
      this.interrupted = louder;
      if (this.samples) {
        const wrapped = this.lead - this.position;
        this.samples.set(this.before.subarray(PRE_ROLL - wrapped));
        this.samples.set(this.before.subarray(0, this.position), wrapped);
      }
      this.length = this.lead;
      this.send({ type: 'speech', interrupted: louder });
      return;
    }

    if (this.samples) {
      this.samples.set(this.window, this.length);
      this.length += FRAME;
      if (this.length >= MAX_SAMPLES) {
        this.fail('too_long');
        return;
      }
    }
    if (rms >= gate * 0.73) {
      this.voiced++;
      this.pause = Math.max(this.pause, this.quiet);
      this.quiet = 0;
      return;
    }
    this.quiet++;
    if (this.voiced < (this.interrupted ? 9 : 7)) {
      if (this.quiet >= 12) {
        this.send({ type: 'false-start' });
        this.reset();
      }
      return;
    }

    // Allow 600–960 ms for pauses and retain 160 ms of silence for transcription.
    const end = Math.min(
      48,
      Math.max(this.voiced < 20 ? 36 : 30, this.pause + 18),
    );
    if (this.quiet < end) return;
    if (this.block) {
      this.send({ type: 'quiet' });
      this.reset();
      return;
    }
    const samples = this.samples.slice(
      0,
      this.length - (this.quiet - 8) * FRAME,
    );
    this.send({ type: 'turn', interrupted: this.interrupted, samples }, [
      samples.buffer,
    ]);
    this.reset();
  }

  process(inputs, outputs) {
    for (const output of outputs) {
      for (const channel of output) channel.fill(0);
    }
    if (!this.enabled || !inputs[0]?.length) return true;
    const mono = inputs[0][0];
    if (inputs[0].length !== 1 || !(mono instanceof Float32Array))
      return this.fail('invalid_audio');
    for (let i = 0; i < mono.length; i++) {
      const raw = mono[i];
      if (!Number.isFinite(raw)) return this.fail('invalid_audio');
      const sample = Math.max(-1, Math.min(1, raw));
      this.window[this.offset++] = Math.round(
        sample * (sample < 0 ? 32768 : 32767),
      );
      this.energy += sample * sample;
      if (this.offset === FRAME) {
        if (this.block) {
          this.block.set(this.window, this.used);
          this.used += FRAME;
          if (this.used === RATE) {
            const samples = this.block;
            this.block = new Int16Array(RATE);
            this.used = 0;
            this.send({ type: 'frame', samples }, [samples.buffer]);
          }
        }
        this.analyze(Math.sqrt(this.energy / FRAME));
        this.offset = this.energy = 0;
        if (!this.enabled) return false;
      }
    }
    return true;
  }
}

registerProcessor('anima-talk-v1', TalkCapture);
