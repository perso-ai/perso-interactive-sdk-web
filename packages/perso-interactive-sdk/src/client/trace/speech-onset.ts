/**
 * Detects when the avatar starts speaking, for the stf and ttstf latency
 * nodes. Internal; not exported from the package.
 *
 * It polls the decoded remote audio level and closes the waiting node at the
 * first poll that hears speech. It only measures a node that starts in
 * silence, with no earlier speech still playing, no other node waiting and the
 * tab visible: when audio is already playing the next utterance runs on
 * without a gap, so its start cannot be heard. A hidden tab throttles polling,
 * so its onset would be recorded late.
 *
 * Polling runs only while a node waits (normally under two seconds) and is
 * never awaited by the public call it times, so it cannot delay that call.
 * Each waiting node reads one `getStats()` at a time; when the waiting node
 * changes, the previous node's read may still be in flight once, and its
 * result is dropped.
 */
import type { TraceSpan } from './tracer';

/**
 * `audioLevel` (0..1, linear) at or above which the avatar counts as speaking.
 * Measured on stable 2026-11-25: silence reads 0.00003 (one LSB), speech peaks
 * near 0.97, and every threshold from 0.001 to 0.05 picked the same onset.
 */
export const SPEECH_LEVEL_THRESHOLD = 0.01;
/**
 * Poll interval. Chrome caches `getStats()` for about 50ms and refreshes
 * `audioLevel` about every 100ms, so the onset is recorded late by roughly the
 * refresh period plus this interval plus the `getStats()` reply time, with no
 * fixed bound. In 4 samples against the decoded audio on Chrome it was 21-75ms
 * late.
 */
export const ONSET_POLL_MS = 50;

/** Resolves the current remote audio level, or `null` when it cannot be read. */
export type AudioLevelReader = () => Promise<number | null>;

export class SpeechOnsetDetector {
	private waiting: TraceSpan | null = null;
	private timer: ReturnType<typeof setTimeout> | null = null;

	/**
	 * @param speechPlaying Whether earlier speech is still being played. One
	 * silent reading cannot tell a pause between sentences from the end of
	 * speech, so a node started during that speech would claim its next sentence.
	 */
	constructor(
		private readonly readLevel: AudioLevelReader,
		private readonly speechPlaying: () => boolean = () => false
	) {}

	/** Starts timing a node to the first audible speech, or closes it unmeasured. */
	watch(span: TraceSpan): void {
		// Runs inside the public call that sent the audio, so it must never throw.
		try {
			this.start(span);
		} catch {
			span.skip();
			this.stop();
		}
	}

	private start(span: TraceSpan): void {
		// Synchronous on purpose: call order, not read timing, decides who is measured.
		if (this.waiting?.isOpen()) {
			span.skip();
			return;
		}
		this.stop();
		// A hidden tab throttles the poll to a second or more, so the onset would be late.
		if (this.speechPlaying() || isHidden()) {
			span.skip();
			return;
		}
		this.waiting = span;
		listenVisibility(this.onVisibility, true);
		void this.check(span, true);
	}

	/** Stops polling and leaves any waiting node to the tracer's own cleanup. */
	stop(): void {
		if (this.timer !== null) clearTimeout(this.timer);
		this.timer = null;
		this.waiting = null;
		listenVisibility(this.onVisibility, false);
	}

	/** A node that was hidden at any point while waiting may have been polled late. */
	private readonly onVisibility = (): void => {
		if (!isHidden() || this.waiting === null) return;
		this.waiting.skip();
		this.stop();
	};

	/** Whether `span` no longer needs reads; a node closed elsewhere also ends the wait. */
	private leftWaiting(span: TraceSpan): boolean {
		if (this.waiting !== span) return true;
		if (span.isOpen()) return false;
		this.stop();
		return true;
	}

	/** Reads once, then either closes the node or schedules the next read. */
	private async check(span: TraceSpan, initial: boolean): Promise<void> {
		// A node cancelled or timed out since the last poll needs no more reads.
		if (this.leftWaiting(span)) return;
		let level: number | null;
		try {
			level = await this.readLevel();
		} catch {
			level = null;
		}
		// The node may have been cancelled, timed out or replaced during the read.
		if (this.leftWaiting(span)) return;
		const speaking = level !== null && level >= SPEECH_LEVEL_THRESHOLD;
		if (level === null || (initial && speaking)) {
			span.skip();
			this.stop();
		} else if (speaking) {
			span.first();
			this.stop();
		} else {
			try {
				this.timer = setTimeout(() => void this.check(span, false), ONSET_POLL_MS);
			} catch {
				// Without a next poll there is nothing to wait with; close unmeasured.
				span.skip();
				this.stop();
			}
		}
	}
}

function isHidden(): boolean {
	return typeof document !== 'undefined' && document.visibilityState === 'hidden';
}

function listenVisibility(listener: () => void, on: boolean): void {
	if (typeof document === 'undefined') return;
	try {
		if (on) document.addEventListener('visibilitychange', listener);
		else document.removeEventListener('visibilitychange', listener);
	} catch {
		// Tracing must never affect the traced call. A failed add leaves the node
		// unguarded; a failed remove leaves a listener that does nothing once no
		// node waits.
	}
}

/**
 * Builds a reader over the peer connection's audio inbound-rtp stats. The
 * server never fills the RTP audio-level header extension, so sync-source
 * levels stay undefined; `getStats()` reports the level of the decoded audio.
 * Resolves `null` without a connection or `audioLevel`, and `0` before the
 * first audio packet arrives.
 */
export function audioLevelReader(
	getPeerConnection: () => RTCPeerConnection | null | undefined
): AudioLevelReader {
	return async () => {
		const pc = getPeerConnection();
		if (typeof pc?.getStats !== 'function') return null;
		let level: number | null = 0;
		(await pc.getStats()).forEach((report) => {
			if (report.type !== 'inbound-rtp' || report.kind !== 'audio' || level === null) return;
			level =
				typeof report.audioLevel === 'number' ? Math.max(level, report.audioLevel) : null;
		});
		return level;
	};
}
