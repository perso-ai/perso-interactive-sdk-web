import { SessionCapabilityName } from './perso_util';

/**
 * Options shared by every session, whichever way its LLM turns are driven.
 *
 * Only `using_stf_webrtc` is meaningful on its own: every other field enables
 * or configures a capability, and leaving one out leaves that capability out of
 * the session.
 */
type SessionBaseBody = {
	using_stf_webrtc: boolean;
	model_style?: string;
	background_image?: string;
	padding_left?: number;
	padding_top?: number;
	padding_height?: number;
	tts_type?: string;
	stt_type?: string;
	text_normalization_config?: string;
	text_normalization_locale?: string | null;
	stt_text_normalization_config?: string;
	stt_text_normalization_locale?: string | null;
	/**
	 * Free-form JSON stored alongside the session for caller-defined metadata,
	 * readable afterwards as `SessionInfo.extra_data`.
	 *
	 * `unknown` rather than a record: the schema places no shape on it, and the
	 * read side is untyped for the same reason. Whatever is passed must survive
	 * `JSON.stringify`.
	 */
	extra_data?: unknown;
};

/** The server runs each LLM turn as a single completion from `llm_type` + `prompt`. */
type CompletionLlmBody = {
	llm_type?: string;
	prompt?: string;
	document?: string;
	mcp_servers?: Array<string>;
	interactive_agent_config?: never;
};

/**
 * An interactive agent (`pliac-*`, see `getInteractiveAgentConfigs`) runs each
 * LLM turn on its own server, so the LLM-side options do not apply.
 *
 * `llm_type` and `prompt` are rejected by the server. `document` and
 * `mcp_servers` are accepted there but have no effect on an agent turn, so the
 * SDK rejects them too rather than let them look configured.
 */
type InteractiveAgentLlmBody = {
	interactive_agent_config: string;
	llm_type?: never;
	prompt?: never;
	document?: never;
	mcp_servers?: never;
};

/** Caller-facing options for `createSessionId`. */
export type CreateSessionIdBody = SessionBaseBody & (CompletionLlmBody | InteractiveAgentLlmBody);

/**
 * The wire body of `POST /api/v1/session/`, mirroring the OpenAPI
 * `SessionCreateRequest`. It differs from the caller-facing options: capabilities
 * are derived rather than passed, `using_stf_webrtc` is not a field, and a
 * template id is sent alone so the server copies the template.
 */
export type SessionCreateRequestBody = Omit<SessionBaseBody, 'using_stf_webrtc'> & {
	llm_type?: string;
	prompt?: string;
	document?: string;
	mcp_servers?: Array<string>;
	interactive_agent_config?: string;
	capability?: Array<SessionCapabilityName>;
	session_template?: string;
};

/**
 * Fields the schema declares as `minLength: 1`. To the server a blank string is
 * an invalid id rather than "unset", so a UI that leaves a picker unselected
 * must not turn into a rejected request. `llm_type` / `tts_type` / `stt_type`
 * get the same treatment through their capability guards below.
 */
const BLANK_INVALID_FIELDS = [
	'model_style',
	'prompt',
	'document',
	'background_image',
	'text_normalization_config',
	'stt_text_normalization_config',
	'interactive_agent_config'
] as const;

/** Options that cannot be combined with `interactive_agent_config`. */
const AGENT_EXCLUSIVE_FIELDS = ['llm_type', 'prompt', 'document', 'mcp_servers'] as const;

/**
 * Turns caller options into the request body, deriving the capability list.
 *
 * Shared so the client and server entry points cannot drift: both send exactly
 * the same request for the same options.
 */
export function buildSessionCreateBody(params: CreateSessionIdBody): SessionCreateRequestBody {
	assertAgentExclusive(params);

	// `using_stf_webrtc` is an SDK-level flag, not a request field: it only
	// selects a capability. The capability-bearing options are pulled out too,
	// so a blank one neither reaches the wire nor claims a capability.
	const { using_stf_webrtc, llm_type, tts_type, stt_type, ...rest } = params;

	const body: SessionCreateRequestBody = { ...rest };
	const capability: Array<SessionCapabilityName> = [];

	if (using_stf_webrtc) {
		capability.push(SessionCapabilityName.STF_WEBRTC);
	}
	// Without LLM in capability the server stores the agent but then refuses
	// every llm.request turn for a missing capability.
	if (llm_type || rest.interactive_agent_config) {
		capability.push(SessionCapabilityName.LLM);
	}
	if (llm_type) {
		body.llm_type = llm_type;
	}
	if (tts_type) {
		capability.push(SessionCapabilityName.TTS);
		body.tts_type = tts_type;
	}
	if (stt_type) {
		capability.push(SessionCapabilityName.STT);
		body.stt_type = stt_type;
	}

	for (const field of BLANK_INVALID_FIELDS) {
		if (body[field] === '' || body[field] === null) {
			delete body[field];
		}
	}
	// assertAgentExclusive already proved these blank; sending a blank
	// (null, []) next to an agent would still read as a conflicting field.
	if (rest.interactive_agent_config) {
		for (const field of AGENT_EXCLUSIVE_FIELDS) {
			delete body[field];
		}
	}

	// An absent `capability` is what selects the server's default; an empty
	// array is not a documented input.
	if (capability.length > 0) {
		body.capability = capability;
	}

	return body;
}

/**
 * Rejects LLM-side options next to an interactive agent before any request is
 * made. TypeScript callers are stopped by `CreateSessionIdBody` already; this
 * covers plain JS and IIFE callers. Blank picker values ('' and []) count as
 * unset, matching how the body builder treats them.
 */
function assertAgentExclusive(params: CreateSessionIdBody): void {
	if (!params.interactive_agent_config) return;

	const conflicts = AGENT_EXCLUSIVE_FIELDS.filter((field) => {
		const value: unknown = params[field];
		return Array.isArray(value) ? value.length > 0 : Boolean(value);
	});
	if (conflicts.length > 0) {
		throw new TypeError(
			`interactive_agent_config cannot be combined with ${conflicts.join(', ')}`
		);
	}
}
