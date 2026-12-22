import {
	ApiError,
	SessionSocketError,
	STFError,
	STTError,
	sttStreamError,
	TTSError,
	TTSNotStreamableError,
	ttsStreamError
} from '../shared/error';
import { PersoUtil, SessionEvent } from '../shared/perso_util';
import {
	base64ToArrayBuffer,
	blobToArrayBuffer,
	decodeAudioToPcm,
	decodeTTSAudio
} from '../shared/audio';
import { resampleAudio, TTS_TARGET_SAMPLE_RATE } from '../shared/audio-resampler';
import { removeEmoji } from '../shared/text';
import {
	PcmStreamDecoder,
	STREAMING_TTS_CHANNELS,
	STREAMING_TTS_SAMPLE_RATE
} from '../shared/pcm-stream';
import { encodeWav } from '../shared/wav-utils';
import { encodeBase64 } from '../shared/pcm-encode';
import type { StreamingTTSStream } from '../shared/settings';
import type {
	SessionInfo,
	STTResponse,
	StreamingTTSOutputFormat,
	TTSOutputFormat,
	TTSType
} from '../shared/types';
import { getClientInfo } from './client-info';
import { listenVadEvents, readVadOptions } from './experimental-vad';
import { LlmProcessor } from './llm';
import {
	type Chat,
	ChatState,
	ChatTool,
	type LLMStreamChunk,
	type ProcessLLMOptions,
	VideoCodec
} from './types';
import { WavRecorder } from './wav-recorder';
import { PcmStreamRecorder } from './pcm-recorder';
import { SessionSocket } from './session-socket';
import { SttStream, type SttStreamOptions, type SttStreamResult } from './stt-stream';
import {
	RealtimeSttEventQueue,
	type RealtimeSttOptions,
	type RealtimeSttStream
} from './realtime-stt';
import { SttRequest } from './stt-ws';
import { TtsRequest } from './tts-ws';
import { attachSpan, releaseSpan, Tracer, type TraceSpan } from './trace/tracer';
import { audioLevelReader, SpeechOnsetDetector } from './trace/speech-onset';
import { SESSION_SOCKET_CODE, STT_ERROR_CODE, TTS_ERROR_CODE } from '../shared/ws-protocol';
import {
	Perso,
	type ControlErrorMessage,
	type RenderStateMessage
} from './perso';
import { STF_STREAM_SAMPLE_RATE, StfStream } from './stf-stream';

/** PCM chunk shapes a live audio source may yield: mono 24 kHz, Float32 in [-1, 1] or s16le bytes. */
export type StfPcmChunk = Float32Array | Int16Array | Uint8Array | ArrayBuffer;

/**
 * Audio accepted by {@link Session.processSTF}: a finished clip, or a live
 * source whose own end closes the turn.
 */
export type StfAudioSource = Blob | ReadableStream<StfPcmChunk> | AsyncIterable<StfPcmChunk>;

/** Resolves a live source to one pull interface, whatever shape it arrived in. */
function toPcmIterator(
	source: ReadableStream<StfPcmChunk> | AsyncIterable<StfPcmChunk>
): AsyncIterator<StfPcmChunk> {
	const readable = source as ReadableStream<StfPcmChunk>;
	if (typeof readable.getReader === 'function') {
		const reader = readable.getReader();
		return {
			async next(): Promise<IteratorResult<StfPcmChunk>> {
				const { done, value } = await reader.read();
				return done ? { done: true, value: undefined } : { done: false, value: value as StfPcmChunk };
			},
			async return(): Promise<IteratorResult<StfPcmChunk>> {
				await reader.cancel().catch(() => undefined);
				// Without this the caller's stream stays locked forever and a later
				// getReader()/pipeTo() on it throws.
				reader.releaseLock();
				return { done: true, value: undefined };
			}
		};
	}
	return (source as AsyncIterable<StfPcmChunk>)[Symbol.asyncIterator]();
}

/**
 * Tells the caller's live source to stop. Its own cleanup may fail, typically
 * an app generator's `finally` throwing. That failure belongs to the app's code,
 * not the session: reporting it through the error handler would blame the SDK,
 * and leaving it unhandled does the same in the browser. The call's outcome is
 * already decided, so it is dropped. Calling `return()` inside `.then()` also
 * catches a synchronous throw, which would otherwise escape into the caller's
 * `finally` and replace the turn's result; the job is still queued before
 * `processSTF()` settles, so cleanup starts before the caller resumes.
 */
function releaseSource(source: AsyncIterator<StfPcmChunk>): void {
	Promise.resolve()
		.then(() => source.return?.())
		.catch(() => undefined);
}

/** Raced against `source.next()`, so a cancelled turn cannot hang on a silent source. */
const TURN_FINISHED = Symbol('stf-turn-finished');

/**
 * Barge-in state of one downstream call (processTTS/processStreamingTTS/
 * processSTF). A later call cannot lift it, so a call interrupted during an
 * await stays interrupted.
 */
interface CallCancel {
	/** True once clearBuffer() or close() ran during the call, or the session is closed. */
	stopped(): boolean;
	/** Resolves on cancellation, so a pending await can be raced against it. */
	readonly signal: Promise<void>;
	/** Unregisters the hook once the call no longer needs it. */
	release(): void;
}

/**
 * Narrows an `output_format` to the PCM variants a streamable voice's
 * `tts.request` can carry, or `undefined` for a format it cannot stream.
 */
function asStreamingFormat(format: TTSOutputFormat): StreamingTTSOutputFormat | undefined {
	return format === 'pcm' || format === 'pcm_24000' ? format : undefined;
}

export { type Chat, ChatState, ChatTool };

const HEARTBEAT_INTERVAL_MS = 5000;

/** The file format `processTTS` asks for when none is named; the WS would default to PCM. */
const DEFAULT_TTS_FILE_FORMAT: TTSOutputFormat = 'mp3_44100';

/** A promise that rejects with the signal's reason once it aborts. */
function rejectOnAbort(signal: AbortSignal): Promise<never> {
	return new Promise<never>((_, reject) => {
		if (signal.aborted) reject(signal.reason);
		else signal.addEventListener('abort', () => reject(signal.reason), { once: true });
	});
}

/** A live mic feeding an open `realtime_stt.*` stream; see openMicSttStream. */
type MicSttStream = {
	stream: SttStream;
	recorder: PcmStreamRecorder;
	/** Sends the audio captured before the stream opened, then streams live. */
	flushPending: () => void;
};

/** Options accepted by the object form of {@link Session.startProcessSTT}. */
export interface StartProcessSTTOptions {
	/** Milliseconds after which recording stops automatically. */
	timeout?: number;
	/** Language hint, used by stopProcessSTT() when it is called without one. */
	language?: string;
}

/**
 * Similarity above which a committed utterance is treated as the avatar's own
 * voice returning through the microphone rather than as user speech.
 */
const ECHO_SIMILARITY_THRESHOLD = 0.8;

/** How many recently spoken assistant lines are compared against for echo. */
const ECHO_HISTORY_SIZE = 3;

/**
 * Utterances shorter than this are never treated as echo.
 *
 * The similarity score divides by the shorter side, so a single token that
 * happens to appear anywhere in the avatar's line scores 1.0 — a bare "네" in
 * reply to "네, 알겠습니다" would be discarded as the avatar's own voice. Short
 * replies carry no signal that distinguishes echo from speech, so they are left
 * to the browser's acoustic echo cancellation rather than guessed at here.
 */
const ECHO_MIN_TOKENS = 3;

/**
 * Manages a full Perso chat session including UI state, LLM orchestration,
 * microphone handling, and speech synthesis triggers.
 */
export class Session {
	private chatStatesHandler: EventTarget = new EventTarget();
	private chatLogHandler: EventTarget = new EventTarget();
	private errorHandler: EventTarget = new EventTarget();

	private activeStfStream: StfStream | null = null;
	/** WebSocket TTS requests in flight, so a barge-in can stop them at once. */
	private readonly activeTtsRequests = new Set<TtsRequest>();
	/** Tail of the internal streaming-turn chain; see {@link enqueueStfTurn}. */
	private stfTurnQueue: Promise<unknown> = Promise.resolve();
	/**
	 * Cancellation hooks of downstream calls in flight; see {@link openCallCancel}.
	 * clearBuffer() and close() fire every hook.
	 */
	private callCancels = new Set<() => void>();

	private chatLog: Array<Chat> = [];
	private llmProcessor!: LlmProcessor;

	/** Bumped by resetChatState(); see {@link releaseChatState}. */
	private chatStateEpoch = 0;
	/**
	 * Whether this session opened a turn on the channel since the last
	 * resetChatState(); a call still decoding or waiting for its first chunk has
	 * not. Gates `rendering`: frames carry no turn id, so a stale `stf` arriving
	 * after a clear can release the next turn's ANALYZING ref, and ANALYZING
	 * alone cannot tell whether a turn is pending.
	 */
	private turnSentSinceReset = false;
	private chatStateMap: Map<ChatState, number> = new Map([
		[ChatState.RECORDING, 0],
		[ChatState.LLM, 0],
		[ChatState.ANALYZING, 0],
		[ChatState.SPEAKING, 0],
		[ChatState.TTS, 0]
	]);

	private sttRecorder: WavRecorder | null = null;
	private sttTimeoutHandle: ReturnType<typeof setTimeout> | null = null;
	private sttTimeoutAudioFile: File | null = null;

	private socket: SessionSocket | null = null;
	/** Set once by close(); no later call clears it. */
	private closed = false;
	/** A startProcessSTT() call is between its busy check and owning a recorder or stream. */
	private sttStarting = false;
	/** Ends the open startRealtimeSTT() cycle with an error; `null` when none is open. */
	private realtimeSttAbort: ((error: STTError) => void) | null = null;
	/**
	 * Read at creation and shared; a failed read is retried on the next call.
	 * See {@link resolveSessionInfo}.
	 */
	private sessionInfoPromise: Promise<SessionInfo | null> | null = null;
	/** Recently spoken assistant lines, newest last, for echo rejection. */
	private spokenHistory: string[] = [];
	/** Language from startProcessSTT(), the default for the next stopProcessSTT(). */
	private sttLanguage: string | undefined = undefined;

	private heartbeatIntervalId: ReturnType<typeof setTimeout> | null = null;
	/** Internal pipeline-latency log; see docs/designs/sdk-pipeline-latency-logging.md. */
	private readonly tracer = new Tracer({
		// The server limits event/create per session across all event types, so
		// once the app sends its own logs the trace stays out of that quota.
		send: (detail) =>
			this.appLogsSent
				? undefined
				: PersoUtil.sessionEvent(this.apiServer, this.sessionId, SessionEvent.SESSION_LOG, detail)
	});
	private appLogsSent = false;
	/** Times stf/ttstf nodes to the first audible speech on the remote audio track. */
	private readonly speechOnset = new SpeechOnsetDetector(
		audioLevelReader(() => this.perso?.pc),
		() =>
			(this.chatStateMap.get(ChatState.SPEAKING) ?? 0) > 0 || this.stfTurnsSending > 0
	);
	/**
	 * processSTF turns between their first audio write and the end of the call,
	 * which comes once `StfStream.end()` has handed the last frames to the data
	 * channel's `send()`; the browser may still be transmitting them. SPEAKING
	 * comes on only when the server's `rendering` arrives, so this covers the
	 * turn until then. Neither guard covers the end of playback: SPEAKING ends at
	 * the server's `idle`, about half a second before that audio stops, so a node
	 * started in that tail is measured unless its first read already hears
	 * speech. A Blob turn dequeued right behind another writes its audio before
	 * that call's `finally`, so it still counts the earlier turn and is not
	 * measured; a live turn awaits its source first and is measured.
	 */
	private stfTurnsSending = 0;

	private readonly webSocketImpl: typeof WebSocket | undefined;

	/**
	 * Sets up message listeners and chat-state trackers for a Perso session.
	 * @param apiServer Perso API server URL.
	 * @param sessionId Id of the session negotiated with the backend.
	 * @param perso Underlying Perso WebRTC controller.
	 * @param clientTools Tools exposed to the LLM for function calling.
	 * @param options Optional configuration.
	 */
	constructor(
		private readonly apiServer: string,
		private readonly sessionId: string,
		private readonly perso: Perso | null,
		clientTools: Array<ChatTool>,
		options?: {
			/** Overridable for tests; defaults to the platform `WebSocket`. */
			webSocketImpl?: typeof WebSocket;
		}
	) {
		this.webSocketImpl = options?.webSocketImpl;
		this.resetChatState();
		// Started here rather than on first use: the row decides how STT records
		// and whether TTS may stream, and paying its round trip at creation keeps
		// it off the latency path of the first synthesis — the one thing streaming
		// TTS exists to shorten. Failures are absorbed by resolveSessionInfo().
		void this.resolveSessionInfo();
		this.llmProcessor = new LlmProcessor({
			apiServer,
			sessionId,
			clientTools,
			getSocket: () => this.getSocket(),
			isInteractiveAgentSession: async () =>
				Boolean((await this.resolveSessionInfo())?.interactive_agent_config),
			callbacks: {
				onChatStateChange: (add, remove) => this.setChatState(add, remove)
			}
		});

		if (!perso) {
			this.startHeartbeat();
			return;
		}

		perso.subscribeStatus((event: CustomEvent) => {
			if (event.detail?.live === false) {
				this.stopHeartbeat();
				// A closed channel delivers no `idle`, so nothing else would end it.
				this.setChatState(null, ChatState.SPEAKING);
			}
		});

		// The reply answers one turn. SPEAKING is left to `render-state`.
		perso.setMessageCallback('stf', () => {
			this.setChatState(null, ChatState.ANALYZING);
		});

		// SPEAKING mirrors the server's render queue. `rendering` counts only once
		// this session sent a turn since the last clear, so a stale `rendering`
		// for a cleared turn, or a server-started turn (the experimental VAD)
		// before any turn of ours, leaves it off. `idle` comes when the server
		// finishes rendering, about half a second before the client finishes
		// playing that audio.
		perso.setMessageCallback('render-state', (data?: RenderStateMessage) => {
			if (data?.state === 'idle') {
				this.setChatState(null, ChatState.SPEAKING);
			} else if (data?.state === 'rendering' && this.turnSentSinceReset) {
				this.setChatState(ChatState.SPEAKING);
			}
		});

		perso.setMessageCallback('error', (data: ControlErrorMessage) => {
			this.handleControlError(data);
		});
	}

	/**
	 * Gives back the state a refused command was holding, and reports it.
	 *
	 * A refused turn never produces the `stf` response that would answer it, so
	 * its `ANALYZING` ref has to come back here or the session sits
	 * in `ANALYZING` for good — silently, since nothing else reads these frames.
	 *
	 * Only the frame that opens a turn releases a ref. A server that refuses
	 * `stf-streaming-start` refuses every `-data` frame behind it too, and
	 * releasing on those would take the ref of a different turn still in flight.
	 *
	 * An `exception` reply carries no `type`, so it releases nothing and is only
	 * reported. The SDK does not send frames that fail validation, and a `-data`
	 * frame that fails inside an open turn still gets its `stf` reply, which
	 * releases the ref.
	 */
	private handleControlError(data: ControlErrorMessage) {
		const type = data?.type ?? '';

		// The same turn failing again, already accounted for by its start frame.
		if (type === 'stf-streaming-data' || type === 'stf-streaming-end') {
			return;
		}

		if (type === 'stf-streaming-start') {
			// Nothing will render what follows, so stop feeding the turn. Cancelling
			// sends frames of its own, and the rejection often arrives with the
			// channel already going down — letting that throw would skip the release
			// below and strand the session in the state this handler exists to clear.
			this.cancelActiveStfStream();
		}

		if (type === 'stf-streaming-start' || type === 'ttstf') {
			this.setChatState(null, ChatState.ANALYZING);
		}

		this.setError(
			new STFError(`server rejected "${type}": ${data?.code ?? 'unknown'}`, 'server_rejected')
		);
	}

	processLLM(options: ProcessLLMOptions): AsyncGenerator<LLMStreamChunk> {
		return this.traceLLM(options);
	}

	/**
	 * Passes the processor's stream through unchanged while timing it. The node
	 * starts on the first pull, when the request actually goes out, and closes on
	 * the first chunk of any kind, a `tool_call` included, so the tool handler
	 * and later rounds fall outside this node's `firstMs` and get no node of
	 * their own.
	 *
	 * `yield*` hands the caller's `next`/`throw`/`return` to the processor's own
	 * generator, so a `throw()` still reaches its catch exactly as without tracing.
	 */
	private async *traceLLM(options: ProcessLLMOptions): AsyncGenerator<LLMStreamChunk> {
		const span = this.tracer.begin('llm');
		// The caller's own object goes through untouched: copying it (spread or
		// Object.create) would change how its getters run. The cost is that two
		// concurrent calls sharing one options object may swap or lose netMs.
		attachSpan(options, span);
		try {
			yield* observeChunks(this.llmProcessor.processLLM(options), span);
		} catch (error) {
			span.fail('error');
			throw error;
		} finally {
			// The processor takes the node when it builds the first request; an
			// early exit never does, so release it here for reused options.
			releaseSpan(options, span);
			let aborted = false;
			try {
				aborted = options.signal?.aborted === true;
			} catch {
				// Tracing must not replace the call's own result with a getter's error.
			}
			if (aborted) span.fail('cancelled');
			else span.skip();
		}
	}

	getMessageHistory(): ReadonlyArray<object> {
		return this.llmProcessor.getHistory();
	}

	/**
	 * Adds an assistant message to the chat log and triggers TTSTF playback.
	 *
	 * The text goes to the server over the WebRTC control channel (`ttstf`
	 * frame); TTS synthesis, chunking, and lip-sync are the server pipeline's
	 * job, so the client neither fetches audio nor chooses a transport.
	 * @param message Assistant output that should be spoken immediately.
	 */
	processTTSTF(message: string) {
		if (message.trim().length === 0) return;

		this.addMessageToChatLog(message, false);
		const span = this.tracer.begin('ttstf');
		const outcome = this.processTTSTFInternal(message);
		// Only a frame that actually left can produce speech to wait for.
		if (outcome === 'sent') this.speechOnset.watch(span);
		else if (outcome === 'failed') span.fail('error');
		else span.skip();
	}

	async transcribeAudio(audio: Blob | File, language?: string): Promise<string> {
		const result = await this.transcribeAudioDetailed(audio, language);
		return result.text;
	}

	/**
	 * Same as transcribeAudio but returns the full STTResponse object.
	 *
	 * The SDK currently exposes only `text`. Other server-side fields
	 * (e.g., `language`, `normalized_text`) are intentionally omitted.
	 */
	async transcribeAudioDetailed(audio: Blob | File, language?: string): Promise<STTResponse> {
		// A streaming STT type rejects a one-shot `stt.request` server-side. Since
		// the mode is already known, say so here rather than round-tripping to
		// an opaque `mode_unsupported`.
		if (await this.isStreamingSttType()) {
			throw new Error(
				"This session's STT type is streaming-only; use startRealtimeSTT() " +
					'instead of transcribing a buffered file.'
			);
		}

		return { text: await this.transcribeOverSocket(audio, language) };
	}

	/**
	 * Sends audio for Speech-to-Face processing.
	 *
	 * The audio is delivered through the streaming STF frames, so the avatar
	 * starts speaking before the whole clip has been transmitted. Callers never
	 * choose a transport — streaming is how STF is delivered.
	 *
	 * Two kinds of input:
	 * - A `Blob` (finished clip): decoded locally and resampled to
	 *   `STF_STREAM_SAMPLE_RATE`, any container the browser can decode.
	 * - A live source (`ReadableStream` / `AsyncIterable` of PCM chunks): each
	 *   chunk must already be mono 24 kHz — Float32 in [-1, 1] or s16le bytes.
	 *   The turn opens at the first chunk and closes when the source ends.
	 *
	 * The session is `ANALYZING` until the server's `stf` response answers the
	 * turn, and `SPEAKING` while the server renders it. Resolving therefore means
	 * the audio was transmitted, not that it has played. `clearBuffer()` cancels
	 * an open turn and stops consuming a live source; the call then resolves, not
	 * rejects.
	 *
	 * A Blob's container is detected from the audio bytes, so no format is passed.
	 *
	 * @param audio Audio clip or live PCM source to lip-sync.
	 * @returns Resolves once the audio has been transmitted.
	 * @throws STFError When a clip cannot be decoded or the turn fails.
	 * @throws TypeError When called with three arguments, the removed 1.x
	 *   `(audio, format, message)` form.
	 */
	processSTF(audio: StfAudioSource): Promise<void>;
	/**
	 * @deprecated `message` has no effect: it is not spoken, shown, or added to
	 *   the chat log, and the server ignores it. Call `processSTF(audio)`. The
	 *   parameter will be removed in the next major version.
	 */
	processSTF(audio: StfAudioSource, message?: string): Promise<void>;
	async processSTF(audio: StfAudioSource, message: string = ''): Promise<void> {
		// Only the removed three-argument 1.x form is caught: a two-argument 1.x
		// format is indistinguishable from a message such as an LLM fragment that
		// is exactly "mp3".
		if (arguments.length > 2) {
			throw new TypeError(
				'processSTF(audio, format, message) was removed in 2.0.0; call processSTF(audio). See "Migrating from 1.8.x".'
			);
		}
		if (!this.perso) {
			throw new Error('processSTF requires WebRTC (STF mode)');
		}
		const span = this.tracer.begin('stf');
		if (this.closed) {
			// A stopped session ends a late call before decoding, as processTTS()
			// does. Release a live source the way a cancelled live turn does, so the
			// caller's producer is told to stop instead of being left running.
			span.fail('cancelled');
			if (!(audio instanceof Blob)) releaseSource(toPcmIterator(audio));
			return;
		}
		// Speech is watched from the turn's first audio write, not from the call:
		// a turn still queued or waiting on its source must not claim speech that
		// another call produced. The node's clock still starts at the call.
		let sent = false;
		const onFirstAudio = () => {
			sent = true;
			// Watch first: the turn's own speech is not "earlier speech" to itself.
			this.speechOnset.watch(span);
			this.stfTurnsSending += 1;
		};
		const call = this.openCallCancel();
		try {
			await this.streamStf(audio, message, call, onFirstAudio);
		} catch (error) {
			span.fail('error');
			throw error;
		} finally {
			if (sent) this.stfTurnsSending -= 1;
			call.release();
		}
		// Nothing went out: a source with no audio. A barge-in during the call has
		// already cancelled the node through clearBuffer().
		if (!sent) span.skip();
	}

	private async streamStf(
		audio: StfAudioSource,
		message: string,
		call: CallCancel,
		onFirstAudio: () => void
	): Promise<void> {
		this.setChatState(ChatState.ANALYZING);
		const epoch = this.chatStateEpoch;

		if (audio instanceof Blob) {
			try {
				const pcm = await this.decodeForStf(audio);
				if (call.stopped()) {
					this.releaseChatState(ChatState.ANALYZING, epoch);
					return;
				}
				await this.enqueueStfTurn(() =>
					this.runStfStreamTurn(pcm, message, call, onFirstAudio)
				);
			} catch (error) {
				this.releaseChatState(ChatState.ANALYZING, epoch);
				throw error;
			}
			return;
		}

		const progress = { delivered: false, onFirstAudio };
		try {
			// Inside the try: a source that cannot be read at all (a ReadableStream
			// already locked, an iterable whose iterator throws) must still give
			// ANALYZING back.
			const source = toPcmIterator(audio);
			await this.enqueueStfTurn(() => this.runLiveStfTurn(source, message, progress, call));
		} catch (error) {
			// Once audio was delivered the server's stf response owns the state;
			// with nothing delivered, no response is coming, so give it back.
			if (!progress.delivered) {
				this.releaseChatState(ChatState.ANALYZING, epoch);
			}
			throw error;
		}
		if (!progress.delivered) {
			this.releaseChatState(ChatState.ANALYZING, epoch);
		}
	}

	/**
	 * Feeds a live PCM source through one streaming turn.
	 *
	 * The turn opens lazily at the first chunk, so an empty source never leaves
	 * the server holding a turn with no audio. Each pull is raced against the
	 * turn's terminal state — a barge-in must not leave this loop hanging on a
	 * source that has gone silent.
	 */
	private async runLiveStfTurn(
		source: AsyncIterator<StfPcmChunk>,
		message: string,
		progress: { delivered: boolean; onFirstAudio?: () => void },
		call: CallCancel
	): Promise<void> {
		let stream: StfStream | null = null;
		let finishResolve!: () => void;
		const finished = new Promise<typeof TURN_FINISHED>((resolve) => {
			finishResolve = () => resolve(TURN_FINISHED);
		});
		// Before the first chunk there is no stream for clearBuffer/close to
		// cancel through, so the call's cancellation resolves the race instead of
		// leaving this loop hanging on a silent source.
		void call.signal.then(finishResolve);

		try {
			while (true) {
				if (call.stopped()) return;

				const item = await Promise.race([source.next(), finished]);
				if (item === TURN_FINISHED) return;
				if (item.done) break;
				if (call.stopped()) return;

				stream ??= this.openStfTurn(message, finishResolve);
				if (!stream.active) return;
				// Congested channel: stop pulling instead of buffering unboundedly.
				await stream.whenWritable();
				if (!stream.active) return;

				const chunk = item.value;
				if (chunk instanceof Float32Array) {
					stream.writeFloat32(chunk);
				} else {
					stream.write(chunk);
				}
				if (!progress.delivered) progress.onFirstAudio?.();
				progress.delivered = true;
			}
		} catch (error) {
			// A failing source must not cut off audio already handed to the turn:
			// close it cleanly so the delivered part plays, then surface the error.
			if (stream?.active && progress.delivered) {
				await stream.end().catch(() => undefined);
			} else {
				stream?.cancel();
			}
			throw error;
		} finally {
			releaseSource(source);
		}

		if (stream === null || !stream.active) return;
		try {
			await stream.end();
		} catch (error) {
			if (error instanceof STFError && error.code === 'cancelled') return;
			throw error;
		}
	}

	private async decodeForStf(file: Blob): Promise<Float32Array> {
		try {
			return await decodeAudioToPcm(file, STF_STREAM_SAMPLE_RATE);
		} catch (error) {
			const description = error instanceof Error ? error.message : String(error);
			throw new STFError(`failed to decode audio for streaming: ${description}`, 'decode');
		}
	}

	/**
	 * Serializes streaming turns: the control channel carries one STF turn at a
	 * time, so overlapping `processSTF` calls queue instead of colliding on the
	 * `stream_busy` guard. `processTTSTF` sends its frame directly and does not
	 * queue here.
	 */
	private enqueueStfTurn<T>(task: () => Promise<T>): Promise<T> {
		const run = this.stfTurnQueue.then(task, task);
		this.stfTurnQueue = run.then(
			() => undefined,
			() => undefined
		);
		return run;
	}

	/**
	 * Streams one finished PCM clip through a streaming STF turn.
	 *
	 * The caller holds the `ANALYZING` ref for this turn; a clean finish leaves
	 * it for the server's `stf` response to release, and a cancellation (barge-in
	 * via `clearBuffer`/`stopSession`) resolves quietly because the interruption
	 * was requested, not suffered.
	 */
	private async runStfStreamTurn(
		pcm: Float32Array,
		message: string,
		call: CallCancel,
		onFirstAudio?: () => void
	): Promise<void> {
		// A turn dequeued after a barge-in or session close must not restart
		// speech the user just cancelled (or write to a closing channel).
		if (call.stopped()) return;
		const stream = this.openStfTurn(message);
		try {
			stream.writeFloat32(pcm);
			onFirstAudio?.();
			await stream.end();
		} catch (error) {
			if (error instanceof STFError && error.code === 'cancelled') {
				return;
			}
			throw error;
		}
	}

	/**
	 * Opens a streaming turn and takes the single active-stream slot.
	 *
	 * The awaiting caller owns the `ANALYZING` state; the stream only releases
	 * the slot (and runs the optional hook) when it reaches its terminal state.
	 *
	 * @param message Deprecated `processSTF()` argument; the server ignores it.
	 * @param onFinish Extra hook run once, on the stream's terminal state.
	 */
	private openStfTurn(message: string, onFinish?: () => void): StfStream {
		if (this.activeStfStream?.active) {
			throw new STFError('a streaming STF turn is already active on this session', 'stream_busy');
		}

		const stream = new StfStream({
			message,
			perso: this.perso!,
			onFinish: () => {
				if (this.activeStfStream === stream) {
					this.activeStfStream = null;
				}
				onFinish?.();
			}
		});

		this.activeStfStream = stream;
		stream.open();
		this.turnSentSinceReset = true;

		return stream;
	}

	/**
	 * Synthesizes speech and resolves with the finished audio as one file.
	 *
	 * On a voice whose TTS type reports `streamable: true` the clip comes back as
	 * WAV; on any other voice it comes back in the requested format (MP3 by
	 * default). The return type is a single Blob either way. Use
	 * {@link processStreamingTTS} to consume the audio as it arrives instead.
	 *
	 * @param message Text to speak. Emoji are stripped and terminal punctuation is appended.
	 * @param options.resample Whether to resample to the SDK target rate (16 kHz).
	 * @param options.locale Optional locale override for the TTS voice.
	 * @param options.output_format Audio format to request. Defaults to MP3, or to
	 *   WAV on a streamable voice. A streamable voice accepts only `pcm`/`pcm_24000`,
	 *   so the server rejects any other format on one with a `TTSError`.
	 * @returns The audio, or `undefined` when the message has no speakable text,
	 *   the request failed (reported through the error handler), the turn was
	 *   interrupted by `clearBuffer()`/`stopSession()`, or the session is closed.
	 */
	async processTTS(
		message: string,
		options: { resample?: boolean; locale?: string; output_format?: TTSOutputFormat } = {}
	): Promise<Blob | undefined> {
		const { resample = false, locale, output_format } = options;
		const filteredMessage = removeEmoji(message).trim();
		if (filteredMessage.length === 0) return;
		const span = this.tracer.begin('tts');

		const textForTTS = /[.?!]$/.test(filteredMessage) ? filteredMessage : filteredMessage + '.';

		const call = this.openCallCancel();
		this.setChatState(ChatState.TTS, null);
		const epoch = this.chatStateEpoch;
		try {
			// Only a voice confirmed streamable streams PCM; everything else asks
			// for a whole file. Combinations the server cannot serve come back as
			// its own error rather than an SDK-side guess.
			const streamable = (await this.resolveTtsType())?.streamable;
			const pcmRequested =
				output_format === undefined || asStreamingFormat(output_format) !== undefined;
			const audio =
				streamable === true && pcmRequested
					? await this.collectTtsOverWs(textForTTS, locale, resample, call, span)
					: await this.collectTtsFileOverWs(
							textForTTS,
							locale,
							// The WS defaults to PCM; naming MP3 keeps the long-standing default.
							output_format ?? DEFAULT_TTS_FILE_FORMAT,
							resample,
							call,
							span
						);
			// A barge-in during the decode/resample after synthesis still interrupts
			// the call: its audio belongs to the reply the user stopped.
			if (call.stopped()) {
				span.fail('cancelled');
				return undefined;
			}
			if (audio === undefined) span.fail('error');
			else span.first();
			return audio;
		} catch (error) {
			if (call.stopped()) {
				span.fail('cancelled');
				return undefined;
			}
			span.fail('error');
			if (error instanceof TTSError) {
				this.setError(error);
			} else if (error instanceof SessionSocketError) {
				// The WS transport is internal; a socket that will not open is still a
				// TTS failure.
				this.setError(ttsStreamError({ reason: error.message, code: error.code }));
			} else {
				this.setError(error instanceof Error ? error : new Error(String(error)));
			}
		} finally {
			call.release();
			this.releaseChatState(ChatState.TTS, epoch);
		}
	}

	/**
	 * Runs one `tts.request` to completion, handing each chunk's bytes to `onAudio`.
	 *
	 * Barge-in or a session stop during the call cancels the request and
	 * resolves `false`; other failures propagate to `processTTS`.
	 */
	private async drainTtsOverWs(
		text: string,
		locale: string | undefined,
		outputFormat: TTSOutputFormat,
		onAudio: (bytes: Uint8Array) => void,
		call: CallCancel,
		span: TraceSpan
	): Promise<boolean> {
		// A stopped session, or clearBuffer() during setup: after a stop the
		// closed socket would reject, turning a quiet stop into a TTS error.
		if (call.stopped()) return false;
		const socket = this.getSocket();
		try {
			// Raced so a barge-in settles the call now, not when the handshake ends.
			await Promise.race([socket.ensureOpen(), call.signal]);
		} catch (error) {
			// A stop disposes the opening socket; that is not a TTS failure.
			if (call.stopped()) return false;
			throw error;
		}
		if (call.stopped()) return false;

		const request = new TtsRequest({
			socket,
			text,
			...(locale && { locale }),
			outputFormat,
			onChunk: ({ audioB64 }) => {
				// A call interrupted by barge-in has to stop synthesis too. cancel() is
				// idempotent, so calling it again for each later chunk is harmless.
				if (call.stopped()) {
					request.cancel();
					return;
				}
				onAudio(new Uint8Array(base64ToArrayBuffer(audioB64)));
			}
		});

		span.bind(request.id);
		this.activeTtsRequests.add(request);
		try {
			await request.send();
		} catch (error) {
			// A cancel we issued for barge-in is not a failure.
			if (
				call.stopped() ||
				(error instanceof TTSError && error.code === TTS_ERROR_CODE.CANCELLED)
			) {
				return false;
			}
			throw error;
		} finally {
			this.activeTtsRequests.delete(request);
		}

		return !call.stopped();
	}

	/**
	 * Reassembles a non-streamable voice's file, which the server synthesizes
	 * whole and then splits into chunks at arbitrary byte offsets.
	 */
	private async collectTtsFileOverWs(
		text: string,
		locale: string | undefined,
		outputFormat: TTSOutputFormat,
		resample: boolean,
		call: CallCancel,
		span: TraceSpan
	): Promise<Blob | undefined> {
		const parts: Uint8Array[] = [];
		let byteCount = 0;
		const onAudio = (bytes: Uint8Array) => {
			parts.push(bytes);
			byteCount += bytes.length;
		};
		const completed = await this.drainTtsOverWs(text, locale, outputFormat, onAudio, call, span);
		if (!completed) return undefined;

		const file = new Uint8Array(byteCount);
		let offset = 0;
		for (const part of parts) {
			file.set(part, offset);
			offset += part.length;
		}
		return await decodeTTSAudio(file.buffer, resample);
	}

	/**
	 * Drains a streaming synthesis over the WebSocket (`tts.request`, PCM) into
	 * the single WAV file {@link processTTS} returns.
	 *
	 * The rate and channel count come from the SDK's constants — the frames carry
	 * PCM at {@link STREAMING_TTS_SAMPLE_RATE}.
	 */
	private async collectTtsOverWs(
		text: string,
		locale: string | undefined,
		resample: boolean,
		call: CallCancel,
		span: TraceSpan
	): Promise<Blob | undefined> {
		const decoder = new PcmStreamDecoder();
		const blocks: Float32Array[] = [];
		let sampleCount = 0;

		const onAudio = (bytes: Uint8Array) => {
			const samples = decoder.decode(bytes);
			if (samples.length === 0) return;
			blocks.push(samples);
			sampleCount += samples.length;
		};
		const completed = await this.drainTtsOverWs(text, locale, 'pcm_24000', onAudio, call, span);
		if (!completed) return undefined;

		let samples: Float32Array = new Float32Array(sampleCount);
		let offset = 0;
		for (const block of blocks) {
			samples.set(block, offset);
			offset += block.length;
		}

		let sampleRate = STREAMING_TTS_SAMPLE_RATE;
		if (resample && sampleCount > 0 && sampleRate !== TTS_TARGET_SAMPLE_RATE) {
			samples = await resampleAudio(
				samples,
				sampleRate,
				TTS_TARGET_SAMPLE_RATE,
				STREAMING_TTS_CHANNELS
			);
			sampleRate = TTS_TARGET_SAMPLE_RATE;
		}

		return new Blob([encodeWav(samples, sampleRate, STREAMING_TTS_CHANNELS)], {
			type: 'audio/wav'
		});
	}

	/**
	 * Synthesizes speech and returns the PCM chunks as they arrive.
	 *
	 * The streaming counterpart of {@link processTTS}. Where that resolves with a
	 * finished Blob, this resolves as soon as the session WebSocket is open and
	 * hands back a stream, so playback can start on the first chunk instead of on
	 * the last. On voices whose provider streams, first audio arrives sooner; on
	 * voices whose provider does not, the stream simply delivers everything at
	 * the end and the caller needs no special case.
	 *
	 * `ChatState.TTS` is held from this call until the stream reaches a terminal
	 * state — drained, cancelled, or failed — so the state tracks audible output
	 * rather than just the request.
	 *
	 * Requires a session whose TTS type supports streaming; see
	 * {@link assertTtsStreamable} for what happens when it does not.
	 *
	 * @param message Text to speak. Emoji are stripped and terminal punctuation
	 *   is appended, matching {@link processTTS}.
	 * @param options.locale Optional locale override for the TTS voice.
	 * @param options.output_format PCM variant to request. Accepted for source
	 *   compatibility; the session WebSocket always carries `pcm_24000`.
	 * @returns The stream, or `undefined` when the message has no speakable text,
	 *   the streaming connection could not be opened (reported through the
	 *   error handler), or the call was interrupted by `clearBuffer()`/
	 *   `stopSession()` before the stream opened (not reported). A request the server rejects is reported through the
	 *   error handler and thrown during iteration as a `TTSError`.
	 * @throws TTSNotStreamableError When the session row does not confirm
	 *   `tts_type.streamable: true` (`streamable` false, null or absent; no
	 *   `tts_type`; or a row that could not be read). Unlike a connection
	 *   failure, this rejects rather than resolving with `undefined`. Except
	 *   when the row could not be read (transient; the next call reads it
	 *   again), this is a session setup error: create the session with a
	 *   streamable `tts_type`.
	 */
	async processStreamingTTS(
		message: string,
		options: { locale?: string; output_format?: StreamingTTSOutputFormat } = {}
	): Promise<StreamingTTSStream | undefined> {
		const { locale } = options;
		const filteredMessage = removeEmoji(message).trim();
		if (filteredMessage.length === 0) return;

		const span = this.tracer.begin('tts');
		const call = this.openCallCancel();
		let stream: StreamingTTSStream | undefined;
		try {
			stream = await this.openStreamingTts(filteredMessage, locale, call, span);
			return stream;
		} finally {
			// An open stream keeps the hook until it ends; see wrapStreamingTtsWs.
			if (stream === undefined) call.release();
		}
	}

	private async openStreamingTts(
		filteredMessage: string,
		locale: string | undefined,
		call: CallCancel,
		span: TraceSpan
	): Promise<StreamingTTSStream | undefined> {
		try {
			await this.assertTtsStreamable();
		} catch (error) {
			// An interrupted call resolves quietly, whatever the row said.
			if (call.stopped()) {
				span.fail('cancelled');
				return undefined;
			}
			span.fail('error');
			throw error;
		}
		// A stop or barge-in during the row read: after a stop the closed socket
		// would reject, turning a quiet stop into a TTS error.
		if (call.stopped()) {
			span.fail('cancelled');
			return undefined;
		}

		const textForTTS = /[.?!]$/.test(filteredMessage) ? filteredMessage : filteredMessage + '.';

		// `output_format` is accepted for source compatibility; the WS transport
		// carries pcm_24000 only, which is the rate the stream already reported.
		this.setChatState(ChatState.TTS, null);
		const epoch = this.chatStateEpoch;
		try {
			// Raced so a barge-in settles the call now, not when the handshake ends.
			await Promise.race([this.getSocket().ensureOpen(), call.signal]);
		} catch (error) {
			// The state is released here rather than in a `finally`: on success it
			// has to outlive this method and travel with the stream.
			this.releaseChatState(ChatState.TTS, epoch);
			// A stop disposes the opening socket; neither a stop nor a barge-in is a
			// TTS failure.
			if (call.stopped()) {
				span.fail('cancelled');
				return undefined;
			}
			span.fail('error');
			// The WS transport is internal; a socket that will not open is still a TTS
			// failure, surfaced as TTSError so `instanceof TTSError` keeps working.
			// ensureOpen() only rejects with SessionSocketError today; anything else is
			// wrapped the same way so the documented `setErrorHandler` contract holds.
			this.setError(
				ttsStreamError({
					reason: error instanceof Error ? error.message : String(error),
					...(error instanceof SessionSocketError && { code: error.code })
				})
			);
			return undefined;
		}
		if (call.stopped()) {
			this.releaseChatState(ChatState.TTS, epoch);
			span.fail('cancelled');
			return undefined;
		}

		return this.wrapStreamingTtsWs(textForTTS, locale, call, epoch, span);
	}

	/**
	 * Refuses a streaming request unless the session's row confirms the voice.
	 *
	 * Requires `streamable: true`; every other state refuses, including a null or
	 * absent field, a session with no TTS type, and a row that could not be read.
	 * Streaming synthesis is unusable on a voice that does not support it, so
	 * sending a request on an unconfirmed flag only moves the same failure
	 * later, into the error handler, where it reads like a transient fault
	 * instead of a session that can never stream.
	 */
	private async assertTtsStreamable(): Promise<void> {
		const ttsType = await this.resolveTtsType();
		if (ttsType?.streamable !== true) {
			throw new TTSNotStreamableError(ttsType?.name);
		}
	}

	/**
	 * Cancels the open streaming STF turn, if any, without letting a dead channel
	 * escape.
	 *
	 * Cancelling sends frames of its own, and every caller reaches here precisely
	 * when the channel may already be going down — a server rejection, a barge-in,
	 * a teardown. A throw there would skip the work that follows: the state
	 * release in the error handler, the rest of `clearBuffer`, the `closeSelf` in
	 * `stopSession`. There is nothing left to tell the server anyway.
	 */
	private cancelActiveStfStream(): void {
		try {
			this.activeStfStream?.cancel();
		} catch {
			// The channel is gone; the server has already dropped the turn with it.
		}
	}

	/**
	 * Binds a WebSocket `tts.request` to the session's state and error handling,
	 * exposing the PCM chunks as they arrive.
	 *
	 * A failure after the request starts cannot come back as a status code, so it
	 * surfaces here: the error handler is notified and the rejection is still
	 * propagated to whoever is iterating. A client cancel ends the stream cleanly
	 * with no further chunks. The socket must already be open.
	 */
	private wrapStreamingTtsWs(
		text: string,
		locale: string | undefined,
		call: CallCancel,
		stateEpoch: number,
		span: TraceSpan
	): StreamingTTSStream {
		const socket = this.getSocket();

		const queue: Uint8Array[] = [];
		let wake: (() => void) | null = null;
		let done = false;
		let failure: TTSError | null = null;
		// Tracked explicitly rather than inferred: "a cancelled stream yields
		// nothing" is a contract, not an accident of when frames stop arriving.
		let cancelled = false;
		const notify = () => {
			const w = wake;
			wake = null;
			w?.();
		};

		let finished = false;
		const finish = () => {
			if (finished) return;
			finished = true;
			call.release();
			this.releaseChatState(ChatState.TTS, stateEpoch);
		};

		const request = new TtsRequest({
			socket,
			text,
			...(locale && { locale }),
			outputFormat: 'pcm_24000',
			onChunk: ({ audioB64 }) => {
				if (cancelled) return;
				// A barge-in (`clearBuffer`) interrupts this call without the
				// consumer calling the stream's cancel(); stop synthesis server-side
				// too, or the server keeps producing frames that pile into an unread
				// queue. cancel() is idempotent, matching collectTtsOverWs.
				if (call.stopped()) {
					span.fail('cancelled');
					request.cancel();
					return;
				}
				queue.push(new Uint8Array(base64ToArrayBuffer(audioB64)));
				span.first();
				notify();
			}
		});

		span.bind(request.id);
		this.activeTtsRequests.add(request);
		request.send().then(
			() => {
				this.activeTtsRequests.delete(request);
				// Finished without a single chunk: nothing to time.
				span.skip();
				done = true;
				notify();
			},
			(error: unknown) => {
				this.activeTtsRequests.delete(request);
				span.fail(cancelled || call.stopped() ? 'cancelled' : 'error');
				failure =
					error instanceof TTSError
						? error
						: ttsStreamError({ reason: error instanceof Error ? error.message : String(error) });
				done = true;
				notify();
			}
		);

		const shouldStop = () => cancelled || call.stopped();
		const reportError = (error: TTSError) => this.setError(error);

		return {
			sampleRate: STREAMING_TTS_SAMPLE_RATE,
			channels: STREAMING_TTS_CHANNELS,
			cancel: async () => {
				if (cancelled) return;
				cancelled = true;
				span.fail('cancelled');
				request.cancel();
				done = true;
				notify();
				finish();
			},
			async *[Symbol.asyncIterator]() {
				try {
					for (;;) {
						if (shouldStop()) return;
						while (queue.length > 0) {
							yield queue.shift()!;
							if (shouldStop()) return;
						}
						// A cancel surfaces as a 'cancelled' TTSError on `failure`; that is
						// a client stop, not a fault, so it must not reach the error handler.
						if (failure && !cancelled && failure.code !== TTS_ERROR_CODE.CANCELLED) {
							reportError(failure);
							throw failure;
						}
						if (done) return;
						await new Promise<void>((resolve) => {
							wake = resolve;
						});
					}
				} finally {
					finish();
				}
			}
		};
	}

	/**
	 * Reads the session row at creation and shares it; a failed read is retried
	 * on the next call.
	 *
	 * Two decisions the caller never makes need this row — how STT wants audio
	 * delivered, and whether TTS can stream — and both are fixed for the
	 * session's lifetime, so one successful lookup serves every call. A failure
	 * resolves to `null` rather than rejecting: each caller has a defined
	 * behavior for "unknown", and none of them should gain a new way to fail
	 * because a metadata GET blipped.
	 */
	private resolveSessionInfo(): Promise<SessionInfo | null> {
		this.sessionInfoPromise ??= PersoUtil.getSessionInfo(this.apiServer, this.sessionId).catch(
			() => {
				// A failure is not cached as an answer. Streaming TTS now refuses
				// anything it cannot confirm, so keeping one blip would cost the
				// session that transport for its whole lifetime; the next call retries.
				this.sessionInfoPromise = null;
				return null;
			}
		);

		return this.sessionInfoPromise;
	}

	/**
	 * Whether the session's STT type streams, read from the session row.
	 *
	 * A lookup failure counts as non-streaming instead of rejecting: the classic
	 * whole-utterance path worked before this call existed and must not gain a
	 * new way to fail. A session that really is streaming then gets a clear
	 * `mode_unsupported` from the server.
	 */
	private async isStreamingSttType(): Promise<boolean> {
		return (await this.resolveSessionInfo())?.stt_type?.mode === 'STREAMING';
	}

	/** The session's TTS type, or `null` when the row carries none or is unavailable. */
	private async resolveTtsType(): Promise<TTSType | null> {
		return (await this.resolveSessionInfo())?.tts_type ?? null;
	}

	/** Lazily opens the session's single WebSocket (protocol section 3c allows one). */
	private getSocket(): SessionSocket {
		this.socket ??= new SessionSocket({
			apiServer: this.apiServer,
			sessionId: this.sessionId,
			observer: {
				onSend: (id) => this.tracer.markSent(id),
				onFrame: (id) => this.tracer.markFrame(id)
			},
			...(this.webSocketImpl && { webSocketImpl: this.webSocketImpl })
		});
		return this.socket;
	}

	/**
	 * Transcribes a whole audio clip over the session WebSocket (`stt.request`) —
	 * the WS counterpart of `POST /stt/`. Resolves with the transcript text and
	 * rejects with {@link STTError} on failure. The socket is opened on demand and
	 * kept for the session's lifetime, as the streaming STT path already does.
	 */
	private async transcribeOverSocket(
		audio: Blob,
		language?: string,
		span?: TraceSpan
	): Promise<string> {
		const bytes = new Uint8Array(await blobToArrayBuffer(audio));
		const socket = this.getSocket();
		try {
			await socket.ensureOpen();
		} catch (error) {
			// The WS transport is internal to the SDK: a socket that will not open is
			// still an STT failure to the caller, who never chose WebSocket over REST.
			// Surface it as STTError so `instanceof STTError` keeps working; the
			// socket's code is preserved on `.code`.
			if (error instanceof SessionSocketError) {
				throw sttStreamError({ reason: error.message, code: error.code });
			}
			throw error;
		}
		const request = new SttRequest({
			socket,
			audioB64: encodeBase64(bytes),
			mime: audio.type || 'audio/wav',
			...(language && { language })
		});
		span?.bind(request.id);
		return await request.send();
	}

	/**
	 * Starts recording audio for STT processing on a `NON_STREAMING` session.
	 *
	 * The whole utterance is recorded to WAV and sent as one `stt.request` frame
	 * over the session WebSocket by {@link stopProcessSTT}, which resolves with
	 * the transcript. A `STREAMING` session is read through
	 * {@link startRealtimeSTT} instead, and is rejected here.
	 *
	 * @param timeoutOrOptions Timeout in milliseconds, or an options object.
	 * @throws STTError `code: 'mode_unsupported'` on a `STREAMING` session.
	 * @throws Error if already recording or if microphone access is denied.
	 */
	startProcessSTT(timeout?: number): Promise<void>;
	startProcessSTT(options?: StartProcessSTTOptions): Promise<void>;
	async startProcessSTT(timeoutOrOptions?: number | StartProcessSTTOptions): Promise<void> {
		const options: StartProcessSTTOptions =
			typeof timeoutOrOptions === 'number' ? { timeout: timeoutOrOptions } : (timeoutOrOptions ?? {});

		if (this.isSttBusy()) {
			throw new Error('STT recording is already in progress');
		}

		// Claimed before the first await so a concurrent start sees the slot taken.
		this.sttStarting = true;
		try {
			if (await this.isStreamingSttType()) {
				throw sttStreamError({
					reason: "This session's STT type is STREAMING; use startRealtimeSTT() instead",
					code: STT_ERROR_CODE.MODE_UNSUPPORTED
				});
			}

			this.sttLanguage = options.language;
			return await this.startRecordedSTT(options.timeout);
		} finally {
			this.sttStarting = false;
		}
	}

	/**
	 * Starts one realtime STT cycle on a `STREAMING` session and returns it as
	 * an event stream. ({@link startProcessSTT} serves `NON_STREAMING` only.)
	 *
	 * Every result of the cycle arrives in one `for await` loop: `started`, `partial` hypotheses, committed `utterance`s
	 * and a closing `finished`. With end-of-turn detection several utterances
	 * arrive inside the cycle; without it, one arrives after `stop()`. Either
	 * way only `stop()` (or breaking out of the loop) ends the cycle.
	 *
	 * The cycle is independent of the rest of the session: it does not feed
	 * the error handler, and {@link clearBuffer} leaves it running, so a barge-in stops the
	 * avatar without ending the listening cycle. Failures, including a session
	 * whose STT type is not streaming, are thrown from the loop.
	 *
	 * @example
	 * ```ts
	 * const stt = session.startRealtimeSTT({ language: 'ko' });
	 * button.onpointerup = () => stt.stop();
	 * for await (const event of stt) {
	 *   if (event.type === 'partial') caption.textContent = event.text;
	 *   if (event.type === 'utterance') await reply(event.text);
	 * }
	 * ```
	 *
	 * @throws Error synchronously if an STT recording or cycle is already open.
	 */
	startRealtimeSTT(options: RealtimeSttOptions = {}): RealtimeSttStream {
		if (this.isSttBusy()) {
			throw new Error('STT recording is already in progress');
		}

		const control = { stop: () => {} };
		const events = new RealtimeSttEventQueue(() => control.stop());
		void this.runRealtimeSTT(events, control, options);
		return events;
	}

	/** Drives one startRealtimeSTT() cycle from mode check to `finished`. */
	private async runRealtimeSTT(
		events: RealtimeSttEventQueue,
		control: { stop: () => void },
		options: RealtimeSttOptions
	): Promise<void> {
		const controller = new AbortController();
		const abort = (error: STTError) => controller.abort(error);
		const aborted = rejectOnAbort(controller.signal);
		// Only observed through the race below; an abort outside it is not unhandled.
		aborted.catch(() => undefined);
		// Claimed synchronously, before the first await, so a second start throws.
		this.realtimeSttAbort = abort;

		let opened: MicSttStream | null = null;
		let stopWanted = false;
		let stopSent = false;
		let resolveStop: (result: Promise<SttStreamResult>) => void = () => {};
		const stopResult = new Promise<SttStreamResult>((resolve) => (resolveStop = resolve));
		// Runs synchronously inside stop(), so "stop" means now, not a tick later.
		const stopNow = () => {
			if (!opened || stopSent) return;
			stopSent = true;
			// The mic goes first: stop() detaches the worklet and ends the tracks
			// synchronously, so no chunk follows realtime_stt.stop.
			void opened.recorder.stop();
			resolveStop(opened.stream.stop());
		};
		control.stop = () => {
			stopWanted = true;
			stopNow();
		};

		try {
			const info = await this.resolveSessionInfo();
			// An unknown row is not proof of a non-streaming type; let the server decide.
			if (info && info.stt_type?.mode !== 'STREAMING') {
				throw sttStreamError({
					reason: 'startRealtimeSTT requires a session whose STT type is STREAMING',
					code: STT_ERROR_CODE.MODE_UNSUPPORTED
				});
			}
			const endOfTurnDetection = info?.stt_type?.end_of_turn_detection === true;

			// Checked after the lookup: after stopSession() the closed socket would
			// reject, and the abort reason is the clearer error.
			if (controller.signal.aborted) throw controller.signal.reason;
			if (stopWanted) {
				events.push({ type: 'finished', utteranceCount: 0 });
				events.end();
				return;
			}

			this.setChatState(ChatState.RECORDING);
			opened = await this.openMicSttStream(
				{
					...(options.language && { language: options.language }),
					onPartial: (partial) => events.push({ type: 'partial', ...partial }),
					onUtterance: (utterance) => {
						// The mic stays open while the avatar speaks only under EOT; see isEchoOfAvatar.
						if (endOfTurnDetection && this.isEchoOfAvatar(utterance.text)) return;
						events.push({ type: 'utterance', ...utterance });
					},
					onError: (error) => abort(error)
				},
				// stopSession() must not leave setup waiting out the start-ack timeout.
				controller.signal
			);
			opened.flushPending();
			events.push({ type: 'started' });
			// stop() called while the stream was still opening.
			if (stopWanted) stopNow();

			const result = await Promise.race([stopResult, aborted]);
			events.push({ type: 'finished', utteranceCount: result.utteranceCount });
			events.end();
		} catch (error) {
			opened?.stream.cancel();
			events.fail(error);
		} finally {
			this.realtimeSttAbort = null;
			// Idempotent: a no-op when the stop path above already released it.
			await opened?.recorder.stop();
			this.setChatState(null, ChatState.RECORDING);
		}
	}

	/** Whether any STT capture (a recording or a realtime cycle) is open or starting. */
	private isSttBusy(): boolean {
		return (
			(this.sttRecorder?.isRecording() ?? false) ||
			this.sttStarting ||
			this.realtimeSttAbort !== null
		);
	}

	/**
	 * Opens the microphone and a `realtime_stt.*` stream fed by it.
	 *
	 * The worklet starts producing the moment the mic opens, but the stream is
	 * only usable after the ws handshake and the realtime_stt.start round-trip.
	 * Audio captured in that window is the onset of the user's first word, so it
	 * is held rather than dropped, and sent when the caller calls `flushPending()`.
	 * The caller must store the stream and recorder first: a failed send reports
	 * through `onError`, whose teardown has to find the recorder to release the
	 * mic. On failure the mic is released before the error is rethrown.
	 *
	 * Aborting `signal` ends a setup still waiting on the socket or the start
	 * ack. The mic open itself is not raced: a getUserMedia that resolved after
	 * the race was lost would leave a mic nobody stops. The abort is checked
	 * right after it instead, before a socket can be created.
	 */
	private async openMicSttStream(
		callbacks: Pick<SttStreamOptions, 'language' | 'onPartial' | 'onUtterance' | 'onError'>,
		signal?: AbortSignal
	): Promise<MicSttStream> {
		const pending: Float32Array[] = [];
		let liveStream: SttStream | null = null;
		const recorder = new PcmStreamRecorder({
			onChunk: (samples) => {
				if (liveStream) liveStream.sendAudio(samples);
				else pending.push(samples);
			}
		});

		const until = <T>(step: Promise<T>): Promise<T> =>
			signal ? Promise.race([step, rejectOnAbort(signal)]) : step;
		let stream: SttStream | null = null;

		try {
			await recorder.start();
			// Before the socket: after stopSession() it rejects, and the abort reason is the clearer error.
			if (signal?.aborted) throw signal.reason;
			await until(this.getSocket().ensureOpen());

			stream = new SttStream({
				socket: this.getSocket(),
				sampleRate: recorder.sampleRate,
				...callbacks
			});
			const opening = stream;
			await until(opening.open());

			const flushPending = () => {
				liveStream = opening;
				for (const chunk of pending) {
					opening.sendAudio(chunk);
				}
				pending.length = 0;
			};
			return { stream: opening, recorder, flushPending };
		} catch (error) {
			stream?.cancel();
			await recorder.stop();
			// A socket that will not open is an STT failure; a mic-permission error
			// (recorder.start) is not, so only the transport failure is wrapped so
			// that `instanceof STTError` keeps working for connection loss.
			throw error instanceof SessionSocketError
				? sttStreamError({ reason: error.message, code: error.code })
				: error;
		}
	}

	/**
	 * Whether a transcript is the avatar's own speech heard by the microphone.
	 *
	 * With an always-on mic and server-side endpointing, un-cancelled echo is
	 * not merely noise: the transcript is answered by the LLM, which speaks
	 * again, which is transcribed again. Acoustic echo cancellation handles
	 * most of it, but this second check makes the loop structurally impossible
	 * even on a device whose AEC is poor — and it is cheap here because the SDK
	 * already knows exactly what the avatar said.
	 */
	private isEchoOfAvatar(text: string): boolean {
		const candidate = normalizeForEchoCompare(text);
		if (candidate.length === 0) return false;

		// Discarding a genuine short reply is worse than letting one short echo
		// through: the user is left with no response at all and no way to tell
		// why. See ECHO_MIN_TOKENS.
		if (candidate.split(' ').filter(Boolean).length < ECHO_MIN_TOKENS) return false;

		return this.spokenHistory.some(
			(spoken) => similarity(candidate, spoken) >= ECHO_SIMILARITY_THRESHOLD
		);
	}

	/** Records what the avatar is about to say, for echo rejection. */
	private rememberSpoken(message: string): void {
		const normalized = normalizeForEchoCompare(message);
		if (normalized.length === 0) return;

		this.spokenHistory.push(normalized);
		if (this.spokenHistory.length > ECHO_HISTORY_SIZE) {
			this.spokenHistory.shift();
		}
	}

	/**
	 * Classic path: buffer the whole utterance, then send it as one `stt.request`
	 * frame over the session WebSocket on stop.
	 */
	private async startRecordedSTT(timeout?: number): Promise<void> {
		this.setChatState(ChatState.RECORDING);
		try {
			// WavRecorder handles getUserMedia internally for cross-browser WAV encoding
			// Use 16000Hz sample rate for optimal STT processing (resampled via OfflineAudioContext)
			this.sttRecorder = new WavRecorder({ targetSampleRate: 16000 });
			await this.sttRecorder.start();

			if (timeout && timeout > 0) {
				this.sttTimeoutHandle = setTimeout(async () => {
					this.sttTimeoutHandle = null;
					if (this.sttRecorder?.isRecording()) {
						// Auto-stop and save the audio file for later use by stopProcessSTT
						try {
							this.sttTimeoutAudioFile = await this.sttRecorder.stop();
						} catch {
							this.sttTimeoutAudioFile = null;
							this.setChatState(null, ChatState.RECORDING);
						}
						this.sttRecorder = null;
					}
				}, timeout);
			}
		} catch (error) {
			this.setChatState(null, ChatState.RECORDING);
			this.sttRecorder = null;
			throw error;
		}
	}

	/**
	 * Result of STT processing including transcribed text and recorded audio.
	 */
	public lastRecordedAudioFile: File | null = null;

	/**
	 * Stops STT recording and resolves with the transcript.
	 *
	 * Sends the recorded WAV as a single `stt.request` over the session WebSocket.
	 *
	 * @param language Language code (e.g. 'ko'). Defaults to the `language` given
	 *   to {@link startProcessSTT}.
	 * @returns Promise resolving to the transcribed text.
	 * @throws STTError if the request fails.
	 * @throws Error if not currently recording.
	 */
	async stopProcessSTT(language: string | undefined = this.sttLanguage): Promise<string> {
		const span = this.tracer.begin('stt');
		try {
			const text = await this.finishProcessSTT(language, span);
			span.first();
			return text;
		} catch (error) {
			span.fail('error');
			throw error;
		}
	}

	private async finishProcessSTT(language: string | undefined, span: TraceSpan): Promise<string> {
		if (this.sttTimeoutHandle) {
			clearTimeout(this.sttTimeoutHandle);
			this.sttTimeoutHandle = null;
		}

		this.setChatState(null, ChatState.RECORDING);

		let audioFile: File;

		// Check if we have a saved audio file from timeout
		if (this.sttTimeoutAudioFile) {
			audioFile = this.sttTimeoutAudioFile;
			this.sttTimeoutAudioFile = null;
		} else if (this.sttRecorder?.isRecording()) {
			// Normal case: stop the active recorder
			audioFile = await this.sttRecorder.stop();
			this.sttRecorder = null;
		} else if (this.sttRecorder) {
			// Recorder exists but not recording (shouldn't happen normally)
			this.sttRecorder = null;
			throw new Error('STT recording is not in progress');
		} else {
			throw new Error('STT recording has not been started');
		}

		// Store the audio file for playback
		this.lastRecordedAudioFile = audioFile;

		return await this.transcribeOverSocket(audioFile, language, span);
	}

	/**
	 * Checks if STT recording is currently in progress or has audio pending processing.
	 * @returns True if recording is active or audio is pending from timeout.
	 */
	isSTTRecording(): boolean {
		return (
			(this.sttRecorder?.isRecording() ?? false) ||
			this.realtimeSttAbort !== null ||
			this.sttTimeoutAudioFile !== null
		);
	}

	/**
	 * Resizes the avatar video canvas on the remote renderer.
	 * @param width Target width in CSS pixels.
	 * @param height Target height in CSS pixels.
	 */
	changeSize(width: number, height: number) {
		this.perso?.changeSize(width, height);
	}

	/**
	 * Cancels the TTS and STF work in flight, clears the remote speech buffer,
	 * and resets the chat states to idle. Calls already in flight stay cancelled;
	 * calls made afterwards speak as usual. A `processLLM()` stream keeps going:
	 * abort the `signal` passed to it.
	 */
	async clearBuffer() {
		// clearBuffer stops synthesis and playback, not a caller-driven LLM
		// iteration or an in-flight STT request, so only those nodes are cancelled.
		this.tracer.cancelOpen(['tts', 'stf', 'ttstf']);
		try {
			this.perso?.clearBuffer();
		} catch {
			// A dead control channel means the remote buffer is already moot, and the
			// caller asked to stop speech rather than to hear about transport. The
			// local cancellation below is the part that still has to run.
		}
		// Barge-in also stops any WebSocket synthesis in flight right away rather
		// than waiting for the next tts.chunk to notice the cancellation: the server
		// may have nothing more to send, which would leave processTTS pending and a
		// streaming consumer blocked on its next chunk.
		// cancel() is idempotent and settles the request, which drops it from the set.
		for (const request of [...this.activeTtsRequests]) {
			request.cancel();
		}

		// Barge-in also applies to an open streaming STF turn: cancel drops the
		// queued audio and tells the server to discard what it has buffered. A
		// live turn still waiting for its first chunk has no stream yet, so its
		// pull loop is released through the cancellation hooks.
		this.cancelActiveStfStream();
		for (const cancelCall of this.callCancels) {
			cancelCall();
		}

		this.resetChatState();
		// A realtime cycle survives barge-in, so it is still recording.
		if (this.realtimeSttAbort) this.setChatState(ChatState.RECORDING);
	}

	/**
	 * Assigns the remote video stream to a DOM video tag.
	 * @param element Target video element.
	 */
	setSrc(element: HTMLVideoElement) {
		element.srcObject = this.getRemoteStream() ?? null;
	}

	/**
	 * Returns the first remote stream exposed by the Perso renderer.
	 * @returns Remote `MediaStream`.
	 */
	getRemoteStream() {
		return this.perso?.getStream();
	}

	/**
	 * Gracefully closes the session and remote connection.
	 *
	 * `onClose` subscribers receive `true`, unless the session already closed:
	 * if the server, the network or a connection timeout closed it first, they
	 * received `false` then and are not called again. The connection is
	 * released either way.
	 */
	stopSession() {
		this.close();
	}

	/**
	 * Subscribes to Perso status events and notifies the caller when the session
	 * closes (distinguishing manual/automatic closure).
	 *
	 * Called once per session, with the reason it first closed: `true` for
	 * `stopSession()`, `false` when the server, the network or a connection
	 * timeout closed it first. A `stopSession()` after that does not call it
	 * again, so clean up on every call rather than only on `true`. Subscribe
	 * before the session closes: the call is not replayed.
	 *
	 * In non-WebRTC mode (perso is null), the callback is never invoked and a
	 * no-op unsubscribe is returned. Use `setErrorHandler` to detect session
	 * termination caused by heartbeat failure instead.
	 *
	 * @param callback Invoked once: `true` when closed by `stopSession()`, `false` otherwise.
	 * @returns Function to unsubscribe the listener.
	 */
	onClose(callback: (manualClosed: boolean) => void) {
		if (!this.perso) {
			return () => {};
		}
		return this.perso.subscribeStatus((event: CustomEvent) => {
			if (event.detail != null && event.detail.live === false) {
				callback(event.detail.code === 200);
			}
		});
	}

	/**
	 * Subscribes to chat-state updates.
	 * @param callback Handler receiving the active state set.
	 * @returns Function to unsubscribe.
	 */
	subscribeChatStates(callback: (chatStates: Set<ChatState>) => void) {
		const wrapper = (e: CustomEvent) => {
			callback(e.detail.status);
		};
		this.chatStatesHandler.addEventListener('status', wrapper as EventListener);
		return () => {
			this.chatStatesHandler.removeEventListener('status', wrapper as EventListener);
		};
	}

	/**
	 * Subscribes to chat-log updates (most recent message first).
	 * @param callback Handler receiving the full chat log snapshot.
	 * @returns Function to unsubscribe.
	 */
	subscribeChatLog(callback: (chatLog: Array<Chat>) => void) {
		const wrapper = (e: CustomEvent) => {
			callback(e.detail.chatLog);
		};
		this.chatLogHandler.addEventListener('chatLog', wrapper as EventListener);
		return () => {
			this.chatLogHandler.removeEventListener('chatLog', wrapper as EventListener);
		};
	}

	/**
	 * Allows UI code to react to LLM/streaming errors.
	 * @param callback Handler receiving the raised error.
	 * @returns Function to unsubscribe.
	 */
	setErrorHandler(callback: (error: Error) => void) {
		const wrapper = (e: CustomEvent) => {
			callback(e.detail.error);
		};
		this.errorHandler.addEventListener('error', wrapper as EventListener);
		return () => {
			this.errorHandler.removeEventListener('error', wrapper as EventListener);
		};
	}

	/**
	 * @returns Session identifier assigned by the backend.
	 */
	getSessionId() {
		return this.sessionId;
	}


	/**
	 * Registers a downstream call for barge-in. clearBuffer() and close() fire
	 * it, and the call's post-await checks read it, so a call interrupted during
	 * an await stays silent even though calls made later speak.
	 */
	private openCallCancel(): CallCancel {
		let fired = false;
		let fire!: () => void;
		const signal = new Promise<void>((resolve) => {
			fire = () => {
				fired = true;
				resolve();
			};
		});
		this.callCancels.add(fire);
		return {
			stopped: () => fired || this.closed,
			signal,
			release: () => {
				this.callCancels.delete(fire);
			}
		};
	}

	/**
	 * Filters/sanitizes text and sends it to Perso's TTSTF endpoint while toggling
	 * the ANALYZING chat state.
	 *
	 * Text-to-speech stays server-side by design: the client hands over text and
	 * the server pipeline owns synthesis and lip-sync. Client-side streaming STF
	 * exists only for audio the client itself holds (`processSTF`).
	 * @param message Assistant message to speak aloud.
	 */
	/**
	 * Sends one `ttstf` frame. Reports what happened so {@link processTTSTF} can
	 * time the speech.
	 */
	private processTTSTFInternal(message: string): 'sent' | 'empty' | 'failed' {
		const filteredMessage = removeEmoji(message).trim();
		if (filteredMessage.length === 0) {
			return 'empty';
		}

		// Recorded before playback starts so an echo of this line arriving on an
		// always-on microphone can be recognised and discarded.
		this.rememberSpoken(filteredMessage);

		if (!this.perso) return 'empty';

		this.setChatState(ChatState.ANALYZING);
		try {
			this.perso.ttstf(filteredMessage);
			this.turnSentSinceReset = true;
			return 'sent';
		} catch (error) {
			// A frame that never left cannot be answered, so the `stf` response that
			// would release ANALYZING is not coming. Reported rather than rethrown,
			// so processTTSTF() keeps its fire-and-forget contract.
			this.setChatState(null, ChatState.ANALYZING);
			this.setError(
				error instanceof STFError
					? error
					: new STFError(
							`failed to send "ttstf": ${error instanceof Error ? error.message : String(error)}`,
							'channel_closed'
						)
			);
			return 'failed';
		}
	}

	/**
	 * Adds an entry at the top of the chat log and notifies subscribers.
	 * @param message Text to store.
	 * @param isUser Whether the entry was produced by the user.
	 */
	private addMessageToChatLog(message: string, isUser: boolean) {
		this.chatLog = [{ text: message, isUser, timestamp: new Date() }, ...this.chatLog];

		this.chatLogHandler.dispatchEvent(
			new CustomEvent('chatLog', {
				detail: {
					chatLog: this.chatLog
				}
			})
		);
	}

	/**
	 * Adjusts the internal reference-counted chat-state map and emits changes as
	 * needed.
	 * @param add State(s) to activate/increment.
	 * @param remove State(s) to deactivate/decrement.
	 */
	private setChatState(
		add: ChatState | Array<ChatState> | null = null,
		remove: ChatState | Array<ChatState> | null = null
	) {
		const newChatStateMap = new Map(this.chatStateMap);

		function addChatState(chatState: ChatState) {
			if (chatState === ChatState.ANALYZING) {
				newChatStateMap.set(chatState, (newChatStateMap.get(chatState) || 0) + 1);
			} else {
				newChatStateMap.set(chatState, 1);
			}
		}

		function removeChatState(chatState: ChatState) {
			if (chatState === ChatState.ANALYZING) {
				newChatStateMap.set(chatState, Math.max((newChatStateMap.get(chatState) || 0) - 1, 0));
			} else {
				newChatStateMap.set(chatState, 0);
			}
		}

		if (add != null) {
			if (add instanceof Array) {
				for (let chatState of add) {
					addChatState(chatState);
				}
			} else {
				addChatState(add);
			}
		}

		if (remove != null) {
			if (remove instanceof Array) {
				for (let chatState of remove) {
					removeChatState(chatState);
				}
			} else {
				removeChatState(remove);
			}
		}

		const prevChatStateSet = this.exchangeChatStateMapToSet(this.chatStateMap);
		const newChatStateSet = this.exchangeChatStateMapToSet(newChatStateMap);

		this.chatStateMap = newChatStateMap;

		if (!this.isEqualChatStateMap(prevChatStateSet, newChatStateSet)) {
			this.dispatchChatState(newChatStateSet);
		}
	}

	/**
	 * Resets all chat states to an idle baseline and emits the update.
	 */
	/**
	 * Releases a state a call added, unless resetChatState() ran since: the
	 * reset already dropped that call's hold, and releasing again would take
	 * away a newer call's hold instead.
	 * @param epoch {@link chatStateEpoch} read when the state was added.
	 */
	private releaseChatState(state: ChatState, epoch: number): void {
		if (epoch === this.chatStateEpoch) this.setChatState(null, state);
	}

	private resetChatState() {
		this.chatStateEpoch++;
		this.turnSentSinceReset = false;
		this.chatStateMap = new Map([
			[ChatState.RECORDING, 0],
			[ChatState.LLM, 0],
			[ChatState.ANALYZING, 0],
			[ChatState.SPEAKING, 0],
			[ChatState.TTS, 0]
		]);
		this.dispatchChatState(this.exchangeChatStateMapToSet(this.chatStateMap));
	}

	/**
	 * Converts the ref-counted map into a set of active chat states.
	 * @param state Current state map.
	 * @returns Set of states whose count is > 0.
	 */
	private exchangeChatStateMapToSet(state: Map<ChatState, number>): Set<ChatState> {
		const chatStateSet = new Set<ChatState>();
		for (const chatState of state) {
			if (chatState[1] > 0) {
				chatStateSet.add(chatState[0]);
			}
		}
		return chatStateSet;
	}

	/**
	 * Broadcasts chat-state updates via the internal EventTarget.
	 * @param newChatStateSet Active state set.
	 */
	private dispatchChatState(newChatStateSet: Set<ChatState>) {
		this.chatStatesHandler.dispatchEvent(
			new CustomEvent('status', {
				detail: {
					status: newChatStateSet
				}
			})
		);
	}

	/**
	 * Compares two chat-state sets for equality.
	 */
	private isEqualChatStateMap(a: Set<ChatState>, b: Set<ChatState>) {
		if (a.size !== b.size) return false;
		for (const val of a) {
			if (a.has(val) !== b.has(val)) return false;
		}

		return true;
	}

	/**
	 * Sends a SESSION_LOG event for the current session.
	 * @param detail Optional event description. Strings are sent as-is; objects are JSON-stringified.
	 */
	async logSessionEvent(detail?: string | Record<string, unknown>): Promise<void> {
		const detailStr = typeof detail === 'object' ? JSON.stringify(detail) : detail;
		this.appLogsSent = true;
		await PersoUtil.sessionEvent(this.apiServer, this.sessionId, SessionEvent.SESSION_LOG, detailStr);
	}

	/**
	 * Emits an error event for UI subscribers.
	 */
	private setError(error: Error) {
		this.errorHandler.dispatchEvent(
			new CustomEvent('error', {
				detail: {
					error: error
				}
			})
		);
	}

	/**
	 * Gracefully closes the underlying Perso connection on behalf of the session.
	 */
	private close() {
		this.closed = true;
		this.stopHeartbeat();
		this.speechOnset.stop();
		this.tracer.stop();
		// Ahead of the socket's close notice, so the cycle ends as a stop rather
		// than as a lost connection.
		this.realtimeSttAbort?.(
			sttStreamError({ reason: 'Session stopped', code: SESSION_SOCKET_CODE.DISPOSED })
		);
		// Same for TTS: a cancelled synthesis resolves quietly, where the close
		// notice would report it as a failure.
		for (const request of [...this.activeTtsRequests]) {
			request.cancel();
		}
		// Kept, not cleared: a cleared reference makes getSocket() open a fresh
		// socket for this dead session. The closed one rejects every later use.
		// getSocket(), not `this.socket?.`: a session that never used its socket
		// needs a closed one too. Building it does not connect.
		this.getSocket().close();
		// Cancel before the channel goes away, so the server is not left holding
		// a streaming turn it thinks is still filling. `closed` stops queued
		// turns from reopening on the closing channel, and the cancellation
		// hooks release live turns still waiting for their first chunk.
		this.cancelActiveStfStream();
		for (const cancelCall of this.callCancels) {
			cancelCall();
		}
		this.perso?.closeSelf();
	}

	private startHeartbeat() {
		const sendHeartbeat = async () => {
			try {
				await PersoUtil.sessionEvent(this.apiServer, this.sessionId, SessionEvent.SESSION_DURING);
				if (this.heartbeatIntervalId !== null) {
					this.heartbeatIntervalId = setTimeout(sendHeartbeat, HEARTBEAT_INTERVAL_MS);
				}
			} catch (error) {
				if (error instanceof ApiError) {
					this.setError(error);
				} else {
					this.setError(error instanceof Error ? error : new Error(String(error)));
				}
				this.close();
			}
		};
		this.heartbeatIntervalId = setTimeout(sendHeartbeat, HEARTBEAT_INTERVAL_MS);
	}

	private stopHeartbeat() {
		if (this.heartbeatIntervalId !== null) {
			clearTimeout(this.heartbeatIntervalId);
			this.heartbeatIntervalId = null;
		}
	}

}

/**
 * Forwards `next`/`throw`/`return` to `inner` and marks the span from each
 * result: the first chunk closes it, an error chunk fails it.
 */
function observeChunks(
	inner: AsyncGenerator<LLMStreamChunk>,
	span: TraceSpan
): AsyncIterableIterator<LLMStreamChunk> {
	const mark = async (step: Promise<IteratorResult<LLMStreamChunk>>) => {
		const result = await step;
		if (!result.done) {
			if (result.value.type === 'error') span.fail('error');
			else span.first();
		}
		return result;
	};
	return {
		next: (value?: unknown) => mark(inner.next(value)),
		throw: (error?: unknown) => mark(inner.throw(error)),
		return: (value?: unknown) => mark(inner.return(value as void)),
		[Symbol.asyncIterator]() {
			return this;
		}
	};
}

/**
 * Creates a Session with SDK-driven STT/TTS: the SDK exchanges speech with the
 * server over the session WebSocket and only receives audio over WebRTC, unless
 * an experimental option sends a microphone.
 *
 * @param experimental Options of experimental features, read by the feature
 *   that owns each key; unknown keys are ignored.
 */
export async function createSession(
	apiServer: string,
	sessionId: string,
	width: number,
	height: number,
	clientTools: Array<ChatTool> | null | undefined,
	videoCodec?: VideoCodec,
	experimental?: Record<string, unknown>
): Promise<Session> {
	// The removed (…, enableVoiceChat, clientTools) form puts a boolean here in
	// JavaScript; fail with the reason rather than deep inside processLLM. A
	// missing list means no tools (1.8.x passed it on, and processLLM() then
	// failed with a TypeError).
	if (typeof clientTools === 'boolean') {
		throw new TypeError(
			'createSession: the enableVoiceChat overload was removed in 2.0.0; pass clientTools as an array. See "Migrating from 1.8.x".'
		);
	}
	if (clientTools != null && !Array.isArray(clientTools)) {
		throw new TypeError('createSession: clientTools must be an array of ChatTool.');
	}
	const vad = readVadOptions(experimental);
	const perso = await Perso.create(apiServer, sessionId, width, height, videoCodec, vad?.microphone);
	reportClientInfo(apiServer, sessionId);
	if (perso && vad?.onEvent) listenVadEvents(perso, vad.onEvent);
	return new Session(apiServer, sessionId, perso, clientTools ?? []);
}

/**
 * Fire-and-forget: a failed diagnostics log must never fail session creation.
 */
function reportClientInfo(apiServer: string, sessionId: string): void {
	getClientInfo()
		.then((info) =>
			PersoUtil.sessionEvent(apiServer, sessionId, SessionEvent.SESSION_LOG, JSON.stringify(info))
		)
		.catch(() => {});
}

/**
 * Reduces a transcript to the form used for echo comparison: lowercase, no
 * punctuation, single-spaced. The recognizer and the TTS input differ in
 * exactly those respects for the same sentence.
 */
function normalizeForEchoCompare(text: string): string {
	return removeEmoji(text)
		.toLowerCase()
		.replace(/[.,!?;:'"()[\]{}<>~\-–—…]/g, '')
		.replace(/\s+/g, ' ')
		.trim();
}

/**
 * Token-overlap ratio between two normalized transcripts, in [0, 1].
 *
 * Deliberately not an edit distance: recognition of the avatar's own audio
 * tends to drop or mangle whole words rather than individual characters, and
 * an overlap ratio degrades gracefully under that. Measured against the
 * shorter side so a truncated echo of a long sentence still scores high.
 */
function similarity(a: string, b: string): number {
	if (a === b) return 1;

	const aTokens = a.split(' ').filter(Boolean);
	const bTokens = new Set(b.split(' ').filter(Boolean));
	if (aTokens.length === 0 || bTokens.size === 0) return 0;

	let shared = 0;
	for (const token of aTokens) {
		if (bTokens.has(token)) shared++;
	}

	return shared / Math.min(aTokens.length, bTokens.size);
}
