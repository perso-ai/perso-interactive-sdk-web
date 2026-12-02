/**
 * ============================================================================
 * Example 6: Interactive Agent — Let a Backoffice Agent Run the Conversation
 * ============================================================================
 *
 * A session created with an interactive agent runs every LLM turn on an agent
 * defined in the Perso AI backoffice, instead of an LLM type + prompt.
 *
 * 1. Server — create the session ID with the agent's ID
 * 2. Client — pass every tool the agent defines, then send text turns with
 *    processLLM()
 *
 * Session creation basics are in 00-session-creation.ts. processLLM() and
 * LLMError are covered in 01-llm.ts, and ChatTool in 05-pipeline.ts.
 */

import { createSessionId, getInteractiveAgentConfigs } from 'perso-interactive-sdk-web/server';

import { ChatTool, LLMError, createSession } from 'perso-interactive-sdk-web/client';
import type { Session } from 'perso-interactive-sdk-web/client';

// ─────────────────────────────────────────────────────────────────────────────
// Server-side: Create the Session ID
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Create a session whose LLM turns run on an interactive agent.
 *
 * An interactive agent is defined in the Perso AI backoffice and bundles its
 * own prompts, models and tool catalog. It takes the place of `llm_type` +
 * `prompt`; `document` and `mcp_servers` cannot be combined with it either.
 * TypeScript rejects those combinations at compile time, and plain JS gets a
 * TypeError before any request is made.
 *
 * The intro message comes from the agent entry, not from getIntroMessage().
 *
 * @param apiKey - API key (must be kept server-side only!)
 */
async function example_interactiveAgent(
	apiKey: string
): Promise<{ sessionId: string; introMessage: string }> {
	const agents = await getInteractiveAgentConfigs({ apiKey });
	if (agents.length === 0) throw new Error('No interactive agent is available for this key');
	const agent = agents[0];

	const sessionId = await createSessionId({
		apiKey,
		params: {
			using_stf_webrtc: true,
			model_style: 'your-model-style-name',
			tts_type: 'your-tts-type',
			stt_type: 'your-stt-type',
			interactive_agent_config: agent.interactiveagentconfig_id
		}
	});

	console.log(`Session created (agent "${agent.name}"):`, sessionId);
	return { sessionId, introMessage: agent.intro_message };
}

// ─────────────────────────────────────────────────────────────────────────────
// Client-side: Pass Every Tool the Agent Defines
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Client side of an agent session: pass every tool the agent defines.
 *
 * The server checks each tool the agent's config declares against the
 * `clientTools` you pass — same name, same parameter shape (property types,
 * `required`, `enum`, `additionalProperties`). A missing or different tool
 * stops the turn with an LLMError that processLLM() yields; its
 * `underlyingError.detail` lists each tool and the schema the agent expects.
 *
 * The agent also decides per call whether a tool call ends the turn
 * (`execute_only` on the tool call), so leave `executeOnly` at its default.
 */
async function example_interactiveAgentClient(
	sessionId: string
): Promise<Session> {
	const openProductPage = new ChatTool(
		'open_product_page',
		'Opens the product detail page',
		{
			type: 'object',
			properties: { productId: { type: 'string' } },
			required: ['productId'],
			additionalProperties: false
		},
		({ productId }: { productId: string }) => {
			window.location.hash = `#product-${productId}`;
			return { ok: true };
		}
	);

	const session = await createSession({
		sessionId,
		width: 1080,
		height: 1920,
		clientTools: [openProductPage]
	});

	// Text turns go through processLLM().
	for await (const chunk of session.processLLM({ message: 'Show me this product' })) {
		if (chunk.type === 'error' && chunk.error instanceof LLMError) {
			const cause = chunk.error.underlyingError;
			console.error('Agent turn failed:', 'detail' in cause ? cause.detail : cause.description);
		}
	}
	return session;
}

export {
	example_interactiveAgent,
	example_interactiveAgentClient
};
