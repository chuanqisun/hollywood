import { describe, expect, it } from "vitest";
import { clampSample, createWavBlob, encodeWav, estimateWavByteSize, floatToInt16, mergeChannelChunks } from "./wav-encoder";

function readAscii(view: DataView, offset: number, length: number): string {
  let out = "";
  for (let i = 0; i < length; i += 1) {
    out += String.fromCharCode(view.getUint8(offset + i));
  }
  return out;
}

describe("wav-encoder", () => {
  it("writes valid RIFF/WAVE/fmt/data headers for 16-bit mono PCM", () => {
    const samples = new Float32Array([0, 0.5, -0.5, 1.0, -1.0]);
    const buffer = encodeWav([samples], 48000, 16);
    const view = new DataView(buffer);

    expect(buffer.byteLength).toBe(44 + 5 * 2);
    expect(readAscii(view, 0, 4)).toBe("RIFF");
    expect(view.getUint32(4, true)).toBe(36 + 10);
    expect(readAscii(view, 8, 4)).toBe("WAVE");
    expect(readAscii(view, 12, 4)).toBe("fmt ");
    expect(view.getUint32(16, true)).toBe(16);
    expect(view.getUint16(20, true)).toBe(1); // PCM integer
    expect(view.getUint16(22, true)).toBe(1); // mono
    expect(view.getUint32(24, true)).toBe(48000);
    expect(view.getUint32(28, true)).toBe(48000 * 2); // byteRate
    expect(view.getUint16(32, true)).toBe(2); // blockAlign
    expect(view.getUint16(34, true)).toBe(16); // bitsPerSample
    expect(readAscii(view, 36, 4)).toBe("data");
    expect(view.getUint32(40, true)).toBe(10);

    expect(view.getInt16(44, true)).toBe(0);
    expect(view.getInt16(46, true)).toBe(16384);
    expect(view.getInt16(48, true)).toBe(-16384);
    expect(view.getInt16(50, true)).toBe(32767);
    expect(view.getInt16(52, true)).toBe(-32768);
  });

  it("interleaves stereo channels accurately for 16-bit PCM", () => {
    const left = new Float32Array([1.0, -0.5, 0.25]);
    const right = new Float32Array([-1.0, 0.5, -0.25]);
    const buffer = encodeWav([left, right], 44100, 16);
    const view = new DataView(buffer);

    expect(buffer.byteLength).toBe(44 + 3 * 2 * 2);
    expect(view.getUint16(22, true)).toBe(2); // stereo
    expect(view.getUint32(28, true)).toBe(44100 * 4);
    expect(view.getUint16(32, true)).toBe(4);

    // Frame 0: L0, R0
    expect(view.getInt16(44, true)).toBe(32767);
    expect(view.getInt16(46, true)).toBe(-32768);
    // Frame 1: L1, R1
    expect(view.getInt16(48, true)).toBe(-16384);
    expect(view.getInt16(50, true)).toBe(16384);
    // Frame 2: L2, R2
    expect(view.getInt16(52, true)).toBe(8192);
    expect(view.getInt16(54, true)).toBe(-8192);
  });

  it("writes valid IEEE float 32-bit stereo PCM headers and interleaved floats", () => {
    const left = new Float32Array([0.25, -0.75]);
    const right = new Float32Array([-0.5, 1.5]); // 1.5 should clamp to 1.0
    const buffer = encodeWav([left, right], 96000, 32);
    const view = new DataView(buffer);

    expect(buffer.byteLength).toBe(44 + 2 * 2 * 4);
    expect(view.getUint16(20, true)).toBe(3); // IEEE float
    expect(view.getUint16(22, true)).toBe(2);
    expect(view.getUint32(24, true)).toBe(96000);
    expect(view.getUint32(28, true)).toBe(96000 * 8);
    expect(view.getUint16(32, true)).toBe(8);
    expect(view.getUint16(34, true)).toBe(32);

    expect(view.getFloat32(44, true)).toBeCloseTo(0.25, 6);
    expect(view.getFloat32(48, true)).toBeCloseTo(-0.5, 6);
    expect(view.getFloat32(52, true)).toBeCloseTo(-0.75, 6);
    expect(view.getFloat32(56, true)).toBeCloseTo(1.0, 6);
  });

  it("clamps out-of-range and non-finite samples safely", () => {
    expect(clampSample(2.5)).toBe(1);
    expect(clampSample(-3.1)).toBe(-1);
    expect(clampSample(Number.NaN)).toBe(0);
    expect(clampSample(Number.POSITIVE_INFINITY)).toBe(0);
    expect(clampSample(Number.NEGATIVE_INFINITY)).toBe(0);

    expect(floatToInt16(1.8)).toBe(32767);
    expect(floatToInt16(-1.8)).toBe(-32768);
    expect(floatToInt16(Number.NaN)).toBe(0);
  });

  it("merges multi-chunk channel arrays cleanly", () => {
    const chunks = [
      [new Float32Array([0.1, 0.2]), new Float32Array([-0.1, -0.2])],
      [new Float32Array([0.3, 0.4, 0.5]), new Float32Array([-0.3, -0.4, -0.5])],
    ];
    const merged = mergeChannelChunks(chunks, 2);

    expect(merged).toHaveLength(2);
    expect(Array.from(merged[0]).map((v) => Number(v.toFixed(2)))).toEqual([0.1, 0.2, 0.3, 0.4, 0.5]);
    expect(Array.from(merged[1]).map((v) => Number(v.toFixed(2)))).toEqual([-0.1, -0.2, -0.3, -0.4, -0.5]);
  });

  it("creates an audio/wav Blob with matching estimated size", () => {
    const blob = createWavBlob([new Float32Array(100), new Float32Array(100)], 48000, 16);
    expect(blob.type).toBe("audio/wav");
    expect(blob.size).toBe(estimateWavByteSize(100, 2, 16));
  });

  it("throws on empty channels or invalid sampleRate", () => {
    expect(() => encodeWav([], 48000, 16)).toThrow(RangeError);
    expect(() => encodeWav([new Float32Array(4)], 0, 16)).toThrow(RangeError);
    expect(() => encodeWav([new Float32Array(4)], -44100, 32)).toThrow(RangeError);
  });
});
