/**
 * ============================================================================
 * Example 0: Session Creation — Two Ways to Create a Session
 * ============================================================================
 *
 * Before using any SDK feature (LLM, TTS, STT, STF), you need a session.
 * There are two ways to create a session ID on the server:
 *
 * 1. Manual Configuration — Specify each parameter (LLM, TTS, STT, model style, etc.)
 * 2. Session Template    — Use a pre-configured template ID (all settings bundled)
 *
 * To let an interactive agent run the conversation instead of an LLM type +
 * prompt, see 06-interactive-agent.ts.
 *
 * Every method returns a session ID that is passed to the client's createSession().
 */

import {
	createSessionId,
	getSessionTemplates,
	SessionCreationError,
	DoesNotExistError,
	NotInOrganizationError
} from 'perso-interactive-sdk-web/server';

import { createSession } from 'perso-interactive-sdk-web/client';
import type { Session } from 'perso-interactive-sdk-web/client';

// ─────────────────────────────────────────────────────────────────────────────
// Method 1: Manual Configuration
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Create a session by specifying each parameter individually.
 *
 * You need to know the exact names/IDs for the options you want. These can be
 * fetched via the SDK's getter APIs (getLLMs, getTTSs, getSTTs, getModelStyles,
 * getPrompts).
 *
 * Every option selects or configures a capability, so omitting one leaves that
 * capability out of the session — a session that only lip-syncs audio you send
 * with `processSTF` needs no LLM, TTS or STT at all.
 *
 * @param apiKey - API key (must be kept server-side only!)
 */
async function example_manualConfiguration(
	apiKey: string
): Promise<string> {
	const sessionId = await createSessionId({
		apiKey,
		params: {
			using_stf_webrtc: true,
			model_style: 'your-model-style-name',
			prompt: 'your-prompt-id',
			llm_type: 'your-llm-type',
			tts_type: 'your-tts-type',
			stt_type: 'your-stt-type'
			// Optional parameters:
			// document: 'your-document-id',
			// background_image: 'your-background-image-id',
			// mcp_servers: ['mcp-server-id-1', 'mcp-server-id-2'],
		}
	});

	console.log('Session created (manual):', sessionId);
	return sessionId;
}

// ─────────────────────────────────────────────────────────────────────────────
// Method 2: Session Template
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Create a session from a pre-configured template.
 *
 * Session Templates bundle all settings (LLM, TTS, STT, model style, prompt,
 * etc.) into a single reusable preset managed in the dashboard.
 * Just pass the template ID — no manual configuration needed.
 *
 * @param apiKey    - API key (must be kept server-side only!)
 * @param templateId - Session template ID from getSessionTemplates()
 */
async function example_sessionTemplate(
	apiKey: string,
	templateId: string
): Promise<string> {
	// Pass the template ID — that's it!
	const sessionId = await createSessionId({ apiKey, sessionTemplateId: templateId });

	console.log('Session created (template):', sessionId);
	return sessionId;
}

// ─────────────────────────────────────────────────────────────────────────────
// Listing Available Templates
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Fetches all available session templates for your API key.
 *
 * Each template contains the full session configuration:
 *   - Model style (avatar appearance)
 *   - Prompt (system instructions + intro message)
 *   - LLM, TTS, STT types
 *   - Optional: document, background image, MCP servers
 */
async function example_listTemplates(apiKey: string) {
	const templates = await getSessionTemplates({ apiKey });

	console.log(`Found ${templates.length} template(s):`);

	for (const t of templates) {
		console.log(`  [${t.sessiontemplate_id}] ${t.name}`);
		console.log(`    Description : ${t.description ?? '(none)'}`);
		// A template only carries what its capabilities configure, so every one
		// of these can be absent.
		console.log(`    Model Style : ${t.model_style?.name ?? '(none)'}`);
		console.log(`    LLM         : ${t.llm_type?.name ?? '(none)'}`);
		console.log(`    Agent       : ${t.interactive_agent_config?.name ?? '(none)'}`);
		console.log(`    TTS         : ${t.tts_type?.name ?? '(none)'}`);
		console.log(`    STT         : ${t.stt_type?.name ?? '(none)'}`);
	}

	return templates;
}

// ─────────────────────────────────────────────────────────────────────────────
// Fallback Pattern: Template → Manual Configuration
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Tries to use a session template first; falls back to manual configuration
 * if no templates are available.
 *
 * Useful during migration or when template support is optional.
 */
async function example_templateWithFallback(
	apiKey: string,
	fallbackParams: {
		modelStyle: string;
		promptId: string;
		llmType: string;
		ttsType: string;
		sttType: string;
	}
): Promise<string> {
	// Try to fetch templates; default to empty array on failure
	const templates = await getSessionTemplates({ apiKey }).catch(() => []);

	let sessionId: string;

	if (templates.length > 0) {
		// Template available — use it
		const template = templates[0];
		console.log(`Using template: "${template.name}"`);

		sessionId = await createSessionId({ apiKey, sessionTemplateId: template.sessiontemplate_id });
	} else {
		// No templates — fall back to manual configuration
		console.log('No templates found, using manual configuration.');

		sessionId = await createSessionId({
			apiKey,
			params: {
				using_stf_webrtc: true,
				model_style: fallbackParams.modelStyle,
				prompt: fallbackParams.promptId,
				llm_type: fallbackParams.llmType,
				tts_type: fallbackParams.ttsType,
				stt_type: fallbackParams.sttType
			}
		});
	}

	console.log('Session created:', sessionId);
	return sessionId;
}

// ─────────────────────────────────────────────────────────────────────────────
// Error Handling: What createSessionId() throws
// ─────────────────────────────────────────────────────────────────────────────

/**
 * When the server refuses the request, createSessionId() rejects with a
 * SessionCreationError. It extends ApiError — so an existing
 * `instanceof ApiError` branch still matches — and keeps the server's
 * `errorCode` (HTTP status), `code`, `detail` and `attr`. Two subclasses name
 * the common causes:
 *   - DoesNotExistError      — code 'does_not_exist': a referenced resource is
 *                              gone (e.g. a deleted prompt id); `attr` names the
 *                              field that referenced it (e.g. 'prompt')
 *   - NotInOrganizationError — code 'not_in_organization': the LLM/TTS/STT type
 *                              exists but is not enabled for your organization
 *
 * A model style that cannot run on WebRTC arrives the same way, as a
 * SessionCreationError with code 'invalid_platform_type'.
 */
async function example_creationErrorHandling(
	apiKey: string,
	templateId: string
): Promise<string | undefined> {
	try {
		return await createSessionId({ apiKey, sessionTemplateId: templateId });
	} catch (error) {
		if (error instanceof DoesNotExistError) {
			console.error(`Missing resource referenced by "${error.attr}":`, error.detail);
		} else if (error instanceof NotInOrganizationError) {
			console.error(`"${error.attr}" is not enabled for this organization:`, error.detail);
		} else if (error instanceof SessionCreationError) {
			console.error(`Session creation failed (${error.errorCode} ${error.code}):`, error.detail);
		} else {
			throw error;
		}
		return undefined;
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// Client-side: Using the Session ID
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Once you have a session ID (from any of the methods above), pass it to
 * createSession() on the client to start using the SDK.
 *
 * This step is identical regardless of how the session was created.
 */
async function example_clientSession(
	sessionId: string
): Promise<Session> {
	const session = await createSession({ sessionId, width: 1080, height: 1920, clientTools: [] });

	// Bind avatar video to a <video> element
	const videoElement = document.querySelector('video') as HTMLVideoElement;
	session.setSrc(videoElement);

	console.log('Client session ready. You can now use LLM, TTS, STT, STF APIs.');
	return session;
}

export {
	example_manualConfiguration,
	example_sessionTemplate,
	example_listTemplates,
	example_templateWithFallback,
	example_creationErrorHandling,
	example_clientSession
};
