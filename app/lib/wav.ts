/** The one audio format voice comments send: 16 kHz mono 16-bit WAV, so its size is its exact duration. */
export const WAV_RATE = 16_000;
export const WAV_HEADER_BYTES = 44;

function header(dataBytes: number): Uint8Array {
  const bytes = new Uint8Array(WAV_HEADER_BYTES);
  const view = new DataView(bytes.buffer);
  const ascii = (at: number, text: string) => bytes.set([...text].map(c => c.charCodeAt(0)), at);
  ascii(0, "RIFF");
  view.setUint32(4, WAV_HEADER_BYTES - 8 + dataBytes, true);
  ascii(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, WAV_RATE, true);
  view.setUint32(28, WAV_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  ascii(36, "data");
  view.setUint32(40, dataBytes, true);
  return bytes;
}

export function encodeWav(samples: Float32Array): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(WAV_HEADER_BYTES + samples.length * 2);
  bytes.set(header(samples.length * 2));
  const view = new DataView(bytes.buffer);
  samples.forEach((sample, i) => view.setInt16(WAV_HEADER_BYTES + i * 2, Math.max(-1, Math.min(1, sample)) * 32_767, true));
  return bytes;
}

/** True only for what encodeWav writes, so a small file can't claim hours of compressed audio. */
export function isVoiceWav(bytes: Uint8Array): boolean {
  if (bytes.length <= WAV_HEADER_BYTES || bytes.length % 2) return false;
  return header(bytes.length - WAV_HEADER_BYTES).every((byte, i) => byte === bytes[i]);
}
