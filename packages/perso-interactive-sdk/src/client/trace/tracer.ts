/**
 * Internal pipeline-latency tracer. Not exported from the package.
 *
 * Each traced public call becomes one node holding its start time and the
 * time to its first result. Nodes are never linked to each other: the back
 * office rebuilds the pipeline from the start order (`seq`) and start time.
 * Every method swallows its own errors so a tracing bug can never change the
 * behavior of the public API it observes.
 */

export type TraceType = 'stt' | 'llm' | 'tts' | 'stf' | 'ttstf';
export type TraceError = 'cancelled' | 'timeout' | 'error';

export interface TraceNode {
	id: string;
	type: TraceType;
	firstMs?: number;
	netMs?: number;
	error?: TraceError;
}

export interface TracerOptions {
	/** Delivers one serialized batch. Rejections and throws are ignored. */
	send: (detail: string) => Promise<unknown> | void;
	/** Monotonic clock in ms; defaults to `performance.now()`. */
	now?: () => number;
	/** Epoch ms of `now() === 0`; defaults to `performance.timeOrigin`. */
	timeOrigin?: number;
}

/** A node still waiting for its first result. */
export interface TraceSpan {
	readonly type: TraceType;
	/** Closes the node with the time from begin to now as `firstMs`. */
	first(): void;
	/** Closes the node with an error code and no `firstMs`. */
	fail(error: TraceError): void;
	/** Closes the node without `firstMs` when the result cannot be measured. */
	skip(): void;
	/**
	 * Ties a WebSocket request id to this node so `netMs` can be measured from
	 * the request send to the first frame with the same id. Call before sending.
	 */
	bind(requestId: string): void;
	/** Whether the node is still waiting for its first result. */
	isOpen(): boolean;
}

/** Associates a public call's options object with its node, for code that only sees the options. */
const spansByOptions = new WeakMap<object, TraceSpan>();

/** Records which node an options object belongs to. Internal; not exported from the package. */
export function attachSpan(options: object, span: TraceSpan): void {
	// A JS caller can pass a primitive, which a WeakMap rejects; that call goes untraced.
	if (typeof options !== 'object' || options === null) return;
	spansByOptions.set(options, span);
}

/**
 * Hands over the node attached by {@link attachSpan}, if any, and forgets it,
 * so an options object reused across sessions does not keep a closed one alive.
 */
export function takeSpan(options: object): TraceSpan | undefined {
	if (typeof options !== 'object' || options === null) return undefined;
	const span = spansByOptions.get(options);
	spansByOptions.delete(options);
	return span;
}

/**
 * Forgets the node attached by {@link attachSpan} when it is still `span`, so
 * a call ending early does not drop a later call's node on shared options.
 */
export function releaseSpan(options: object, span: TraceSpan): void {
	if (typeof options !== 'object' || options === null) return;
	if (spansByOptions.get(options) === span) spansByOptions.delete(options);
}

/** A node that is already closed: every call is a no-op. */
function closedSpan(type: TraceType): TraceSpan {
	const noop = () => {};
	return { type, first: noop, fail: noop, skip: noop, bind: noop, isOpen: () => false };
}

const BATCH_TYPE = 'pipeline_latency';
/** Quiet time after the last closed node before a batch is sent. */
const IDLE_FLUSH_MS = 2000;
/** Longest a closed node waits in the buffer; also the open-node lifetime. */
const MAX_WAIT_MS = 30000;

interface OpenSpan extends TraceSpan {
	close(update: Partial<TraceNode>): void;
}

export class Tracer {
	private readonly send: TracerOptions['send'];
	private readonly now: () => number;
	private readonly timeOrigin: number;

	private seq = 0;
	private stopped = false;
	private readonly open = new Set<OpenSpan>();
	/** Request id -> node and its send time, until the first frame or the node closes. */
	private readonly requests = new Map<string, { node: TraceNode; sentAt: number | null }>();
	private buffer: TraceNode[] = [];
	private idleTimer: ReturnType<typeof setTimeout> | null = null;
	private maxWaitTimer: ReturnType<typeof setTimeout> | null = null;

	constructor(options: TracerOptions) {
		this.send = options.send;
		this.now = options.now ?? (() => performance.now());
		this.timeOrigin = options.timeOrigin ?? performance.timeOrigin;
	}

	/**
	 * Starts a node. Synchronous on purpose: with no `await` between reading
	 * and bumping `seq`, concurrent calls still get unique, ordered numbers.
	 * Like every other method it never throws; a node that cannot start is
	 * handed back already closed.
	 */
	begin(type: TraceType): TraceSpan {
		if (this.stopped) return closedSpan(type);
		try {
			return this.openSpan(type);
		} catch {
			return closedSpan(type);
		}
	}

	private openSpan(type: TraceType): TraceSpan {
		const start = this.now();
		const node: TraceNode = {
			id: `${Math.round(this.timeOrigin + start)}_${++this.seq}`,
			type
		};
		let closed = false;
		let lifetime: ReturnType<typeof setTimeout> | null = null;
		const requestIds: string[] = [];

		const span: OpenSpan = {
			type,
			close: (update) => {
				if (closed) return;
				closed = true;
				if (lifetime !== null) clearTimeout(lifetime);
				this.open.delete(span);
				for (const requestId of requestIds) this.requests.delete(requestId);
				this.accept({ ...node, ...update });
			},
			first: () => this.guard(() => span.close({ firstMs: Math.round(this.now() - start) })),
			fail: (error) => this.guard(() => span.close({ error })),
			skip: () => this.guard(() => span.close({})),
			isOpen: () => !closed,
			bind: (requestId) =>
				this.guard(() => {
					if (closed) return;
					requestIds.push(requestId);
					this.requests.set(requestId, { node, sentAt: null });
				})
		};

		// Timer first: if it cannot be set, the span never joins `open`, so no
		// caller-less node is left for cancelOpen() or stop() to pick up.
		lifetime = setTimeout(() => this.guard(() => span.close({ error: 'timeout' })), MAX_WAIT_MS);
		this.open.add(span);
		return span;
	}

	/** Closes every open node of the given types as `cancelled`. */
	cancelOpen(types: readonly TraceType[]): void {
		this.guard(() => {
			for (const span of [...this.open]) {
				if (types.includes(span.type)) span.close({ error: 'cancelled' });
			}
		});
	}

	/** Notes that a bound request frame left the client. */
	markSent(requestId: string): void {
		this.guard(() => {
			const entry = this.requests.get(requestId);
			if (entry && entry.sentAt === null) entry.sentAt = this.now();
		});
	}

	/** Records `netMs` on the first frame received for a bound, already-sent request. */
	markFrame(requestId: string): void {
		this.guard(() => {
			const entry = this.requests.get(requestId);
			if (!entry || entry.sentAt === null) return;
			this.requests.delete(requestId);
			entry.node.netMs ??= Math.round(this.now() - entry.sentAt);
		});
	}

	/**
	 * Sends the closed nodes still waiting for their quiet period, then stops
	 * for good: timers end and open nodes are dropped. Without the send, a
	 * session would lose every node closed since the last batch, usually its
	 * last 2-30 s of nodes.
	 */
	stop(): void {
		if (!this.stopped) this.flush();
		this.guard(() => {
			this.stopped = true;
			for (const span of [...this.open]) span.close({});
			this.open.clear();
			this.requests.clear();
			this.buffer = [];
			this.clearTimers();
		});
	}

	private accept(node: TraceNode): void {
		if (this.stopped) return;
		this.buffer.push(node);
		if (this.maxWaitTimer === null) {
			this.maxWaitTimer = setTimeout(() => this.flush(), MAX_WAIT_MS);
		}
		if (this.idleTimer !== null) clearTimeout(this.idleTimer);
		this.idleTimer = setTimeout(() => this.flush(), IDLE_FLUSH_MS);
	}

	private flush(): void {
		this.guard(() => {
			const nodes = this.buffer;
			this.buffer = [];
			this.clearTimers();
			if (nodes.length === 0) return;
			const pending = this.send(JSON.stringify({ type: BATCH_TYPE, nodes }));
			if (pending && typeof pending.catch === 'function') {
				pending.catch(() => {});
			}
		});
	}

	private clearTimers(): void {
		if (this.idleTimer !== null) clearTimeout(this.idleTimer);
		if (this.maxWaitTimer !== null) clearTimeout(this.maxWaitTimer);
		this.idleTimer = null;
		this.maxWaitTimer = null;
	}

	private guard(fn: () => void): void {
		try {
			fn();
		} catch {
			// Tracing must never affect the traced call; a lost node is acceptable.
		}
	}
}
