/**
 * ============================================================================
 * Example 2: TTS (Text-to-Speech) — Convert Text to Speech
 * ============================================================================
 *
 * TTS converts text into speech audio.
 * The converted audio is returned as a Blob, which can be played in the browser
 * or passed to STF (avatar lip-sync).
 *
 * Key methods:
 *   - session.processTTS(text) → Blob | undefined
 *   - session.processStreamingTTS(text) → StreamingTTSStream | undefined
 */

import {
	PcmStreamDecoder,
	TTSError,
	TTSNotStreamableError,
	TTS_ERROR_CODE,
	ApiError,
	type Session
} from 'perso-interactive-sdk-web/client';

// ─────────────────────────────────────────────────────────────────────────────
// Basic Usage: Convert text to speech and play in the browser
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Converts text to speech and plays it through an <audio> element.
 *
 * processTTS() internally performs the following:
 *   1. Removes emojis from the text (for TTS engine compatibility)
 *   2. Automatically appends a period if the sentence doesn't end with one
 *   3. Generates speech
 *   4. Returns the audio as a Blob. Its container depends on the voice:
 *      - streamable voice (no `output_format`, or `pcm`/`pcm_24000`): a WAV
 *        Blob (`audio/wav`)
 *      - any other voice: the requested container — `audio/mpeg` for `mp3*`
 *        (the default), WAV for `wav*`. `pcm*` arrives headerless (no sample
 *        rate), so that Blob is not playable as-is
 *      - `resample: true`: re-encoded as a 16 kHz mono WAV in either case.
 *        If that fails, a streamable voice reports the error and returns
 *        undefined; any other voice returns its audio as received
 *
 * @param session - The created Session object
 * @param text    - The text to convert to speech
 */
async function example_tts_basic(session: Session, text: string) {
	// ── 1) Text → Speech Conversion ─────────────────────────────────────

	// processTTS() returns an audio Blob: WAV on a streamable voice, MP3 on any
	// other (see step 4 above). It resolves undefined for empty or emoji-only
	// text, when the turn was interrupted by clearBuffer()/stopSession() or the
	// session is closed, and ALSO when synthesis failed: processTTS() never throws
	// for a failed request, the failure is reported through setErrorHandler()
	// (see the error handling example).
	const audioBlob = await session.processTTS(text);

	if (!audioBlob) {
		console.warn('TTS: no audio (empty text, an interrupted turn, or a failure reported to the error handler).');
		return;
	}

	// ── 2) Play Audio in the Browser ────────────────────────────────────

	// Convert the Blob to a URL and attach it to an <audio> element.
	const audioUrl = URL.createObjectURL(audioBlob);

	const audioElement = document.querySelector('audio') as HTMLAudioElement;
	audioElement.src = audioUrl;
	audioElement.play();

	// Prevent memory leaks: release the URL after playback completes.
	audioElement.addEventListener(
		'ended',
		() => {
			URL.revokeObjectURL(audioUrl);
		},
		{ once: true }
	);
}

// ─────────────────────────────────────────────────────────────────────────────
// Streaming TTS: Start playback on the first chunk
// ─────────────────────────────────────────────────────────────────────────────

/**
 * processStreamingTTS() resolves as soon as the stream is established and
 * hands back PCM chunks, so playback can begin before synthesis has finished.
 *
 * It requires a session created with a streamable voice: pick `tts_type` (the
 * entry's `name`) from the getTTSs() entries whose `streamable` is `true`, or
 * create it from a session template whose `tts_type.streamable` is `true`.
 * Every other case rejects with TTSNotStreamableError before any request goes
 * out — `false`, a null or missing field, a session created without TTS, or a
 * session that could not be read. A session without a streamable voice keeps
 * that setup for its lifetime, so no retry can make it stream.
 *
 * TTSNotStreamableError is usually a setup error: create the session with a
 * streamable voice. If the session could not be read, a later call may succeed.
 * processTTS() works on every voice but returns the whole clip at once, so it
 * does not replace a stream.
 *
 * The chunks cannot describe their own format: the bytes are little-endian 16-bit
 * PCM, the sample rate is not carried in the frames, and chunk boundaries split
 * samples. PcmStreamDecoder and stream.sampleRate cover all three — decoding a
 * chunk on its own turns speech into noise.
 */
async function example_tts_streaming(session: Session, text: string) {
	try {
		const stream = await session.processStreamingTTS(text);

		if (!stream) {
			// Either there was no speakable text, or the streaming connection could not
			// be opened — the latter is reported to setErrorHandler() as a TTSError.
			console.warn('TTS: no stream (empty text, or a connection failure reported to the error handler).');
			return;
		}

		const decoder = new PcmStreamDecoder();

		// A synthesis failure mid-stream (tts.error frame, socket closed) is
		// THROWN from this for-await loop as a TTSError AND reported to
		// setErrorHandler() — handle it in one place to avoid double-logging.
		// `await stream.cancel()` and `session.clearBuffer()` end the iteration
		// silently: no throw, nothing reported.
		for await (const chunk of stream) {
			const samples = decoder.decode(chunk); // Float32Array, [-1, 1]

			// Feed `samples` to playback at stream.sampleRate (24000 Hz, mono).
			// An empty result means the chunk only advanced a split sample.
			console.log(`${samples.length} samples at ${stream.sampleRate} Hz`);
		}

		// Abandoning a turn early? `await stream.cancel()` stops the iteration and
		// halts synthesis server-side where possible.
	} catch (error) {
		if (error instanceof TTSNotStreamableError) {
			// Usually a setup error: create the session with a tts_type whose
			// `streamable` is true.
			console.error(`TTS type ${error.ttsType ?? 'unknown'} cannot stream`);
		}

		// A TTSError thrown by the loop above lands here. It has already reached
		// setErrorHandler(), so log it there or here — not both.
		throw error;
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// Error Handling: Proper error handling when TTS fails
// ─────────────────────────────────────────────────────────────────────────────

/**
 * processTTS() never throws for a failed synthesis: a failure is reported
 * through setErrorHandler() — a TTSError, or a plain Error if resampling fails
 * on a streamable voice — and the call resolves `undefined`.
 * A try/catch around processTTS() therefore catches nothing useful.
 *
 * TTSError wraps an ApiError: a connection that will not open, or a protocol
 * error from the server (e.g. `bad_request` for text over the server's length
 * limit). Its `underlyingError.errorCode` is 0 (there is no HTTP status) and the
 * meaningful code is `error.code` — an open string; match the TTS_ERROR_CODE
 * members you handle and log the rest.
 *
 * Another class, TTSNotStreamableError, is THROWN by processStreamingTTS() (not
 * reported) when the session's voice cannot stream — see example_tts_streaming.
 */
async function example_tts_errorHandling(session: Session) {
	// ── 1) Register a global error handler ──────────────────────────────

	const removeErrorHandler = session.setErrorHandler((error: Error) => {
		if (!(error instanceof TTSError)) return;

		if (error.underlyingError instanceof ApiError) {
			// Request failed. Branch on the string code.
			switch (error.code) {
				case TTS_ERROR_CODE.CANCELLED:
					// A client-requested stop (barge-in) — not a failure.
					break;
				default:
					// A dropped or unopened connection lands here too: error.code is an
					// open string (e.g. 'ws_closed').
					console.error(
						`TTS request failed (code=${error.code}):`,
						error.underlyingError.detail
					);
			}
		}
	});

	// ── 2) Check the result — no try/catch needed ───────────────────────

	const audioBlob = await session.processTTS('Hello');
	if (audioBlob === undefined) {
		// Empty text, an interrupted turn (nothing reported), or a failure that was
		// already delivered to the handler above.
		console.warn('TTS produced no audio.');
		return;
	}
	console.log('TTS success! Audio size:', audioBlob.size, 'bytes');

	// Cleanup
	// removeErrorHandler();
}

// ─────────────────────────────────────────────────────────────────────────────
// Resample Option: 16 kHz mono WAV
// ─────────────────────────────────────────────────────────────────────────────

/**
 * By default processTTS() returns the audio as delivered (original sample rate).
 * With `resample: true` the audio is decoded and re-encoded as a 16 kHz mono WAV
 * (TTS_TARGET_SAMPLE_RATE), for consumers that need exactly that format — e.g.
 * an STT engine or an analysis pipeline expecting 16 kHz input.
 *
 * It is NOT needed for STF: processSTF() decodes any Blob and resamples it to
 * 24 kHz itself. Feeding it a 16 kHz clip only adds a lossy
 * downsample-then-upsample round trip — pass the default Blob instead.
 */
async function example_tts_noResample(session: Session) {
	// Default: original quality — fine for browser playback and for processSTF()
	const audioOriginal = await session.processTTS('High-quality speech playback');

	// resample: true — 16 kHz mono WAV, for consumers that require that format
	const audio16k = await session.processTTS('Sixteen kilohertz version', { resample: true });

	return { audioOriginal, audio16k };
}

// ─────────────────────────────────────────────────────────────────────────────
// Locale & Output Format
// ─────────────────────────────────────────────────────────────────────────────

/**
 * processTTS() accepts optional `locale` and `output_format` options:
 *   - `pcm` / `pcm_24000`, or no output_format, on a streamable voice
 *       -> a WAV Blob
 *   - any format on any other voice (MP3 when none is given)
 *       -> that format, returned as-is
 *   - `mp3*` / `wav*` / `pcm_44100` on a streamable voice
 *       -> a TTSError (`bad_request`)
 *   On a non-streamable voice `pcm*` is headerless and not playable as-is —
 *   prefer `wav*` / `mp3*` there.
 *
 * The format requests below assume a session created with a voice that is NOT
 * streamable. On a streamable voice, omit output_format instead.
 */
async function example_tts_localeAndFormat(session: Session) {
	// Override the voice locale (e.g. 'ko', 'en')
	const koreanAudio = await session.processTTS('안녕하세요, 만나서 반갑습니다.', { locale: 'ko' });

	// Ask for MP3: Blob type 'audio/mpeg'
	const mp3Audio = await session.processTTS('Hello, how are you?', { output_format: 'mp3' });

	// WAV at 24 kHz: Blob type 'audio/wav'
	const wavAudio = await session.processTTS('Hello, how are you?', { output_format: 'wav_24000' });

	return { koreanAudio, mp3Audio, wavAudio };
}

export {
	example_tts_basic,
	example_tts_streaming,
	example_tts_errorHandling,
	example_tts_noResample,
	example_tts_localeAndFormat
};
