/**
 * Server-side entry point for perso-interactive-sdk-web.
 * Use this module in Node.js/SvelteKit/Next.js server environments.
 *
 * @example
 * ```typescript
 * import {
 *   createSessionId,
 *   getIntroMessage,
 *   getAllSettings
 * } from 'perso-interactive-sdk-web/server';
 *
 * const settings = await getAllSettings({ apiKey });
 *
 * const sessionId = await createSessionId({
 *   apiKey,
 *   params: {
 *     using_stf_webrtc: true,
 *     model_style: settings.modelStyles[0].name,
 *     prompt: settings.prompts[0].prompt_id,
 *     llm_type: settings.llms[0].name,
 *     tts_type: settings.ttsTypes[0].name,
 *     stt_type: settings.sttTypes[0].name
 *   }
 * });
 * ```
 */

export { createSessionId, getIntroMessage } from './init';
export {
	getLLMs,
	getTTSs,
	getSTTs,
	getModelStyles,
	getBackgroundImages,
	getPrompts,
	getDocuments,
	getMcpServers,
	getInteractiveAgentConfigs,
	getTextNormalizations,
	getTextNormalization,
	getSessionTemplates,
	getSessionTemplate,
	getAllSettings,
	getSessionInfo
} from '../shared/settings';
export type {
	ApiKeyOptions,
	GetTextNormalizationOptions,
	GetSessionTemplateOptions,
	GetSessionInfoOptions
} from '../shared/settings';
export { DEFAULT_API_SERVER } from '../shared/api-server';
export { PersoUtil as PersoUtilServer } from '../shared/perso_util';
export {
	ApiError,
	SessionCreationError,
	DoesNotExistError,
	NotInOrganizationError
} from '../shared/error';
/**
 * Catalog types for the settings getters above. Choosing an `stt_type` is a
 * server-side decision — `getSTTs` takes the API key — so the types describing
 * what it returns have to be nameable here, not only in the client bundle.
 */
export type {
	SessionTemplate,
	InteractiveAgentConfig,
	STTResponse,
	Prompt,
	LLMType,
	TTSType,
	TTSOutputFormat,
	STTType,
	STTMode,
	ModelStyle,
	ModelStyleConfig,
	ModelFile,
	BackgroundImage,
	Document,
	MCPServer,
	SessionCapability,
	TextNormalizationConfig,
	SessionInfo,
	SessionStatus
} from '../shared/types';
export type { TextNormalizationDownload } from '../shared/perso_util';
