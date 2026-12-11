// Makes the iPhone app's two notification sounds as 16-bit mono WAV files, from the same recipes the web app plays
// (public/app.js: clink() and the "ready" notes), so a guest hears the same thing in the app and on the lock screen:
//   making.wav  "Your bartender has your order": two glasses touching.
//   ready.wav   "Your drinks are ready": a rising four-note bell, twice.
// Apple plays a missing sound as the default one, so the server can name these before an app build carries them.
// Usage: node scripts/notification-sounds.mjs [output directory, default ios-app/ios/App/App]
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const rate = 44100;

function render(seconds, voices) {
  const samples = new Float64Array(Math.ceil(seconds * rate));
  for (const { at, frequency, level, decay, attack = 0.004 } of voices) {
    const from = Math.floor(at * rate);
    for (let index = from; index < samples.length; index += 1) {
      const t = (index - from) / rate;
      const envelope = t < attack ? t / attack : Math.exp(-(t - attack) / decay);
      if (envelope < 1e-4 && t > attack) break;
      samples[index] += level * envelope * Math.sin(2 * Math.PI * frequency * t);
    }
  }
  const peak = Math.max(...samples.map(Math.abs)) || 1;
  return samples.map((value) => value / peak * 0.85);
}

function wav(samples) {
  const data = Buffer.alloc(samples.length * 2);
  samples.forEach((value, index) => data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, value)) * 32767), index * 2));
  const header = Buffer.alloc(44);
  header.write('RIFF', 0); header.writeUInt32LE(36 + data.length, 4); header.write('WAVE', 8);
  header.write('fmt ', 12); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24); header.writeUInt32LE(rate * 2, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
  header.write('data', 36); header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

// The clink: bright, inharmonic partials that ring and fade, then a softer, slightly detuned second touch.
const partials = [[2489, 0.2, 0.75], [3605, 0.14, 0.55], [5274, 0.09, 0.38], [6965, 0.05, 0.24]];
const touch = (at, scale, detune) => partials.map(([frequency, level, decay]) => ({ at, frequency: frequency * detune, level: level * scale, decay: decay / 9 }));
const making = render(0.9, [...touch(0, 1, 1), ...touch(0.075, 0.5, 1.012)]);

// Ready: G5 B5 D6 G6, played twice, each note a bell with a quieter octave above it.
const bell = (at, frequency) => [{ at, frequency, level: 0.3, decay: 0.32 }, { at, frequency: frequency * 2, level: 0.08, decay: 0.18 }];
const notes = [784, 988, 1175, 1568];
const ready = render(1.9, [0, 0.7].flatMap((start) => notes.flatMap((frequency, index) => bell(start + index * 0.09, frequency))));

const directory = process.argv[2] ?? 'ios-app/ios/App/App';
await writeFile(join(directory, 'making.wav'), wav(making));
await writeFile(join(directory, 'ready.wav'), wav(ready));
console.log(`Wrote making.wav and ready.wav to ${directory}`);
