/**
 * ============================================================================
 * Example 5: API Integration — Compose APIs for Complete Conversation Flows
 * ============================================================================
 *
 * By combining individual APIs (LLM, TTS, STT, STF), you can implement
 * various conversation scenarios. This example covers the following
 * integration patterns:
 *
 * 1. Voice Chat (STT → LLM → TTS → STF): User speech → AI response → Avatar speaks
 * 2. Text Chat + Avatar Speech (LLM → TTS → STF): Text input → AI response → Avatar speaks
 * 3. Intro Message: Avatar greets when session starts
 * 4. Tool calling: the LLM invokes a client-side function mid-turn
 */

import {
	createSession,
	ChatState,
	ChatTool,
	type Session,
	type Chat,
	type LLMStreamChunk
} from 'perso-interactive-sdk-web/client';

// ─────────────────────────────────────────────────────────────────────────────
// Pattern 1: Voice Chat (STT → LLM → TTS → STF)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The most complete voice conversation pipeline.
 *
 * Flow:
 *   [Mic Recording] → STT(Text Conversion) → LLM(AI Response) → TTS(Speech Generation) → STF(Avatar Lip-sync)
 *
 * Since each step is manually controlled, you can process intermediate
 * results or skip specific steps.
 */
async function example_voiceChat_fullPipeline(session: Session) {
	// ── Step 1: STT — Convert user speech to text ───────────────────────

	await session.startProcessSTT(); // Start recording
	console.log('Recording... please speak.');

	// When the user finishes speaking (triggered by button click, etc.)
	const userText = await session.stopProcessSTT('en');

	if (userText.trim().length === 0) {
		console.warn('No speech was recognized.');
		return;
	}
	console.log('[User]', userText);

	// ── Step 2: LLM — Ask the AI and receive a response ────────────────

	const llmGenerator = session.processLLM({ message: userText });
	let aiResponse = '';

	for await (const chunk of llmGenerator) {
		if (chunk.type === 'message' && chunk.finish) {
			aiResponse = chunk.message;
		} else if (chunk.type === 'error') {
			console.error('LLM error:', chunk.error);
			return;
		}
	}

	if (aiResponse.trim().length === 0) {
		console.warn('AI returned an empty response.');
		return;
	}
	console.log('[AI]', aiResponse);

	// ── Step 3: TTS — Convert AI response to speech ────────────────────

	const audioBlob = await session.processTTS(aiResponse);

	if (!audioBlob) {
		console.warn('TTS conversion failed.');
		return;
	}

	// ── Step 4: STF — Avatar lip-sync with the speech ──────────────────

	// Passing audioBlob to STF makes the avatar move its mouth in sync with the audio.
	// The second parameter is an optional caption echoed on the server's `stf` response.
	try {
		await session.processSTF(audioBlob, aiResponse);
	} catch (error) {
		console.error('STF failed:', error); // STFError; processSTF() rejects on failure
		return;
	}

	console.log('Voice chat pipeline complete!');
}

// ─────────────────────────────────────────────────────────────────────────────
// Pattern 2: Text Chat + Avatar Speech (LLM → TTS → STF)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Receives text input, AI responds, and the avatar reads it aloud.
 *
 * Flow:
 *   [Text Input] → LLM(AI Response) → TTS(Speech Generation) → STF(Avatar Lip-sync)
 *
 * Simpler than voice chat since there's no STT step.
 */
async function example_textChat_withAvatar(session: Session, userMessage: string) {
	// Generate AI response with LLM. processLLM() throws on an empty message.
	const message = userMessage.trim();
	if (message.length === 0) return;
	const llmGenerator = session.processLLM({ message });
	let aiResponse = '';

	for await (const chunk of llmGenerator) {
		if (chunk.type === 'message' && chunk.finish) {
			aiResponse = chunk.message;
		} else if (chunk.type === 'error') {
			console.error('LLM error:', chunk.error);
			return;
		}
	}

	if (aiResponse.trim().length === 0) return;

	// Convert to speech with TTS
	const audioBlob = await session.processTTS(aiResponse);
	if (!audioBlob) return;

	// Avatar lip-sync with STF (rejects with STFError on failure)
	try {
		await session.processSTF(audioBlob, aiResponse);
	} catch (error) {
		console.error('STF failed:', error);
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// Pattern 3: Intro Message — Avatar greeting when session starts
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Sets the avatar to greet right after the session is created.
 * Use processTTSTF() to have the avatar speak a pre-prepared text in one
 * call, or construct a TTS → STF pipeline directly as shown below.
 *
 * You can use an introMessage issued from the server,
 * or specify a custom greeting.
 *
 * The greeting is not part of the LLM history: processLLM() remembers only its
 * own turns. If the LLM should know what the avatar said first, put it in the
 * prompt.
 */
async function example_introMessage(sessionId: string, introMessage: string) {
	const session = await createSession({ sessionId, width: 1080, height: 1920, clientTools: [] });

	// Connect avatar video to the video element
	const videoElement = document.querySelector('video') as HTMLVideoElement;
	session.setSrc(videoElement);

	// Wait briefly for session connection to stabilize, then play the greeting
	if (introMessage && introMessage.length > 0) {
		setTimeout(async () => {
			try {
				const audioBlob = await session.processTTS(introMessage);
				if (audioBlob) {
					await session.processSTF(audioBlob, introMessage); // rejects with STFError on failure
				}
			} catch (error) {
				console.error('Intro failed:', error);
			}
		}, 1000);
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// Pattern 4: Conversation Pipeline with Tool Calling
// ─────────────────────────────────────────────────────────────────────────────

/**
 * By registering ChatTools, the AI can invoke specific functions during conversation.
 *
 * Example: "What's the weather in Seoul?" → AI calls get_weather tool → Responds with the result
 *
 * Tool call execution + follow-up LLM calls are handled automatically inside
 * processLLM().
 */
async function example_pipeline_withTools(sessionId: string) {
	// ── 1) Define Tools ─────────────────────────────────────────────────

	const weatherTool = new ChatTool(
		'get_weather', // Tool name (identifier used when AI invokes it)
		'Gets the current weather for a given city', // Tool description (criteria for AI to decide when to use it)
		{
			// Parameter schema (JSON Schema format)
			type: 'object',
			properties: {
				city: {
					type: 'string',
					description: 'City name (e.g., Seoul, Tokyo)',
					examples: ['Seoul', 'Tokyo', 'New York']
				}
			},
			required: ['city']
		},
		// Tool execution function (this function runs when the AI invokes it)
		async (args: { city: string }) => {
			// In practice, you would call a weather API
			return {
				city: args.city,
				temperature: '22°C',
				condition: 'Sunny'
			};
		},
		false // executeOnly: false = AI generates a follow-up response including the result
	);

	// executeOnly parameter explanation:
	//   false (default): AI receives the tool result and responds in natural language.
	//     e.g., "The current temperature in Seoul is 22°C and it's sunny."
	//
	//   true: Only executes the tool without a follow-up AI response.
	//     e.g., Use for triggering UI actions like "Open settings screen".

	// ── 2) Create session with tools ────────────────────────────────────

	const session = await createSession({
		sessionId,
		width: 1080,
		height: 1920,
		clientTools: [weatherTool]
	});

	// ── 3) Start conversation ───────────────────────────────────────────

	// processLLM():
	//   1. Sends the message to the LLM
	//   2. AI decides to call the get_weather tool
	//   3. Executes the tool (the function defined above)
	//   4. Makes a follow-up LLM call including the result
	// Then speak the final response (Pattern 2).
	// The session's clientTools apply to every turn; pass `tools` only to override them.
	try {
		let reply = '';
		for await (const chunk of session.processLLM({ message: "What's the weather like in Seoul?" })) {
			if (chunk.type === 'error') throw chunk.error; // not reported to setErrorHandler()
			if (chunk.type === 'message' && chunk.finish) reply = chunk.message;
		}
		if (!reply) return;
		const audioBlob = await session.processTTS(reply);
		if (audioBlob) await session.processSTF(audioBlob, reply); // rejects on STF failure
	} catch (error) {
		console.error('Turn failed:', error);
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// Full Session Lifecycle (Init → Conversation → Teardown)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A comprehensive example showing the complete session lifecycle.
 *
 * 1. Session creation + event subscriptions
 * 2. Video binding
 * 3. Intro message
 * 4. Conversation
 * 5. Session teardown + cleanup
 */
async function example_fullLifecycle(
	sessionId: string,
	introMessage: string
) {
	// ── 1) Create Session ───────────────────────────────────────────────

	const session = await createSession({ sessionId, width: 1080, height: 1920, clientTools: [] });

	// ── 2) Subscribe to Events ──────────────────────────────────────────

	const unsubscribes: Array<() => void> = [];

	// Subscribe to chat log. Only processTTSTF() writes to it; the
	// processTTS() → processSTF() patterns in this file do not, so an app using
	// them keeps its own message list.
	unsubscribes.push(
		session.subscribeChatLog((chatLog: Array<Chat>) => {
			console.log('Chat log updated:', chatLog.length, 'messages');
		})
	);

	// Subscribe to state changes
	unsubscribes.push(
		session.subscribeChatStates((states: Set<ChatState>) => {
			console.log('Current state:', states.size === 0 ? 'Idle' : [...states].join(', '));
		})
	);

	// Error handler: failures reported after a call has returned (TTS, STF
	// server rejections). A dropped connection fires onClose() below instead,
	// and LLM failures arrive as `error` chunks from processLLM().
	unsubscribes.push(
		session.setErrorHandler((error: Error) => {
			console.error('SDK error:', error);
		})
	);

	// Detect session close
	unsubscribes.push(
		session.onClose((manualClosed: boolean) => {
			if (manualClosed) {
				console.log('User closed the session.');
			} else {
				console.log('Session was closed by the server.');
			}

			// Unsubscribe all
			unsubscribes.forEach((fn) => fn());
		})
	);

	// ── 3) Video Binding ────────────────────────────────────────────────

	const videoElement = document.querySelector('video') as HTMLVideoElement;
	session.setSrc(videoElement);

	// ── 4) Intro Message ────────────────────────────────────────────────

	if (introMessage && introMessage.length > 0) {
		setTimeout(async () => {
			try {
				const audioBlob = await session.processTTS(introMessage);
				if (audioBlob) {
					await session.processSTF(audioBlob, introMessage); // rejects with STFError on failure
				}
			} catch (error) {
				console.error('Intro failed:', error);
			}
		}, 1000);
	}

	// ── 5) Conversation (called based on user interaction) ──────────────

	// Text chat — see Pattern 2
	// await example_textChat_withAvatar(session, 'Hello!');

	// Voice chat — see Pattern 1
	// await example_voiceChat_fullPipeline(session);

	// ── 6) End Session ──────────────────────────────────────────────────

	// When the user clicks the "End" button:
	// session.stopSession();

	return session;
}

export {
	example_voiceChat_fullPipeline,
	example_textChat_withAvatar,
	example_introMessage,
	example_pipeline_withTools,
	example_fullLifecycle
};
