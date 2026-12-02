import type { Perso } from './perso';

/**
 * Experimental server-side VAD, reached only through
 * `createSession({ experimental: { vad } })`. Not part of the public API.
 *
 * The microphone goes to the server over WebRTC; the server's VAD finds each
 * utterance and runs STT, LLM, TTS and lip-sync itself, so the SDK only relays
 * what the server reports. The server listens only if the session was created
 * with `extra_data: { vad: { enabled: true } }` in the `createSessionId` body.
 * The legacy `stt` reply does not apply here: in VAD mode the server sends
 * `auto-stt` and answers the utterance itself.
 */
export type VadEvent =
	| { type: 'speech-start' | 'speech-end' | 'interrupted' }
	| { type: 'transcript'; text: string }
	| { type: 'reply'; text: string }
	| { type: 'error'; stage: 'stt' | 'chat' };

export interface VadOptions {
	/** Only its audio tracks are sent. The caller owns it and stops its tracks when done. */
	microphone: MediaStream;
	onEvent?: (event: VadEvent) => void;
}

/**
 * Reads `experimental.vad`. Throws `TypeError` on a malformed `vad` value so
 * it fails at creation instead of silently leaving the session deaf; a
 * misspelled key is ignored like any other unknown `experimental` key.
 */
export function readVadOptions(experimental?: Record<string, unknown>): VadOptions | null {
	const vad = experimental?.vad;
	if (vad == null) return null;
	const { microphone, onEvent } = vad as Partial<Record<keyof VadOptions, unknown>>;
	if (typeof MediaStream === 'undefined' || !(microphone instanceof MediaStream)) {
		throw new TypeError('experimental.vad.microphone must be a MediaStream');
	}
	if (microphone.getAudioTracks().length === 0) {
		throw new TypeError('experimental.vad.microphone has no audio track');
	}
	if (onEvent !== undefined && typeof onEvent !== 'function') {
		throw new TypeError('experimental.vad.onEvent must be a function');
	}
	return { microphone, onEvent: onEvent as VadOptions['onEvent'] };
}

/** Relays the server's VAD control messages; the data channel's close ends it. */
export function listenVadEvents(perso: Perso, onEvent: (event: VadEvent) => void): void {
	perso.setMessageCallback<{ event: string }>('vad-event', (data) => {
		// A server may add event names; only the ones VadEvent describes go out.
		if (data.event === 'speech-start' || data.event === 'speech-end' || data.event === 'interrupted') {
			onEvent({ type: data.event });
		}
	});
	perso.setMessageCallback<{ text: string }>('auto-stt', (data) =>
		onEvent({ type: 'transcript', text: data.text })
	);
	perso.setMessageCallback<{ message: string }>('chat-response', (data) =>
		onEvent({ type: 'reply', text: data.message })
	);
	perso.setMessageCallback('chat-error', () => onEvent({ type: 'error', stage: 'chat' }));
	perso.setMessageCallback('stt-error', () => onEvent({ type: 'error', stage: 'stt' }));
}
