class VoiceCapture extends AudioWorkletProcessor {
  buffer = new ArrayBuffer(640);
  pcm = new DataView(this.buffer);
  frame = 0;
  sum = 0;
  count = 0;
  phase = 0;

  process(inputs) {
    for (const sample of inputs[0]?.[0] ?? []) {
      this.sum += sample;
      this.count++;
      this.phase += 16000;
      if (this.phase < sampleRate) continue;
      this.phase -= sampleRate;
      const value = Math.max(-1, Math.min(1, this.sum / this.count));
      this.pcm.setInt16(this.frame * 2, value * (value < 0 ? 32768 : 32767), true);
      this.sum = 0;
      this.count = 0;
      this.frame++;
      if (this.frame === 320) {
        this.port.postMessage(this.buffer, [this.buffer]);
        this.buffer = new ArrayBuffer(640);
        this.pcm = new DataView(this.buffer);
        this.frame = 0;
      }
    }
    return true;
  }
}

registerProcessor('voice-capture', VoiceCapture);
