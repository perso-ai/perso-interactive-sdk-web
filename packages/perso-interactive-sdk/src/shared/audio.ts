import { TTSDecodeError } from './error';
import { parseWav, encodeWav } from './wav-utils';
import { resampleAudio, TTS_TARGET_SAMPLE_RATE } from './audio-resampler';

/**
 * Decodes Base64-encoded TTS audio and optionally resamples it to the
 * target sample rate used by the SDK.
 *
 * @param audio Base64-encoded audio from the TTS API, or the already-decoded bytes.
 * @param resample Whether to resample to the SDK target rate (default: true).
 * @returns Decoded (and optionally resampled) audio as a Blob.
 * @throws TTSDecodeError When a Base64 string is invalid.
 */
export async function decodeTTSAudio(
	audio: string | ArrayBuffer,
	resample: boolean = true
): Promise<Blob> {
	const arrayBuffer = typeof audio === 'string' ? base64ToArrayBuffer(audio) : audio;
	const mimeType = detectAudioMimeType(arrayBuffer);

	if (!resample) {
		return new Blob([arrayBuffer], { type: mimeType });
	}

	try {
		const audioData = await decodeAndResample(arrayBuffer, mimeType, TTS_TARGET_SAMPLE_RATE);
		const wavBuffer = encodeWav(audioData.samples, TTS_TARGET_SAMPLE_RATE, 1);
		return new Blob([wavBuffer], { type: 'audio/wav' });
	} catch {
		return new Blob([arrayBuffer], { type: mimeType });
	}
}

/**
 * Decodes Base64-encoded audio into its raw bytes.
 *
 * @param base64 Base64-encoded audio data.
 * @returns The decoded bytes.
 * @throws TTSDecodeError When the Base64 data is invalid.
 */
export function base64ToArrayBuffer(base64: string): ArrayBuffer {
	try {
		const byteChars = atob(base64);
		const bytes = new Uint8Array(byteChars.length);
		for (let i = 0; i < byteChars.length; i++) {
			bytes[i] = byteChars.charCodeAt(i);
		}
		return bytes.buffer as ArrayBuffer;
	} catch {
		throw new TTSDecodeError('Invalid Base64 audio data');
	}
}

/**
 * Decodes any supported audio container (WAV directly, everything else via
 * the browser's decoder) into mono Float32 PCM at the requested rate.
 *
 * @param input Audio bytes or a Blob holding them.
 * @param targetSampleRate Rate the returned samples must be at.
 * @returns Mono Float32 samples at `targetSampleRate`.
 */
export async function decodeAudioToPcm(
	input: Blob | ArrayBuffer,
	targetSampleRate: number
): Promise<Float32Array> {
	const arrayBuffer = input instanceof ArrayBuffer ? input : await blobToArrayBuffer(input);
	const mimeType = detectAudioMimeType(arrayBuffer);
	const { samples } = await decodeAndResample(arrayBuffer, mimeType, targetSampleRate);
	return samples;
}

export async function blobToArrayBuffer(blob: Blob): Promise<ArrayBuffer> {
	if (typeof blob.arrayBuffer === 'function') {
		return blob.arrayBuffer();
	}
	// Fallback for runtimes whose Blob predates arrayBuffer() (older browsers, jsdom).
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(reader.result as ArrayBuffer);
		reader.onerror = () => reject(reader.error ?? new Error('Failed to read audio blob'));
		reader.readAsArrayBuffer(blob);
	});
}

async function decodeAndResample(
	arrayBuffer: ArrayBuffer,
	mimeType: string,
	targetSampleRate: number
): Promise<{ samples: Float32Array; sampleRate: number }> {
	if (mimeType === 'audio/wav') {
		const wavInfo = parseWav(arrayBuffer);
		if (wavInfo.sampleRate === targetSampleRate) {
			return { samples: wavInfo.samples, sampleRate: wavInfo.sampleRate };
		}
		const resampled = await resampleAudio(
			wavInfo.samples,
			wavInfo.sampleRate,
			targetSampleRate,
			wavInfo.channels
		);
		return { samples: resampled, sampleRate: targetSampleRate };
	}

	const audioContext = new AudioContext({ sampleRate: targetSampleRate });
	try {
		const audioBuffer = await audioContext.decodeAudioData(arrayBuffer.slice(0));
		if (audioBuffer.sampleRate === targetSampleRate) {
			return { samples: audioBuffer.getChannelData(0), sampleRate: targetSampleRate };
		}
		const resampled = await resampleAudio(
			audioBuffer.getChannelData(0),
			audioBuffer.sampleRate,
			targetSampleRate,
			1
		);
		return { samples: resampled, sampleRate: targetSampleRate };
	} finally {
		await audioContext.close?.();
	}
}
function detectAudioMimeType(data: ArrayBuffer): string {
	const view = new Uint8Array(data);
	if (view.length >= 4) {
		const header = String.fromCharCode(view[0], view[1], view[2], view[3]);
		if (header === 'RIFF') return 'audio/wav';
		if (header.startsWith('ID3')) return 'audio/mpeg';
		if (view[0] === 0xff && (view[1] & 0xe0) === 0xe0) return 'audio/mpeg';
	}
	return 'audio/wav';
}
