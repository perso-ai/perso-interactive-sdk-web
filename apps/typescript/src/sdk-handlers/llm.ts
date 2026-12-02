import type { Session } from 'perso-interactive-sdk-web/client';

let reply = new AbortController();

async function synthesizeChunk(
	session: Session,
	chunk: string,
	signal: AbortSignal,
	options?: { skipSTF?: boolean }
): Promise<void> {
	if (signal.aborted) return;
	const audioBlob = await session.processTTS(chunk);
	if (signal.aborted) return;
	if (!audioBlob) {
		console.warn('TTS returned no audio for chunk');
		return;
	}
	if (!options?.skipSTF) {
		// The blob may be MP3 or WAV; processSTF detects the container from the bytes.
		await session.processSTF(audioBlob, chunk);
	}
}

/** Sequential: collects all LLM chunks first, then runs TTS/STF one by one. Simpler flow, useful for debugging. */
export async function runChatTurn(
	session: Session,
	text: string,
	options?: { skipSTF?: boolean }
): Promise<string> {
	const signal = reply.signal;
	const llmGenerator = session.processLLM({ message: text, signal });
	const messageChunks: string[] = [];
	let finished = false;

	for await (const chunk of llmGenerator) {
		if (chunk.type === 'message') {
			if (chunk.finish) finished = true;

			const newChunks = chunk.chunks.slice(messageChunks.length);
			messageChunks.push(...newChunks);
		} else if (chunk.type === 'error') {
			console.error('LLM error:', chunk.error);
			return '';
		}
	}

	if (!finished || messageChunks.length === 0) {
		console.warn('LLM returned empty response');
		return '';
	}

	const llmResponse = messageChunks.join('');

	for (const c of messageChunks) {
		if (c.trim().length === 0) continue;
		await synthesizeChunk(session, c, signal, options);
	}

	return llmResponse;
}

/** Streaming: enqueues TTS/STF via promise chain as LLM chunks arrive. Lower time-to-first-speech, suited for production. */
export async function runChatTurnStreaming(
	session: Session,
	text: string,
	options?: { skipSTF?: boolean }
): Promise<string> {
	const signal = reply.signal;
	const llmGenerator = session.processLLM({ message: text, signal });
	const messageChunks: string[] = [];
	let queue = Promise.resolve();
	let finished = false;

	for await (const chunk of llmGenerator) {
		if (chunk.type === 'message') {
			if (chunk.finish) finished = true;

			const newChunks = chunk.chunks.slice(messageChunks.length);
			messageChunks.push(...newChunks);

			for (const c of newChunks) {
				if (c.trim().length === 0) continue;
				queue = queue.then(() => synthesizeChunk(session, c, signal, options));
			}
		} else if (chunk.type === 'error') {
			console.error('LLM error:', chunk.error);
			return '';
		}
	}

	if (!finished || messageChunks.length === 0) {
		console.warn('LLM returned empty response');
		return '';
	}

	const llmResponse = messageChunks.join('');

	await queue;

	return llmResponse;
}

export async function sendChat(session: Session, message: string): Promise<string> {
	return runChatTurnStreaming(session, message);
}

export async function stopSpeech(session: Session): Promise<void> {
	// clearBuffer() stops only what the avatar is already saying. Aborting the
	// reply also ends the LLM stream and drops the sentences still queued here.
	reply.abort();
	reply = new AbortController();
	await session.clearBuffer();
}
