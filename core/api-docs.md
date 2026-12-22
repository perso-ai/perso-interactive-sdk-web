# Perso Interactive SDK details

The Perso Interactive SDK connects to the Perso service for you. All SDK calls take an
options object — you only need to provide your API key and the call-specific arguments.

> Upgrading from an earlier version? See [Migration guides](#migration-guides) at the end of this page.

## PersoInteractive

### Create session id

> **Server-side only**: This function requires your API key. Always call it from your server to keep the key secret. Pass only the returned `sessionId` to the browser.

Two call shapes are supported via a discriminated options object:

- **Form A** — pass `params` with explicit runtime options.
- **Form B** — pass `sessionTemplateId` to create a session from a SessionTemplate. The SDK sends the ID and the server copies the whole template (capability, interactive agent, and every other field) into the session.

```typescript
// Form A: Create from explicit params
function createSessionId(options: {
  apiKey: string;
  params: {
    using_stf_webrtc: boolean;
    model_style?: string;
    prompt?: string;
    document?: string;
    background_image?: string;
    mcp_servers?: Array<string>;
    interactive_agent_config?: string; // excludes llm_type, prompt, document, mcp_servers
    padding_left?: number;
    padding_top?: number;
    padding_height?: number;
    llm_type?: string;
    tts_type?: string;
    stt_type?: string;
    text_normalization_config?: string;
    text_normalization_locale?: string | null;
    stt_text_normalization_config?: string;
    stt_text_normalization_locale?: string | null;
  };
}): Promise<string>;

// Form B: Create from a SessionTemplate ID
function createSessionId(options: {
  apiKey: string;
  sessionTemplateId: string;
}): Promise<string>;
```

| Field | Required | Description |
|-------|----------|-------------|
| `apiKey` | Yes | API Key |
| `params` | Form A | Explicit runtime options (see the `params.*` table below). |
| `sessionTemplateId` | Form B | SessionTemplate ID. The server copies the template into the session. |
| `params.using_stf_webrtc` | Yes | Whether to enable the STF WebRTC pipeline (set to `true` for the SDK demos). Selects the `STF_WEBRTC` capability. |
| `params.model_style` | No | ModelStyle `name` — the avatar the STF capability renders. |
| `params.prompt` | No | Prompt `prompt_id`, used by the LLM capability. |
| `params.llm_type` | No | LLM `name`. Providing it enables the LLM capability. |
| `params.tts_type` | No | TTS `name`. Providing it enables the TTS capability. |
| `params.stt_type` | No | STT `name`. Providing it enables the STT capability. |
| `params.document` | No | Document `document_id` |
| `params.background_image` | No | BackgroundImage `backgroundimage_id` |
| `params.text_normalization_config` | No | TextNormalizationConfig `textnormalizationconfig_id` applied to TTS/LLM input |
| `params.text_normalization_locale` | No | Locale for text normalization (e.g., `"ko"`, `"en"`, `"ko-KR"`, max 10 chars). Pass `null` to explicitly disable. |
| `params.stt_text_normalization_config` | No | TextNormalizationConfig `textnormalizationconfig_id` applied to STT output |
| `params.stt_text_normalization_locale` | No | Locale for STT text normalization (e.g., `"ko"`, `"en"`, max 10 chars). Pass `null` to explicitly disable. |
| `params.mcp_servers` | No | MCPServer `mcpserver_id` array |
| `params.interactive_agent_config` | No | InteractiveAgentConfig `interactiveagentconfig_id` (`pliac-*`). The agent runs every LLM turn and enables the LLM capability. Cannot be combined with `llm_type`, `prompt`, `document`, or `mcp_servers`. See [Interactive agent](#interactive-agent). |
| `params.padding_left` | No | AI avatar horizontal position (A number between -1.0 and 1.0, default 0.0) |
| `params.padding_top` | No | AI avatar vertical position (A number between 0.0 and 1.0, default 0.0) |
| `params.padding_height` | No | The scale of AI avatar height; the width of the AI avatar cannot exceed the width of the background (A number between 0.0 and 5.0, default 1.0) |

```typescript
// Form A — from explicit params
const sessionId = await createSessionId({
  apiKey,
  params: {
    using_stf_webrtc: true,
    model_style: "<model_style_name>",
    prompt: "<prompt_id>",
    llm_type: "<llm_name>",
    tts_type: "<tts_name>",
    stt_type: "<stt_name>",
  },
});

// Form B — from a SessionTemplate
const sessionId = await createSessionId({
  apiKey,
  sessionTemplateId: "<sessiontemplate_id>",
});
```

**Returns:** Session ID (string)

**Throws:**

- `TypeError` before any request when `interactive_agent_config` is combined with `llm_type`, `prompt`, `document`, or `mcp_servers`. The message lists every conflicting field.
- `SessionCreationError` (subclass of `ApiError`) when the API rejects the request. `code` `does_not_exist` and `not_in_organization` arrive as the `DoesNotExistError` / `NotInOrganizationError` subclasses.
- A `400` with `code: 'invalid_platform_type'` and `attr: 'model_style'` when the selected ModelStyle cannot run on WebRTC. The server decides this for both forms; the SDK does not check `platform_type` itself.

#### Capabilities

A session enables one or more capabilities. Each option you pass selects one, and the SDK derives the list, so nothing has to be enumerated by hand.

| Capability | Selected by | Configures |
|------------|-------------|------------|
| `STF_WEBRTC` | `using_stf_webrtc: true` | `model_style` (the avatar) |
| `LLM` | `llm_type`, or `interactive_agent_config` | `prompt`, `document`, `mcp_servers` (with `llm_type` only) |
| `TTS` | `tts_type` | `text_normalization_config` |
| `STT` | `stt_type` | `stt_text_normalization_config` |

Omitting an option leaves its capability out of the session, and the methods that depend on it stop working. A `processSTF`-only integration — one where the client produces the audio itself — therefore needs no `tts_type`, `llm_type`, or `prompt`. See [How audio reaches the avatar (STF)](#how-audio-reaches-the-avatar-stf).

Blank strings are not a way to leave something out: every id field is `minLength: 1` on the wire, so the SDK drops a blank rather than sending it. Passing `''` and omitting the field are equivalent.

The server also defines `STF_ONPREMISE` for on-device rendering. This SDK is WebRTC-only and never requests it.

#### Interactive agent

An interactive agent is a pre-built agent defined in the Perso AI backoffice. It bundles its own prompts, models, and tool catalog, and runs every LLM turn of the session on the interactive-agent server. To use one, pass its ID in place of `llm_type` and `prompt`:

```typescript
const [agent] = await getInteractiveAgentConfigs({ apiKey });

const sessionId = await createSessionId({
  apiKey,
  params: {
    using_stf_webrtc: true,
    model_style: "<model_style_name>",
    tts_type: "<tts_name>",
    stt_type: "<stt_name>",
    interactive_agent_config: agent.interactiveagentconfig_id,
  },
});
```

| Rule | Detail |
|------|--------|
| Fields that cannot be combined | `llm_type` and `prompt` are rejected by the server. `document` and `mcp_servers` are accepted by the server but have no effect on an agent turn, so the SDK rejects them too. TypeScript reports the combination at compile time; JavaScript callers get a `TypeError` before any request. Blank values (`''`, `[]`) count as unset |
| Capability | The SDK adds `LLM` for you. A session without it would store the agent and then refuse every turn |
| Conversation APIs | Use `processLLM()`, `processTTSTF()`, and `startRealtimeSTT()` as usual |
| Client tools | Every tool the agent defines must be passed in `clientTools` with the same name and the same parameter shape: property names and types, `required`, `enum`, and `additionalProperties` (omitting it counts as `true`, so mirror an agent's `additionalProperties: false`). Descriptions and examples are not compared. Otherwise the server stops the turn with an `llm.error`, which `processLLM()` yields as an `LLMError` with `code: 'llm_stream_error'`. The reason, listing each missing or mismatched tool with the agent's expected schema, is in `error.underlyingError.detail`. Extra client tools are allowed |
| `executeOnly` | The agent decides per call whether a tool call ends the turn and sends it as `execute_only` on each tool call. That value overrides `ChatTool.executeOnly` |
| Intro message | Read `intro_message` from the agent entry. `getIntroMessage()` reads a prompt and does not apply |

To check which agent a session runs, read `interactive_agent_config` from [`getSessionInfo()`](#get-session-info). `prompt` and `llm_type` are `null` on an agent session.

#### Express.js Example

This example uses [Express](https://www.npmjs.com/package/express). Install the required packages:

```bash
# npm
npm install express perso-interactive-sdk-web

# yarn
yarn add express perso-interactive-sdk-web

# pnpm
pnpm add express perso-interactive-sdk-web
```

```javascript
// server.js
const express = require("express");
const { createSessionId } = require("perso-interactive-sdk-web/server");

const app = express();

const API_KEY = process.env.PERSO_INTERACTIVE_API_KEY;

app.post("/api/session", async (req, res) => {
  try {
    const sessionId = await createSessionId({
      apiKey: API_KEY,
      params: {
        using_stf_webrtc: true,
        model_style: "<model_style_name>",
        prompt: "<prompt_id>",
        llm_type: "<llm_name>",
        tts_type: "<tts_name>",
        stt_type: "<stt_name>",
        // text_normalization_config: "<textnormalizationconfig_id>", // optional
        // stt_text_normalization_config: "<textnormalizationconfig_id>", // optional
        // stt_text_normalization_locale: "ko", // optional
      },
    });
    res.json({ sessionId });
  } catch (error) {
    console.error("Session creation failed:", error);
    res.status(500).json({ error: "Failed to create session" });
  }
});

// Using a SessionTemplate (simpler — no need to specify individual options)
app.post("/api/session-from-template", async (req, res) => {
  try {
    const sessionId = await createSessionId({
      apiKey: API_KEY,
      sessionTemplateId: "<sessiontemplate_id>",
    });
    res.json({ sessionId });
  } catch (error) {
    console.error("Session creation failed:", error);
    res.status(500).json({ error: "Failed to create session" });
  }
});

app.listen(3000, () => console.log("Server running on port 3000"));
```

> ⚠️ **Security Warning**: Never use `createSessionId` on the client-side in production. Exposing your API key in browser code can lead to unauthorized access and quota abuse. Always create sessions on the server and pass only the `sessionId` to the client.

#### Client-side Testing Only

> ⚠️ **Warning**: The following example exposes your API key in the browser. Use this **only for local testing**. Never deploy this to production. If your API key is compromised due to client-side usage, the SDK provider assumes no responsibility.

```typescript
import {
  createSessionId,
  createSession,
} from "perso-interactive-sdk-web/client";

const apiKey = "YOUR_API_KEY"; // ⚠️ NEVER commit or expose this in production

const sessionId = await createSessionId({
  apiKey,
  params: {
    using_stf_webrtc: true,
    model_style: "<model_style_name>",
    prompt: "<prompt_id>",
    llm_type: "<llm_name>",
    tts_type: "<tts_name>",
    stt_type: "<stt_name>",
    // text_normalization_config: "<textnormalizationconfig_id>", // optional
    // stt_text_normalization_config: "<textnormalizationconfig_id>", // optional
    // stt_text_normalization_locale: "ko", // optional
  },
});

const session = await createSession({
  sessionId,
  width: 1920,
  height: 1080,
  clientTools: [],
});

const videoEl = document.getElementById("video");
if (videoEl instanceof HTMLVideoElement) {
  session.setSrc(videoEl);
}
```

### Create session

The `sessionId` parameter should be obtained from your server endpoint (see [Create session id](#create-session-id) above).

```typescript
function createSession(options: {
  sessionId: string;
  width: number;
  height: number;
  clientTools?: Array<ChatTool>;
  videoCodec?: VideoCodec;
}): Promise<Session>;
```

| Field | Required | Description |
|-------|----------|-------------|
| `sessionId` | Yes | Session ID obtained from your server |
| `width` | Yes | AI avatar video width |
| `height` | Yes | AI avatar video height |
| `clientTools` | No | Client tools to be registered with the LLM, as an array of `ChatTool`. Omit it for a session without client tools; a value that is not an array makes `createSession()` reject with a `TypeError` |
| `videoCodec` | No | Pins the avatar video codec. Omit to let the server pick one during WebRTC negotiation (default). See [Video codec](#video-codec) below. |

```typescript
const session = await createSession({
  sessionId,
  width: 1920,
  height: 1080,
  clientTools: [],
});
```

**Returns:** Session object

#### Video codec

By default, omit `videoCodec` and the server selects the codec during WebRTC negotiation. Set it only when a specific codec must be used (for example, color-fidelity checks) — the SDK then filters the SDP offer to that codec so the server answers with it:

```typescript
import { createSession, VideoCodec } from "perso-interactive-sdk-web/client";

const session = await createSession({
  sessionId,
  width: 1920,
  height: 1080,
  clientTools: [],
  videoCodec: VideoCodec.H264, // VideoCodec.VP8 ("vp8") | VideoCodec.H264 ("h264")
});
```

If `videoCodec` is set but the browser cannot decode it (or exposes no video receive capabilities, e.g. older Safari), `createSession` throws an `Error` whose `name` is `VideoCodecUnsupportedError`. The server must also support encoding the requested codec.

#### Client environment log

Once the connection is established, `createSession` automatically sends one `SESSION_LOG` event for the session so server logs can tie issues to an SDK release, browser, OS and device. No call is needed, and a failed request never fails session creation. The event `detail` is a JSON string with these fields:

| Field | Sent by | Description |
|-------|---------|-------------|
| `type` | All browsers | Always `"client_info"` |
| `sdk_version` | All browsers | SDK package version |
| `user_agent` | All browsers | `navigator.userAgent` |
| `max_touch_points` | All browsers | `navigator.maxTouchPoints` (separates iPadOS Safari, whose UA matches desktop Safari, from a Mac) |
| `platform`, `mobile`, `brands` | Chromium-based browsers | Low-entropy User-Agent Client Hints |
| `platform_version`, `architecture`, `model`, `full_version_list` | Chromium-based browsers | High-entropy User-Agent Client Hints (real OS version, CPU architecture, device model, full browser version) |

Safari, Firefox and every iOS browser do not expose Client Hints, so only the first four fields are sent there. If your product discloses data collection to end users, include these fields.

### Get LLM list

```typescript
function getLLMs(options: { apiKey: string }): Promise<LLMType[]>;
```

| Field | Required | Description |
|-------|----------|-------------|
| `apiKey` | Yes | API Key |

```typescript
const llms = await getLLMs({ apiKey });
```

**Returns:** Array of LLM objects

```JSON
[
  {
    "name": string,
    "service"?: string
  }
]
```

### Get TTS list

```typescript
function getTTSs(options: { apiKey: string }): Promise<TTSType[]>;
```

| Field | Required | Description |
|-------|----------|-------------|
| `apiKey` | Yes | API Key |

```typescript
const ttsTypes = await getTTSs({ apiKey });
```

**Returns:** Array of TTS objects

```JSON
[
  {
    "name": string,
    "streamable"?: boolean,
    "service": string,
    "model"?: string | null,
    "voice"?: string | null,
    "voice_settings"?: unknown | null,
    "style"?: string | null
  }
]
```

`streamable: true` marks the voices that [`processStreamingTTS()`](#stream-tts-audio-from-text) accepts. A session that will stream must be created with one of them as `tts_type` (pass the entry's `name`) or from a session template whose `tts_type.streamable` is `true`:

```typescript
const streamableVoices = ttsTypes.filter((tts) => tts.streamable === true);
```

### Get STT list

```typescript
function getSTTs(options: { apiKey: string }): Promise<STTType[]>;
```

| Field | Required | Description |
|-------|----------|-------------|
| `apiKey` | Yes | API Key |

```typescript
const sttTypes = await getSTTs({ apiKey });
```

**Returns:** Array of STT objects

```JSON
[
  {
    "name": string,
    "service": string,
    "options"?: unknown | null,
    "mode"?: "NON_STREAMING" | "STREAMING",
    "end_of_turn_detection"?: boolean
  }
]
```

`mode` identifies which transport the type requires; `end_of_turn_detection`
marks the streaming sub-mode in which the provider detects utterance
boundaries. See [STT interaction modes](#stt-interaction-modes).

### Get ModelStyle list

```typescript
function getModelStyles(options: { apiKey: string }): Promise<ModelStyle[]>;
```

| Field | Required | Description |
|-------|----------|-------------|
| `apiKey` | Yes | API Key |

```typescript
const modelStyles = await getModelStyles({ apiKey });
```

**Returns:** Array of ModelStyle objects

```JSON
[
  {
    "name": string,
    "model": string,
    "model_file"?: string | null,
    "model_files": [{ "name": string, "file"?: string | null }],
    "style": string,
    "file"?: string | null,
    "files": [{ "name": string, "file"?: string | null }],
    "platform_type"?: string,
    "configs": [{ "modelstyleconfig_id": string, "key": string, "value": string }]
  }
]
```

`model_file`, `file` and the `file` entries in `model_files` / `files` are storage paths, not downloadable URLs.

### Get prompt list

```typescript
function getPrompts(options: { apiKey: string }): Promise<Prompt[]>;
```

| Field | Required | Description |
|-------|----------|-------------|
| `apiKey` | Yes | API Key |

```typescript
const prompts = await getPrompts({ apiKey });
```

**Returns:** Array of Prompt objects

```JSON
[
  {
    "name": string,
    "description"?: string,
    "prompt_id": string,
    "system_prompt": string,
    "require_document"?: boolean,
    "intro_message"?: string
  }
]
```

### Get document list

```typescript
function getDocuments(options: { apiKey: string }): Promise<Document[]>;
```

| Field | Required | Description |
|-------|----------|-------------|
| `apiKey` | Yes | API Key |

```typescript
const documents = await getDocuments({ apiKey });
```

**Returns:** Array of Document objects

```JSON
[
  {
    "document_id": string,
    "title": string,
    "file": string,
    "description"?: string,
    "search_count"?: number,
    "ef_search"?: number | null,
    "processed": boolean,
    "processed_v2": boolean,
    "created_at": string, // ex) "2024-05-02T09:05:55.395Z",
    "updated_at": string // ex) "2024-05-02T09:05:55.395Z"
  }
]
```

### Get background image list

```typescript
function getBackgroundImages(options: { apiKey: string }): Promise<BackgroundImage[]>;
```

| Field | Required | Description |
|-------|----------|-------------|
| `apiKey` | Yes | API Key |

```typescript
const backgroundImages = await getBackgroundImages({ apiKey });
```

**Returns:** Array of BackgroundImage objects

```JSON
[
  {
    "backgroundimage_id": string,
    "title": string,
    "image": string,
    "created_at": string // ex) "2024-05-02T09:05:55.395Z"
  }
]
```

### Get Remote MCP Server list

```typescript
function getMcpServers(options: { apiKey: string }): Promise<MCPServer[]>;
```

| Field | Required | Description |
|-------|----------|-------------|
| `apiKey` | Yes | API Key |

```typescript
const mcpServers = await getMcpServers({ apiKey });
```

**Returns:** Array of MCPServer objects

```JSON
[
  {
    "mcpserver_id": string,
    "name": string,
    "url": string,
    "description"?: string
  }
]
```

### Get interactive agent list

```typescript
function getInteractiveAgentConfigs(options: { apiKey: string }): Promise<InteractiveAgentConfig[]>;
```

| Field | Required | Description |
|-------|----------|-------------|
| `apiKey` | Yes | API Key |

```typescript
const agents = await getInteractiveAgentConfigs({ apiKey });
```

**Returns:** Array of InteractiveAgentConfig objects. The agent's prompts, tools, and models are managed on the server and not exposed.

```JSON
[
  {
    "interactiveagentconfig_id": string, // pliac-*
    "name": string,
    "description": string,
    "intro_message": string,             // "" when unset
    "organization": string | null        // null for a global agent
  }
]
```

Pass `interactiveagentconfig_id` as `params.interactive_agent_config` to `createSessionId`. See [Interactive agent](#interactive-agent).

### Get Text Normalization Config list

```typescript
function getTextNormalizations(options: { apiKey: string }): Promise<TextNormalizationConfig[]>;
```

| Field | Required | Description |
|-------|----------|-------------|
| `apiKey` | Yes | API Key |

```typescript
const textNormalizations = await getTextNormalizations({ apiKey });
```

**Returns:** Array of TextNormalizationConfig objects

```JSON
[
  {
    "textnormalizationconfig_id": string,
    "name": string,
    "hook_enabled"?: boolean,
    "pre_hook_url": string | null,
    "pre_hook_args"?: unknown | null,
    "post_hook_url": string | null,
    "post_hook_args"?: unknown | null,
    "created_at": string
  }
]
```

### Download Text Normalization Config

Downloads the ruleset data file for a specific Text Normalization Config. Returns a pre-signed Blob Storage URL for the CSV file that can be downloaded directly. Supports Azure Blob Storage ETag for caching.

**Top-level convenience function** (available from `perso-interactive-sdk-web/client`).

```typescript
function getTextNormalization(options: {
  apiKey: string;
  configId: string;
}): Promise<TextNormalizationDownload>;
```

| Field | Required | Description |
|-------|----------|-------------|
| `apiKey` | Yes | API Key |
| `configId` | Yes | TextNormalizationConfig `textnormalizationconfig_id` |

```typescript
import { getTextNormalization } from "perso-interactive-sdk-web/client";

const download = await getTextNormalization({
  apiKey,
  configId: "<textnormalizationconfig_id>",
});
// download.file_url → pre-signed URL to the CSV ruleset
```

**Returns:** `TextNormalizationDownload` object

```typescript
interface TextNormalizationDownload {
  config_id: string;
  config_name: string;
  file_url: string;   // Pre-signed URL; use Azure Blob Storage ETag for caching
}
```

### Get all settings

```typescript
function getAllSettings(options: { apiKey: string }): Promise<AllSettings>;
```

| Field | Required | Description |
|-------|----------|-------------|
| `apiKey` | Yes | API Key |

```typescript
const settings = await getAllSettings({ apiKey });
```

**Returns:** every catalog in one object except the interactive agents, which come from
[`getInteractiveAgentConfigs()`](#get-interactive-agent-list). Each field carries the same
type as the matching individual getter. Any getter failure rejects the whole call, except
`textNormalizations`: a failed `getTextNormalizations` lookup yields `[]` instead.

```typescript
type AllSettings = {
  llms: LLMType[];
  ttsTypes: TTSType[];
  sttTypes: STTType[];
  modelStyles: ModelStyle[];
  prompts: Prompt[];
  documents: Document[];
  backgroundImages: BackgroundImage[];
  mcpServers: MCPServer[];
  textNormalizations: TextNormalizationConfig[];
};
```

### Get intro message

> **Server-side only**: This function requires your API key.

```typescript
function getIntroMessage(options: {
  apiKey: string;
  promptId: string;
}): Promise<string>;
```

| Field | Required | Description |
|-------|----------|-------------|
| `apiKey` | Yes | API Key |
| `promptId` | Yes | The prompt ID to fetch intro message for |

```typescript
import { getIntroMessage } from "perso-interactive-sdk-web/server";

const intro = await getIntroMessage({ apiKey, promptId: "<prompt_id>" });
```

**Returns:** The intro message string for the given prompt.

**Throws:**
- `Error` with `cause: 404` if the prompt is not found
- `Error` with the API error detail if an `ApiError` occurs

### Get Session Template list

```typescript
function getSessionTemplates(options: {
  apiKey: string;
}): Promise<SessionTemplate[]>;
```

| Field | Required | Description |
|-------|----------|-------------|
| `apiKey` | Yes | API Key |

```typescript
const templates = await getSessionTemplates({ apiKey });
```

**Returns:** Array of SessionTemplate objects

```JSON
[
  {
    "sessiontemplate_id": string,
    "name": string,
    "description": string | null,
    "prompt": {
      "prompt_id": string,
      "name": string,
      "description"?: string,
      "system_prompt": string,
      "require_document"?: boolean,
      "intro_message"?: string
    } | null,
    "capability": [
      {
        "name": string,       // "LLM" | "TTS" | "STT" | "STF_ONPREMISE" | "STF_WEBRTC"
        "description"?: string | null
      }
    ],
    "document": {
      "document_id": string,
      "title": string,
      "file": string,
      "description"?: string,
      "search_count"?: number,
      "ef_search"?: number | null,
      "processed": boolean,
      "processed_v2": boolean,
      "created_at": string,
      "updated_at": string
    } | null,
    "llm_type": {
      "name": string,
      "service"?: string
    } | null,
    "tts_type": {
      "name": string,
      "streamable"?: boolean,
      "service": string,
      "model"?: string | null,
      "voice"?: string | null,
      "voice_settings"?: unknown | null,
      "style"?: string | null
    } | null,
    "stt_type": {
      "name": string,
      "service": string,
      "options"?: unknown | null,
      "mode"?: "NON_STREAMING" | "STREAMING",
      "end_of_turn_detection"?: boolean
    } | null,
    "text_normalization_config"?: {
      "textnormalizationconfig_id": string,
      "name": string,
      "hook_enabled"?: boolean,
      "pre_hook_url": string | null,
      "pre_hook_args"?: unknown | null,
      "post_hook_url": string | null,
      "post_hook_args"?: unknown | null,
      "created_at": string
    } | null,
    "text_normalization_locale"?: string | null,
    "stt_text_normalization_config"?: {
      "textnormalizationconfig_id": string,
      "name": string,
      "hook_enabled"?: boolean,
      "pre_hook_url": string | null,
      "pre_hook_args"?: unknown | null,
      "post_hook_url": string | null,
      "post_hook_args"?: unknown | null,
      "created_at": string
    } | null,
    "stt_text_normalization_locale"?: string | null,
    "model_style": {
      "name": string,
      "model": string,
      "model_file"?: string | null,
      "model_files": [{ "name": string, "file"?: string | null }],
      "style": string,
      "file"?: string | null,
      "files": [{ "name": string, "file"?: string | null }],
      "platform_type"?: string,
      "configs": [{ "modelstyleconfig_id": string, "key": string, "value": string }]
    } | null,
    "background_image": {
      "backgroundimage_id": string,
      "title": string,
      "image": string,
      "created_at": string
    } | null,
    "agent": string | null,
    "interactive_agent_config"?: {
      "interactiveagentconfig_id": string,
      "name": string,
      "description": string,
      "intro_message": string,
      "organization": string | null
    } | null, // set on an agent template; prompt and llm_type are then null
    "padding_left": number | null,
    "padding_top": number | null,
    "padding_height": number | null,
    "mcp_servers"?: [
      {
        "mcpserver_id": string,
        "name": string,
        "description"?: string,
        "url": string,
        "transport_protocol"?: string,
        "server_timeout_sec"?: number
      }
    ],
    "created_at": string,
    "last_used_at": string | null
  }
]
```

### Get Session Template

> **Server-side only**: This function requires your API key.

```typescript
function getSessionTemplate(options: {
  apiKey: string;
  sessionTemplateId: string;
}): Promise<SessionTemplate>;
```

| Field | Required | Description |
|-------|----------|-------------|
| `apiKey` | Yes | API Key |
| `sessionTemplateId` | Yes | Session Template ID |

```typescript
const template = await getSessionTemplate({
  apiKey,
  sessionTemplateId: "<sessiontemplate_id>",
});
```

**Returns:** A single SessionTemplate object (same schema as array element above)

### Streaming TTS (PCM)

Streaming TTS is reached through [`Session.processStreamingTTS()`](#stream-tts-audio-from-text). There is no standalone helper: the stream reports through the session's chat state and error handler, so giving it a second surface would split that ownership.

```typescript
interface StreamingTTSStream extends AsyncIterable<Uint8Array> {
  readonly sampleRate: number;
  readonly channels: number;
  cancel(): Promise<void>;
}
```

The call resolves once the stream is established; a request the server rejects surfaces during iteration as a `TTSError`, not before it. It resolves `undefined` instead when the text is empty after filtering or the connection cannot be opened (the latter reported to the error handler), so check the result before iterating. Iterating yields raw PCM chunks in arrival order.

```typescript
import { PcmStreamDecoder } from "perso-interactive-sdk-web/client";

const stream = await session.processStreamingTTS("Hello, world!", {
  output_format: "pcm_24000", // optional
});

if (stream) {
  const decoder = new PcmStreamDecoder();
  for await (const chunk of stream) {
    const samples = decoder.decode(chunk); // Float32Array, [-1, 1]
    // feed `samples` to playback at `stream.sampleRate`
  }
}
```

**Yields:** headerless little-endian 16-bit PCM chunks.

#### Only a streamable voice may stream

The session's `tts_type.streamable` decides whether the streaming path is available to the session at all. The SDK reads the session row when the session is created and enforces it:

| `tts_type.streamable` | `processStreamingTTS()` | `processTTS()` |
|-----------------------|-------------------------|----------------|
| `true` | Streams | Returns a WAV `Blob` when `output_format` is omitted or is `'pcm'` or `'pcm_24000'`; any other format fails with a `TTSError` |
| `false` | Rejects with `TTSNotStreamableError` before any request | Returns the whole clip in the requested format (MP3 by default) |
| `null` or absent | Rejects with `TTSNotStreamableError` | As for `false`; if the voice in fact streams, a call with no `output_format` (the MP3 default) or any format other than `'pcm'`/`'pcm_24000'` fails with a `TTSError`; with those two, the bytes come back headerless |
| `tts_type` is `null` (session created without TTS) | Rejects with `TTSNotStreamableError` | As for `false` |
| The row could not be read | Rejects with `TTSNotStreamableError`; the next call reads the row again | As for `false`; if the voice in fact streams, a call with no `output_format` (the MP3 default) or any format other than `'pcm'`/`'pcm_24000'` fails with a `TTSError`; with those two, the bytes come back headerless. The next call reads the row again |

`processStreamingTTS()` requires a confirmed `true` — the absence of a `false` is not enough, because a request built on an unconfirmed flag can only fail later and less clearly. It rejects rather than reporting through the error handler because once the session row reports a TTS type, it is fixed for the session's lifetime: no retry can make that session stream. The fix is in session creation — pick a `tts_type` whose `streamable` is `true` (see [Get TTS list](#get-tts-list)), or create the session from a session template whose `tts_type.streamable` is `true`. `processTTS()` is never gated.

A failed lookup is not cached as an answer, so a transient network fault does not cost the session its streaming transport for the rest of its life — the next `processStreamingTTS()` call reads the row again.

#### Why the SDK supplies the format

The chunks are raw base64-encoded PCM with no container and no rate metadata. Two consequences a caller cannot recover from by inspecting the bytes:

- The bytes are **little-endian** 16-bit PCM. Treating them as big-endian produces noise.
- The sample rate is not carried in the frames. Use `stream.sampleRate` / `STREAMING_TTS_SAMPLE_RATE` (24000) and `stream.channels` / `STREAMING_TTS_CHANNELS` (1).

Chunk boundaries do not respect sample boundaries — 1-byte chunks occur — so decode with [`PcmStreamDecoder`](#pcmstreamdecoder), which carries a split sample across chunks. Decoding each chunk independently drops a byte per split and shifts everything after it.

#### Progressive delivery depends on the voice

Whether audio actually arrives while it is being synthesized is decided by the TTS provider behind the session's voice, not by the transport. Some voices deliver their first bytes early in the synthesis; others withhold everything until it finishes, and the stream simply yields the whole payload at once — callers need no special case either way.

> **`streamable` governs availability, not latency.** A `streamable: true` voice may still deliver everything at the end. Read the flag as the server's statement about whether streaming may be used for the session — which is what the SDK enforces — and treat progressive delivery as a property of the provider that no flag announces.
>
> **The value is server data and can change without an SDK release.** Read it for the session with `getSessionInfo()` rather than assuming it.

### PersoUtilServer

> **Server-side only**: Available from `perso-interactive-sdk-web/server`.

Server-side alias for the internal `PersoUtil` class, kept for internal use. Use the
top-level functions above (for example `getLLMs({ apiKey })`) instead.

### Get session info

```typescript
function getSessionInfo(options: {
  sessionId: string;
}): Promise<SessionInfo>;
```

| Field | Required | Description |
|-------|----------|-------------|
| `sessionId` | Yes | Session ID |

```typescript
const info = await getSessionInfo({ sessionId });

if (info.stt_type?.mode === 'STREAMING') {
  // Use startRealtimeSTT(); startProcessSTT() rejects a STREAMING session
}
```

**Returns:** `SessionInfo` — see [SessionInfo](#sessioninfo).

#### `SessionInfo`

```typescript
interface SessionInfo {
  session_id: string;
  client_sdp: string | null;
  server_sdp: string | null;
  prompt: Prompt | null;   // null on an interactive-agent session
  document?: string | null;
  llm_type: LLMType | null; // null on an interactive-agent session
  interactive_agent_config?: InteractiveAgentConfig | null; // null or absent when no agent is configured
  model_style: ModelStyle;
  tts_type: TTSType | null; // null on a session created without TTS
  stt_type: STTType | null;
  text_normalization_config: TextNormalizationConfig | null;
  text_normalization_locale: string | null;
  stt_text_normalization_config: TextNormalizationConfig | null;
  stt_text_normalization_locale: string | null;
  ice_servers: RTCIceServer[] | null;
  status: SessionStatus;
  termination_reason: string | null;
  duration_sec: number;
  created_at: string;
  session_acls: string[];
  padding_left: number | null;
  padding_top: number | null;
  padding_height: number | null;
  background_image: BackgroundImage | null;
  capability: SessionCapability[];
  mcp_servers: MCPServer[];
}

type SessionStatus = 'CREATED' | 'EXCHANGED' | 'IN_PROGRESS' | 'TERMINATED';
```

Object-valued configuration fields are nullable even where the wire schema marks
them required: a session created without a background image or a normalization
config omits them, and a non-null promise here would turn a missing field into a
property access on `null`.

`interactive_agent_config` is set when an interactive agent runs the session's LLM
turns; `prompt` and `llm_type` are then `null`. See [Interactive agent](#interactive-agent).
The field is optional on `SessionInfo` and `SessionTemplate`: it is `null` or absent
when no agent is configured, so check it with `if (info.interactive_agent_config)`.
Objects you build yourself (test mocks, fixtures) can leave it out.

`stt_type` is the field the SDK reads to decide which interaction mode is available.
`stt_type.mode === 'STREAMING'` requires `startRealtimeSTT()`; `NON_STREAMING`
(or no `stt_type`) requires `startProcessSTT()` — see [STT interaction modes](#stt-interaction-modes).

`termination_reason` is an **open string**, not a union: the server adds reasons
without a protocol bump. Known values are `GRACEFUL_TERMINATION`,
`SESSION_EXPIRED_BEFORE_CONNECTION`, `SESSION_LOST_AFTER_CONNECTION`,
`SESSION_MISC_ERROR`, `MAX_ACTIVE_SESSION_QUOTA_EXCEEDED`,
`MAX_MIN_PER_SESSION_QUOTA_EXCEEDED`, `TOTAL_MIN_PER_MONTH_QUOTA_EXCEEDED`, and
`INSUFFICIENT_CREDITS`.

## Session

### Stream LLM responses with full control (Advanced)

```typescript
function processLLM(options: ProcessLLMOptions): AsyncGenerator<LLMStreamChunk>;
```

| Parameter | Description |
|-----------|-------------|
| `options` | Configuration object containing message, optional tools, and abort signal |

**Returns:** `AsyncGenerator<LLMStreamChunk>` - An async generator that yields streaming chunks

This method provides fine-grained control over LLM streaming responses. It:
- Does NOT automatically trigger TTS/avatar speech
- Does NOT automatically update chat logs
- Sets `ChatState.LLM` for the duration of the turn; never sets `ANALYZING`/`SPEAKING`
- Gives you full control over the streaming response

**Use cases:**
- Custom UI rendering of streaming text
- Intercepting and modifying LLM responses
- Building custom chat interfaces
- Integration with external systems

**Example usage:**

```typescript
const controller = new AbortController();

for await (const chunk of session.processLLM({
  message: "Hello, how are you?",
  signal: controller.signal
})) {
  if (chunk.type === 'message') {
    console.log('Streaming:', chunk.message);
    if (chunk.finish) {
      console.log('Complete response:', chunk.message);
      // To make the avatar speak, send each finished sentence while the reply
      // streams rather than this whole text (see processTTSTF()).
    }
  } else if (chunk.type === 'tool_call') {
    console.log('Tool called:', chunk.tool_calls);
  } else if (chunk.type === 'tool_result') {
    console.log('Tool result:', chunk.result);
  } else if (chunk.type === 'error') {
    console.error('Error:', chunk.error);
  }
}
```

**Error handling:**

Failures are yielded, not thrown. Every failure — an LLM protocol error, the connection dropping mid-turn, the 10-round tool follow-up cap, or a streaming connection that cannot be opened at all — arrives as `{ type: 'error', error: LLMError }` and the generator then returns. A connection-open failure carries the connection reason on `error.code` (an open string you can log). The one throw is input validation: `processLLM({ message: '' })` throws `Error('Message cannot be empty')` on the first pull.

**Cancellation:**

```typescript
// Cancel the stream
controller.abort();
// An AbortController cannot be reset: create a new one for every turn.
// processLLM() with an already-aborted signal ends at once with no chunks.
// Aborted after text arrived, the stream still ends with one `finish: true`
// message chunk holding the partial reply: check `signal.aborted` before speaking it.

// Or break from the loop
for await (const chunk of session.processLLM({ message: "..." })) {
  if (someCondition) break; // Cleanly exits the generator
}
```

Aborting is graceful: no `AbortError` is raised. The loop simply ends — a final `message` chunk with `finish: true` and the partial text may still be yielded — and the partial turn is **not** committed to the history `getMessageHistory()` returns, so the next turn does not see truncated assistant text.

### Get message history

```typescript
function getMessageHistory(): ReadonlyArray<object>;
```

**Returns:** Read-only array of message history objects

Returns the conversation history used by the LLM. Entries are OpenAI-style chat messages and their shape depends on `role`:

| `role` | Fields |
|--------|--------|
| `user` | `{ role: 'user', content: string }` |
| `assistant` | `{ role: 'assistant', type: 'message', content: string }` for spoken text, or `{ role: 'assistant', type: 'tool_call', content: null, tool_calls: [...] }` when the LLM requested tools |
| `tool` | `{ role: 'tool', content: string, tool_call_id: string }` — `content` is the tool's return value as JSON, `tool_call_id` links it to the call it answers |

Only `role` is common to every entry; `type` is present on assistant entries only.

**Example usage:**

```typescript
const history = session.getMessageHistory();
console.log('Conversation has', history.length, 'messages');
```

### Transcribe audio to text

```typescript
function transcribeAudio(audio: Blob | File, language?: string): Promise<string>;
```

| Parameter | Required | Description |
|-----------|----------|-------------|
| `audio` | Yes | Audio data as Blob or File |
| `language` | No | Language code for STT (e.g., 'ko', 'en') |

**Returns:** Promise resolving to transcribed text

**Throws:**
- `STTError` if the request fails — the server's error code is on `.code`; when the connection could not be opened, `.code` carries the connection reason (an open string) instead
- `STTError` with `code: 'chunk_too_large'`, raised locally before anything is sent, when the audio exceeds 5 MiB as base64
- `Error` on a session whose STT type is streaming-only — use [`startRealtimeSTT()`](#realtime-stt-event-stream) instead

Converts audio to text using the STT API. This is a lower-level method compared to `startProcessSTT()`/`stopProcessSTT()` (and, on a `STREAMING` session, `startRealtimeSTT()`) - use it when you have pre-recorded audio or audio from external sources.

**Example usage:**

```typescript
// From a file input
const fileInput = document.querySelector('input[type="file"]');
const file = fileInput.files[0];
const text = await session.transcribeAudio(file, 'ko');

// From a Blob
const audioBlob = new Blob([audioData], { type: 'audio/wav' });
const text = await session.transcribeAudio(audioBlob);
```

### Transcribe audio (detailed response)

```typescript
function transcribeAudioDetailed(
  audio: Blob | File,
  language?: string
): Promise<STTResponse>;

interface STTResponse {
  text: string;
}
```

| Parameter | Required | Description |
|-----------|----------|-------------|
| `audio` | Yes | Audio data as Blob or File |
| `language` | No | Language code for STT (e.g., `'ko'`, `'en'`). When omitted, the server detects the language. |

**Returns:** `STTResponse` containing the transcribed text.

> The server's `stt.result` frame also carries `language` and `normalized_text`. The SDK keeps only `text`, so they are not exposed by `STTResponse`.

**Throws:**
- `STTError` if the request fails — the server's error code is on `.code`; when the connection could not be opened, `.code` carries the connection reason (an open string) instead
- `STTError` with `code: 'chunk_too_large'`, raised locally before anything is sent, when the audio exceeds 5 MiB as base64
- `Error` on a session whose STT type is streaming-only — use [`startRealtimeSTT()`](#realtime-stt-event-stream) instead

Same as `transcribeAudio()` but returns the `STTResponse` object form. Use this when you want an extensible result shape rather than a bare string.

```typescript
const result = await session.transcribeAudioDetailed(audioBlob, 'ko');
console.log(result.text);
```

### AI avatar speaks the 'message'

```typescript
function processTTSTF(message: string): void;
```

'message' must not be empty

The text is sent to the server, which handles TTS synthesis and lip-sync — the client neither
fetches audio nor chooses a transport. The message is appended to the chat log, but it is **not**
visible to `getMessageHistory()` and is not used as context by `processLLM()`.

While the AI avatar is preparing a response, ChatState.ANALYZING is set in 'Chat states'.
When speaking begins, ChatState.SPEAKING is set in 'Chat states'.

**Send one sentence per call.** When the text is a `processLLM()` reply, send each finished
sentence while the reply is still streaming; do not wait for the `finish` chunk and send the whole
reply in one call. Nothing is spoken until the whole paragraph has been synthesized, and a long
paragraph can stop partway on some voices. The server speaks the calls in order, so the sentences
play back to back. The same applies when you speak through `processTTS()` → `processSTF()`. Each
`processTTSTF()` call adds its own chat-log entry, so the reply shows there as one entry per
sentence. `processSTF()` adds none, so on that path show the reply in your own UI.

```typescript
// Splits finished sentences off `text`; the unfinished tail is kept for later.
// Japanese and Chinese end marks need no space after them, and a line break
// ends a sentence too, so list items without end marks are not run together.
// A number that starts a line (a list item such as `1. `) stays with its item.
function takeSentences(text: string): { sentences: string[]; rest: string } {
  const parts = text.split(/(?<=[.?!])(?<!(?:^|\n)\s*\d+\.)\s+|(?<=[。？！])(?![。？！])\s*|\s*\n\s*/);
  const rest = parts.pop() ?? '';
  return { sentences: parts, rest };
}

// Speaks a processLLM() reply one sentence at a time while it streams.
async function speakReply(session: Session, message: string, signal?: AbortSignal) {
  let queued = 0; // characters of the reply already sent
  for await (const chunk of session.processLLM({ message, signal })) {
    if (chunk.type === 'error') throw chunk.error;
    if (chunk.type !== 'message' || signal?.aborted) continue;
    const pending = chunk.message.slice(queued);
    const { sentences, rest } = chunk.finish
      ? { sentences: [pending], rest: '' }
      : takeSentences(pending);
    for (const sentence of sentences) {
      if (sentence.trim().length > 0) session.processTTSTF(sentence);
    }
    queued = chunk.message.length - rest.length;
  }
}
```

### Generate TTS audio from text

```typescript
function processTTS(
  message: string,
  options?: { resample?: boolean; locale?: string; output_format?: TTSOutputFormat }
): Promise<Blob | undefined>;
```

| Parameter          | Required | Description                                                        |
|--------------------|----------|--------------------------------------------------------------------|
| `message`          | Yes      | Text to convert to speech audio                                    |
| `options`          | No       | Options object                                                     |
| `options.resample` | No       | Whether to resample audio to TTS target sample rate (default: `false`) |
| `options.locale` | No       | Language locale code for TTS (e.g., `'ko'`, `'en'`). Overrides the voice's locale when specified. |
| `options.output_format` | No       | Audio output format. One of `TTSOutputFormat` (`'pcm'`, `'pcm_24000'`, `'pcm_44100'`, `'wav'`, `'wav_24000'`, `'wav_44100'`, `'mp3'`, `'mp3_44100'`). Defaults to WAV on a streamable voice and MP3 on any other. On a voice that is not streamable, **ask for a `wav*` or `mp3*` format** — see the PCM note below. |

**Returns:** `Blob` containing the audio, or `undefined` if the message is empty after filtering, if the request failed (the `TTSError` goes to the error handler), if the turn was interrupted by `clearBuffer()` or `stopSession()`, or if the session is already closed (after `stopSession()`, or after the session ended on a heartbeat failure; the call itself reports nothing). A dropped WebSocket alone does not close the session: the next call reconnects, and a failure is reported as a `TTSError`. The `Blob` is `audio/wav` on a streamable voice and when `resample: true` succeeds; on any other voice, with the default `resample: false`, the server's container is returned unchanged (e.g. `audio/mpeg` for mp3, the default when no `output_format` is given). If resampling fails on a streamable voice, the error goes to the error handler and the call resolves `undefined`; on any other voice the server's container is returned unchanged.

This function converts text to speech audio without making the AI avatar speak. Use this when you need the TTS audio file separately.

On a session whose `tts_type.streamable` is `true`, the clip comes back as WAV; on any other voice it comes back in the requested format (MP3 by default). The return value is a single `Blob` either way, and callers need no branch for it. A streamable voice accepts only `'pcm'`/`'pcm_24000'`, so any other `options.output_format` on one fails with a `TTSError`; omit `output_format` to get WAV. See [Only a streamable voice may stream](#only-a-streamable-voice-may-stream).

> **PCM formats outside a streamable voice are not playable.** `TTSOutputFormat`
> lists every format the server can produce, and `processTTS` decodes what it receives. The `pcm*` formats
> arrive headerless. On a voice that is not streamable, `processTTS` returns
> those bytes without building a container, so the `Blob` is not playable; ask
> for a `wav*` or `mp3*` format there. Such a `Blob` is typically typed
> `audio/wav`, so do not branch on `blob.type` to detect it. On a streamable voice only
> `'pcm'`/`'pcm_24000'` is accepted; `'pcm_44100'` fails with a `TTSError`. Raw PCM is reached
> through [`processStreamingTTS()`](#stream-tts-audio-from-text), whose decoder
> knows the rate by contract.

While processing, ChatState.TTS is set in the 'Chat states'.

**Example usage:**

```typescript
const audioBlob = await session.processTTS("Hello, world!");
if (audioBlob) {
  const audioUrl = URL.createObjectURL(audioBlob);
  const audio = new Audio(audioUrl);
  audio.play();

  // Remember to revoke the URL when done to prevent memory leaks
  audio.onended = () => URL.revokeObjectURL(audioUrl);
}

// With locale and output format (a voice that is not streamable;
// on a streamable voice, omit output_format)
const audioBlob = await session.processTTS("Hello, world!", {
  resample: false,
  locale: "en",
  output_format: "mp3"
});
```

**Error handling:**

If an error occurs during TTS processing, a `TTSError` is passed to the error handler set via `setErrorHandler()`; a resampling failure on a streamable voice arrives as a plain `Error`.

### Stream TTS audio from text

```typescript
function processStreamingTTS(
  message: string,
  options?: {
    locale?: string;
    output_format?: 'pcm' | 'pcm_24000';
  }
): Promise<StreamingTTSStream | undefined>;
```

| Parameter | Required | Description |
|-----------|----------|-------------|
| `message` | Yes | Text to convert to speech audio |
| `options.locale` | No | Language locale code for TTS (e.g., `'ko-KR'`) |
| `options.output_format` | No | Accepted for source compatibility and otherwise **ignored** — the streaming path always uses `pcm_24000` (24 kHz mono), which is the rate `stream.sampleRate` reports |

**Returns:** A `StreamingTTSStream`, or `undefined` if the message is empty after filtering or the streaming connection could not be opened (reported to `setErrorHandler()` as a `TTSError` whose `.code` carries the connection reason), or the call was interrupted by `clearBuffer()` or `stopSession()` before the stream opened (not reported to the error handler; see [Stop AI avatar speaking](#stop-ai-avatar-speaking)).

The streaming counterpart of `processTTS()`. Where that resolves with a finished `Blob`, this resolves as soon as the stream is established and hands back a stream of PCM chunks, so playback can start on the first chunk instead of the last. Emoji stripping and terminal punctuation match `processTTS()`.

`ChatState.TTS` is held from the call until the stream reaches a terminal state — drained, cancelled, or failed — so the state tracks audible output rather than just the request.

**Requires a session created with a streamable voice.** Pick `tts_type` from the [`getTTSs()`](#get-tts-list) entries whose `streamable` is `true`, or create the session from a session template whose `tts_type.streamable` is `true`; otherwise the call rejects with `TTSNotStreamableError` before any request goes out (a message that is empty after filtering resolves `undefined` before this check). See [Only a streamable voice may stream](#only-a-streamable-voice-may-stream) for the full table, plus [Streaming TTS (PCM)](#streaming-tts-pcm) for the PCM contract, the decoder, and why progressive delivery depends on the voice.

**Example usage:**

```typescript
import { PcmStreamDecoder } from "perso-interactive-sdk-web/client";

const stream = await session.processStreamingTTS("Hello, world!");
if (stream) {
  const decoder = new PcmStreamDecoder();
  for await (const chunk of stream) {
    const samples = decoder.decode(chunk);
    // feed `samples` to playback at `stream.sampleRate`
  }
}
```

Abandoning a turn should cancel the stream, which stops synthesis server-side where possible:

```typescript
await stream.cancel();
```

**Error handling:**

The method resolves with `undefined` when the text is empty after filtering or the streaming connection cannot be opened; a connection failure is reported to the error handler as a `TTSError` whose `.code` carries the connection reason (an open string such as `ws_closed` or `ws_session_not_ready`). Every later failure — a TTS protocol error, the connection dropping mid-request, or a top-level transport `error` — is a `TTSError` that is passed to the error handler **and** thrown from the iteration, so wrap `for await` in `try`/`catch`. `underlyingError.errorCode` is `0` for all of these; branch on `.code`. `cancel()` and `stopSession()` end the iteration silently: nothing is thrown and nothing reaches the error handler. A failure is delivered when the iterator reaches it — a stream that is neither iterated nor cancelled reports nothing and keeps `ChatState.TTS` set — so always consume the stream or call `cancel()`.

`TTSNotStreamableError` is the one failure that rejects the call itself rather than going to the error handler. It is usually a setup error: create the session with a streamable voice as described above. If the session could not be read, a later call may succeed.

```typescript
import { TTSNotStreamableError } from "perso-interactive-sdk-web/client";

let stream;
try {
  stream = await session.processStreamingTTS("Hello, world!");
} catch (error) {
  if (error instanceof TTSNotStreamableError) {
    // Usually a setup error: create the session with a tts_type whose `streamable` is true.
    console.error(`TTS type ${error.ttsType ?? "unknown"} cannot stream`);
  }
  throw error;
}
if (stream) {
  // consume `stream` as in the example above
}
```

`processTTS()` works on every voice, but it returns the whole clip at once, so it does not replace a stream.

### How audio reaches the avatar (STF)

STF (Speech-To-Face) drives the avatar's mouth from audio. **Audio always streams** — there is no upload-and-wait path. The server begins lip-syncing as the audio arrives, so first speech comes sooner for longer or live-generated clips, and you never choose the transport.

There are two paths, and the difference is **who produces the audio**:

| Path | Audio source |
|------|--------------|
| `processSTF(audio)` | **Client** — a file, the microphone, an external TTS, … |
| `processTTSTF(text)` | **Server** — you send text and the server synthesizes it |

The `processTTSTF` path sends only text, so there is no round-trip of downloading audio and re-uploading it; synthesis and lip-sync both run server-side. Both paths report completion the same way, so their ChatState transitions are identical.

The two paths also differ in session setup. Because `processSTF` sends client-produced audio, it **works on a session created without TTS** — omit `tts_type` from `createSessionId` and an STF session needs only `model_style`. The `processTTSTF` path needs the server to synthesize, so it requires a session with a `tts_type`. See [Capabilities](#capabilities).

> The only way for the client to send audio is `processSTF`. The old file-upload STF transport (`file_ref`) has been removed.

### Send audio to STF pipeline

```typescript
function processSTF(audio: StfAudioSource): Promise<void>;
/** @deprecated `message` has no effect. Call processSTF(audio). */
function processSTF(audio: StfAudioSource, message?: string): Promise<void>;

type StfPcmChunk = Float32Array | Int16Array | Uint8Array | ArrayBuffer;
type StfAudioSource = Blob | ReadableStream<StfPcmChunk> | AsyncIterable<StfPcmChunk>;
```

| Parameter | Required | Description |
|-----------|----------|-------------|
| `audio` | Yes | A finished clip (`Blob` — any container the browser can decode; WAV is parsed directly, everything else goes through `decodeAudioData`), or a live source (`ReadableStream` / `AsyncIterable` of PCM chunks) whose own end closes the turn. |
| `message` | No | **Deprecated since 2.0.1**, to be removed in the next major version. It has no effect: it is not spoken, shown, or added to the chat log, and the server ignores it. Drop the argument. |

> **`message` is deprecated since 2.0.1.** Call `processSTF(audio)`. Existing `processSTF(audio, message)` calls keep working with no change in behavior until the argument is removed in the next major version. To show the text on screen, render it in your own UI.

Sends audio to the STF (Speech-To-Face) pipeline. The audio streams to the server, which begins
lip-syncing before it has finished arriving. Callers never choose a transport — streaming is how
STF is delivered.

**Finished clips** (`Blob`) are decoded and resampled for you. **Live sources** carry raw PCM with
no metadata, so each chunk must already be mono 24 kHz — a `Float32Array` normalized to [-1, 1], or
s16le bytes (`Int16Array` / `Uint8Array` / `ArrayBuffer`). The turn opens at the first chunk (an
empty source never opens one) and closes when the source ends.

Overlapping `processSTF` calls are serialized: one streaming turn runs at a time, so a second call
waits for the first to finish instead of failing.

This method requires an active WebRTC connection (STF mode).

**Returns:** `Promise<void>` — resolves once the audio has been *transmitted*, not played. Follow
playback through the `SPEAKING` state.

**Throws:**
- `Error("processSTF requires WebRTC (STF mode)")` if the session has no active WebRTC connection
- `STFError` with `code: 'decode'` if a clip cannot be decoded
- `STFError` if the turn otherwise fails — `reason` plus an open-string `code`. See [STFError](#stferror)
- The source's own error, when a live source fails mid-utterance — audio already delivered still plays
- `TypeError` when called with three arguments, the removed 1.x `(audio, format, message)` form

A `clearBuffer()` interruption and a server rejection do **not** throw here: the call **resolves**
instead (see **Cancellation** and **Server rejection** below).

**Cancellation:** `clearBuffer()` cancels an open turn, stops consuming a live source, and tells
the server to discard buffered speech. The pending call then **resolves**, not rejects — an
interruption that was asked for is not a failure.

**Server rejection:** if the server rejects the turn, `processSTF` resolves but the audio never
plays, and an `STFError` with `code: 'server_rejected'` is reported to `setErrorHandler()`. The most
common cause is a server that does not implement streaming STF; that error is the only signal of it.

**ChatState transitions:** ANALYZING → SPEAKING. `ANALYZING` ends once the server answers the
turn: about when speech starts for a `Blob`, but only after the source ends for a live source,
so both states are on while a live source is still feeding.

**Example usage:**

```typescript
// Finished clip — any decodable container
const audioBlob = new Blob([audioData], { type: 'audio/wav' });
await session.processSTF(audioBlob);

// TTS output works the same way:
const ttsBlob = await session.processTTS('Hello');
if (ttsBlob) {
  await session.processSTF(ttsBlob);
}

// Live source — audio still being produced (external streaming TTS, mic, ...)
async function* livePcm(): AsyncIterable<Float32Array> {
  for await (const chunk of vendorTts.stream(text, { sampleRate: 24000, mono: true })) {
    yield chunk; // mono 24 kHz Float32
  }
}
await session.processSTF(livePcm()); // turn opens at the first chunk

// A fetch body of raw PCM is already a valid live source:
const res = await fetch(url, { method: 'POST', body: JSON.stringify({ text, format: 'pcm_24000' }) });
await session.processSTF(res.body!);
```

**Which one to pass**

| Situation | Pass | Why |
|-----------|------|-----|
| File upload, a recording, a `processTTS()` result | `Blob` | The SDK decodes and resamples it for you |
| External streaming TTS, microphone, live synthesis | Live source | Generation overlaps playback, so first speech is faster |
| Several clips as **separate utterances** | `Blob`, awaited in sequence | Each clip is its own turn |
| Several clips as **one continuous utterance** | One live source | No turn boundary, so there is no gap between them |
| A very long clip | Live source | A `Blob` queues its whole decoded PCM at once |

A live source has one contract: **each chunk must already be mono 24 kHz.** The chunks carry no
sample-rate metadata, so the SDK cannot verify or resample them per chunk. The rate is exported as
`STF_STREAM_SAMPLE_RATE` (24000) from `perso-interactive-sdk-web/client`.

> **Compressed audio cannot be a live source.** Live sources take raw PCM only — partial mp3/opus/webm
> chunks cannot be progressively decoded. Ask your provider for a raw output such as `pcm_24000`, or
> collect the finished audio and pass it as a `Blob`.

### Feeding an always-on microphone

A microphone never ends on its own, so the application decides where turns end.

The recommended structure is **one turn per speech segment**: a mute ends the turn, and each segment starts a fresh timeline.

```typescript
// Keep the mic open; capture at 24 kHz so there is nothing to resample.
const ctx = new AudioContext({ sampleRate: STF_STREAM_SAMPLE_RATE });
let controller: ReadableStreamDefaultController<Float32Array> | null = null;

node.port.onmessage = (e) => controller?.enqueue(e.data);

function onUnmute() {
  const segment = new ReadableStream<Float32Array>({
    start: (c) => { controller = c; },
    cancel: () => { controller = null; }   // clearBuffer cancels the turn -> here
  });
  void session.processSTF(segment);        // this segment is one turn
}

function onMute() {
  controller?.close();                     // ending the source ends the turn
  controller = null;
}
```

Do **not** just stop enqueuing chunks while leaving the turn open during a mute. End the turn instead: every later `processSTF` call waits in the queue behind a turn that never closes.

Two more things to watch:

- **Echo**: if the mic picks up the avatar's own voice from the speakers, it gets lip-synced back. Set `getUserMedia({ audio: { echoCancellation: true } })` or design for a headset.
- **Backpressure**: a live source cannot pause generation when transmission slows. When the channel is congested the SDK stops pulling from the source, so production code should watch `controller.desiredSize` and drop or measure.

### Stop AI avatar speaking

```typescript
function clearBuffer(): Promise<void>;
```

You can stop the AI avatar's response. If called before speech starts, the pending speech will not begin. If speech has already started, it stops within a fraction of a second.

This is the barge-in call. Beyond the server-side speech buffer it cancels everything the SDK is driving on the caller's behalf:

- the active STF turn — a pending `processSTF()` **resolves**, and a live source stops being pulled
- any TTS request in flight — a cancel is sent at once (not deferred to the next chunk), a pending `processTTS()` resolves `undefined`, and an open `processStreamingTTS()` stream ends silently with no further chunks and nothing reported to the error handler

A call that was already in flight when `clearBuffer()` ran stays cancelled. Calls your app makes afterwards speak as usual, so also stop whatever is still producing the interrupted reply, such as your own LLM loop or a `processLLM()` generator (see below).

It does **not** cancel a `processLLM()` generator the caller is iterating. Pass an `AbortSignal` in `ProcessLLMOptions` and abort it instead.

It also leaves an open [`startRealtimeSTT()`](#realtime-stt-event-stream) cycle running, so a barge-in stops the avatar without ending the listening cycle.

### STT interaction modes

An STT type works in exactly one of two modes, and the mode is fixed when the
session is created:

| `mode` | Behavior |
|--------|----------|
| `NON_STREAMING` | The whole utterance is recorded, then transcribed on stop |
| `STREAMING` | Audio is sent while the user speaks; interim text arrives during the utterance |

`STREAMING` types additionally carry `end_of_turn_detection`. When it is `true`
the provider detects utterance boundaries itself, so a single recording carries
a whole conversation and each utterance is delivered as it is committed.

The two modes are mutually exclusive, fixed by the session's STT type. **The calling
code differs between modes.** `startProcessSTT()` serves `NON_STREAMING` sessions
only — it rejects with `STTError` `code: 'mode_unsupported'` on a `STREAMING` session.
`startRealtimeSTT()` serves `STREAMING` sessions only — on a `NON_STREAMING`
session it returns the stream synchronously, but the loop throws `STTError`
`code: 'mode_unsupported'` before the mic opens. Choose the behavior by passing
the appropriate `stt_type` to `createSessionId()`.

Both checks read the session's STT type from the session row. If that lookup
fails, neither method rejects up front: `startProcessSTT()` records as usual and
`startRealtimeSTT()` opens the microphone, and the server reports a mismatched
mode instead (a `STREAMING` session then fails on `stopProcessSTT()`).

Discover which types support streaming with `getSTTs()`, whose `mode` and
`end_of_turn_detection` fields identify them.

#### What the caller has to know

The mode determines *which call to make*, *where the transcript arrives*, and
*whether the microphone stays open* — all visible to the user, so the UI has to know.

| Session | Call | Transcript arrives at | Microphone | UI shape |
|---------|------|-----------------------|------------|----------|
| `NON_STREAMING` | `startProcessSTT()` / `stopProcessSTT()` | `stopProcessSTT()` return value | Opened per turn | Push-to-talk |
| `STREAMING` | [`startRealtimeSTT()`](#realtime-stt-event-stream) | `partial` / `utterance` events in the loop | Opened per turn | Push-to-talk + provisional text |
| `STREAMING` + `end_of_turn_detection` | [`startRealtimeSTT()`](#realtime-stt-event-stream) | **`utterance` events** in the loop | **Open for the whole conversation** | Live indicator, no button |

`mode` picks the call; `end_of_turn_detection` then shapes the UI:

- **The UI shape differs.** A microphone that stays open for the conversation
  has no press-and-hold button; it needs a live indicator and a barge-in path
  (`clearBuffer()`).
- **Feature availability differs.** `transcribeAudio()` is rejected on a
  streaming session and `lastRecordedAudioFile` is only populated on a
  non-streaming one, so an "upload a file" or "play back what I said" control
  has to be hidden accordingly.

Most applications never query this at runtime. Whoever creates the session picks the
`stt_type`, so the mode is already known and can be passed to the client.
`getSessionInfo()` is for the case where it is not — a session created by
another service, or a template-created session where the browser receives only
the id. It needs no API key.

```typescript
const info = await getSessionInfo({ sessionId });
const isStreaming = info.stt_type?.mode === 'STREAMING';
const alwaysOn = info.stt_type?.end_of_turn_detection === true;

if (isStreaming) {
  const stt = session.startRealtimeSTT({ language: 'ko' });
  // Only stop() ends a cycle, with or without end-of-turn detection:
  // release-to-send for push-to-talk, "end conversation" when alwaysOn.
  stopButton.onclick = () => stt.stop();
  for await (const event of stt) {
    if (event.type === 'partial') showInterim(event.text);
    if (event.type === 'utterance') await reply(event.text);
  }
} else {
  // NON_STREAMING: the transcript comes back from stopProcessSTT().
  await session.startProcessSTT({ language: 'ko' });
  const text = await session.stopProcessSTT();
  await reply(text);
}
```

### Start STT recording

```typescript
function startProcessSTT(timeout?: number): Promise<void>;
function startProcessSTT(options?: {
  timeout?: number;
  language?: string;
}): Promise<void>;
```

| Parameter | Required | Description |
|-----------|----------|-------------|
| `timeout` | No | Milliseconds after which recording stops automatically |
| `options.language` | No | Language code (e.g. `'ko'`). Passed as the default for the following `stopProcessSTT()` call; an explicit `stopProcessSTT(language)` wins |

Starts microphone recording on a `NON_STREAMING` session. The whole utterance is
recorded locally (WAV) and sent for transcription when `stopProcessSTT()` is called.

On a `STREAMING` session this call rejects immediately with `STTError`
`code: 'mode_unsupported'` before the microphone opens. Use
[`startRealtimeSTT()`](#realtime-stt-event-stream) there instead. If the session
row cannot be read, the mode check is skipped and recording proceeds; see
[STT interaction modes](#stt-interaction-modes).

**How it works:**
1. Records the microphone (client-side)
2. Sends the whole utterance for transcription on `stopProcessSTT()`
3. Returns the transcribed text via `stopProcessSTT()`

**Throws:**
- `STTError` `code: 'mode_unsupported'` on a `STREAMING` session — use `startRealtimeSTT()` instead (skipped when the session row cannot be read)
- `Error` if already recording
- `Error` if microphone access is denied

**Browser Support:**
- Chrome 66+
- Firefox 76+
- Safari 14.1+
- iOS Safari 14.5+
- Edge 79+

### Stop STT recording and transcribe

```typescript
function stopProcessSTT(language?: string): Promise<string>;
```

| Parameter | Required | Description |
|-----------|----------|-------------|
| `language` | No | Language code for STT (e.g., 'ko', 'en'). Overrides the `language` given to `startProcessSTT()`; omit to use that default |

Stops recording and resolves with the transcript. The recorded audio is sent for
transcription over the session WebSocket.

**Returns:** Promise resolving to the transcribed text (string)

**Throws:**
- `STTError` if the transcription request fails
- `Error("STT recording is not in progress")` if the recorder exists but is not recording
- `Error("STT recording has not been started")` if `startProcessSTT()` was not called

**Usage Example:**

```typescript
await session.startProcessSTT({ language: 'ko' });

// ... user speaks ...

try {
  const text = await session.stopProcessSTT();
  console.log('Transcribed:', text);

  if (text.trim().length > 0) {
    // Drive the pipeline yourself: speakReply() (see processTTSTF()) speaks the
    // reply one sentence at a time and throws the LLM's error.
    await speakReply(session, text.trim());
  }
} catch (error) {
  if (error instanceof STTError) {
    console.error('STT failed:', error.code, error.message);
  } else {
    console.error('Turn failed:', error);
  }
}
```

#### `SttPartial`

```typescript
interface SttPartial {
  text: string;          // confirmed prefix + current interim hypothesis
  finalText: string;     // confirmed prefix only
  utteranceSeq?: number; // utterance this hypothesis belongs to
}
```

Render `text` as provisional UI and treat `finalText` as settled. In
end-of-turn detection mode both reset at every utterance boundary.

#### `SttUtterance`

```typescript
interface SttUtterance {
  seq: number;            // monotonically increasing utterance index
  text: string;           // raw transcript of this utterance
  normalizedText: string; // normalized form (numbers, units, etc. written out)
  language: string;       // language the server identified, e.g. 'ko'; '' when unknown
}
```

Committed by end-of-turn detection or by `stop()`. `normalizedText` can differ from
`text` when the STT provider post-processes the raw result (e.g. "twenty three" ->
"23").

### Realtime STT event stream

```typescript
function startRealtimeSTT(options?: { language?: string }): RealtimeSttStream;

interface RealtimeSttStream extends AsyncIterable<RealtimeSttEvent> {
  stop(): void;
}

type RealtimeSttEvent =
  | { type: 'started' }
  | ({ type: 'partial' } & SttPartial)
  | ({ type: 'utterance' } & SttUtterance)
  | { type: 'finished'; utteranceCount: number };
```

Starts one realtime STT cycle on a `STREAMING` session and returns it as an event
stream. It is the only way to transcribe on a `STREAMING` session
(`startProcessSTT()` serves `NON_STREAMING` only): every result of the cycle arrives
in one `for await` loop, in the order the server produced it — `started`, any number of `partial` and `utterance`,
then one `finished`, after which the loop ends.

**One start-stop pair is one cycle.** With or without end-of-turn detection, only
`stop()` ends the cycle, and it does so immediately: the microphone is released at
once, any unconfirmed speech arrives as one last `utterance`, then `finished`.
End-of-turn detection only changes *when* utterances arrive — several inside the
cycle at each detected boundary, instead of one after `stop()`. Called before the
microphone opens, `stop()` keeps it from opening at all and the loop yields only
`finished` (`utteranceCount: 0`). Called while the stream is still connecting, the
speech captured so far is not dropped: it is sent once the stream opens, and the
cycle then stops as usual. Breaking out of the loop is the same
as `stop()`, with the remaining events discarded. `stop()` is idempotent; there is
no separate cancel.

**Failures are thrown from the loop** as `STTError` (server `realtime_stt.error`,
a dropped socket, `stopSession()`), or as the browser's error when the microphone
is denied. A session whose STT type is not `STREAMING` throws `STTError`
`code: 'mode_unsupported'` before the microphone opens — there is no fallback to
recording. If the session row cannot be read, the check is skipped: the
microphone opens and the server decides.

**Isolated from the rest of the session.** The cycle does not feed
the error handler, and needs no prior setup.
`clearBuffer()` leaves it running, so a barge-in stops the avatar without ending
the listening cycle. It does take the session's single STT slot: `startRealtimeSTT()`
throws synchronously and `startProcessSTT()` rejects while a cycle is open, and the
slot is held until `finished` (the server allows one stream per connection).
`isSTTRecording()` returns `true` for that span, and the `RECORDING` chat state is
on while the cycle is open. Under end-of-turn detection, an utterance that closely
matches one of the last three lines the avatar spoke through `processTTSTF()` is
dropped before it reaches the `for await` loop. Utterances shorter than three words
are never dropped. Words are counted by spaces, so text written without spaces, such
as Japanese or Chinese, is never dropped. Speech sent with `processSTF()` is not
compared; on that path rely on the browser's echo cancellation or headphones.

**Time limits are the app's call.** There is no `timeout` option. The server bounds
every stream on its own: past 600 s (3600 s under end-of-turn detection) it ends with
`STTError` `code: 'stream_max_duration'`, and after 30 s with neither audio nor
`stop()` with `code: 'stream_idle_timeout'` (an open microphone keeps sending audio,
so in practice this means the audio stopped flowing). Both are thrown from the loop
and release the microphone. For a shorter, app-defined limit, call `stop()` yourself:

```typescript
const stt = session.startRealtimeSTT({ language: 'ko' });
AbortSignal.timeout(15_000).addEventListener('abort', () => stt.stop(), { once: true });
```

```typescript
// Push-to-talk: one cycle per press
const stt = session.startRealtimeSTT({ language: 'ko' });
talkButton.onpointerup = () => stt.stop();

let finalText = '';
try {
  for await (const event of stt) {
    if (event.type === 'partial') caption.textContent = event.text;
    if (event.type === 'utterance') finalText += event.text;
  }
} catch (error) {
  console.error('STT failed', error);
}
// Past the loop: `finished` arrived and the cycle is over.
```

```typescript
// End-of-turn detection: one cycle for the whole conversation
const stt = session.startRealtimeSTT({ language: 'ko' });
endButton.onclick = () => stt.stop();

for await (const event of stt) {
  if (event.type === 'partial' && avatarIsSpeaking) {
    await session.clearBuffer(); // stops the avatar; the cycle keeps listening
  }
  if (event.type === 'utterance') {
    const message = event.text.trim();
    if (message.length === 0) continue; // processLLM() throws on ''
    // speakReply() (see processTTSTF()) speaks the reply one sentence at a time
    await speakReply(session, message).catch((error) => console.error('LLM error:', error));
  }
}
```

### Check STT recording status

```typescript
function isSTTRecording(): boolean;
```

**Returns:** `true` if STT recording is currently in progress or has audio pending from timeout, `false` otherwise

This method returns `true` in the following cases:
1. A `NON_STREAMING` recording is active (after `startProcessSTT()` and before `stopProcessSTT()`)
2. A `STREAMING` cycle via `startRealtimeSTT()` is open (until its `finished`)
3. On a `NON_STREAMING` session, recording was automatically stopped by `timeout` but `stopProcessSTT()` has not been called yet (the recorded audio is pending)

**Usage Example:**

```typescript
if (!session.isSTTRecording()) {
  await session.startProcessSTT();
} else {
  const text = await session.stopProcessSTT();
  // Handle transcribed text
}
```

### Get last recorded audio file

```typescript
public lastRecordedAudioFile: File | null;
```

**Returns:** The last recorded WAV audio file from STT processing, or `null` if no recording has been made.

After calling `stopProcessSTT()`, you can access the recorded audio file for playback or other purposes.

**Usage Example:**

```typescript
// Start recording
await session.startProcessSTT();

// ... user speaks ...

// Stop recording and get transcribed text (language parameter is optional)
const text = await session.stopProcessSTT();

// Access the recorded audio file
if (session.lastRecordedAudioFile) {
  const audioUrl = URL.createObjectURL(session.lastRecordedAudioFile);
  const audio = new Audio(audioUrl);
  audio.play();
  
  // Remember to revoke the URL when done to prevent memory leaks
  audio.onended = () => URL.revokeObjectURL(audioUrl);
}
```

### Get AI avatar's media(video + audio) stream

```typescript
function getRemoteStream(): MediaStream | undefined;
```

**Returns:** `MediaStream | undefined` — `undefined` if the Perso renderer is not yet initialized.

It can be used for various purposes such as recording.

### Get 'SessionID'

```typescript
function getSessionId(): string;
```

**Returns:** Session ID (string)

### Specifies the HTMLVideoElement to display the AI avatar video

```typescript
function setSrc(element: HTMLVideoElement);
```

| Parameter | Description |
|-----------|-------------|
| `element` | HTMLVideoElement (`<video>`) where the AI avatar's video will be rendered |

### Adjusts the size of the AI Avatar video during execution

```typescript
function changeSize(width: number, height: number);
```

| Parameter | Description |
|-----------|-------------|
| `width` | AI Avatar video width |
| `height` | AI Avatar video height |

You can change the size of the AI avatar even after the session has been created.

### Callback for when the session is closed

```typescript
function onClose(callback: (manualClosed: boolean) => void): () => void;
```

| Parameter | Description |
|-----------|-------------|
| `callback` | Callback function invoked once, when the session closes |

**Callback parameter:**

| Parameter | Description |
|-----------|-------------|
| `manualClosed` | `true` if the user closed the session with `stopSession()`, `false` if it closed first for another reason: quota exceeded, a network error, or a connection timeout |

**Returns:** `removeOnClose` - function to remove the callback

The callback runs once per session, with the reason the session first closed. `stopSession()` is not followed by a `false` call, and `stopSession()` on a session that the server or the network already closed does not call it again with `true`. Do your cleanup on every call rather than only when `manualClosed` is `true`. Subscribe before the session closes: the call is not replayed, so a callback added after the close never runs.

In non-WebRTC mode — a session created without the STF capability (no `using_stf_webrtc`), so there is no `Perso` connection — the callback never fires and a no-op unsubscribe is returned. Such a session is kept alive by a heartbeat instead; detect its termination through `setErrorHandler()`, which receives the heartbeat failure that closes it.

### Subscribe to conversation log changes from the session

```typescript
function subscribeChatLog(callback: (chatLog: Array<Chat>) => void): () => void;
```

| Parameter | Description |
|-----------|-------------|
| `callback` | Callback function for receiving conversation log updates |

**Chat interface:**

```typescript
interface Chat {
  isUser: boolean; // true - user, false - AI avatar
  text: string; // conversation
  timestamp: Date; // conversation timestamp
}
```

**Returns:** `unsubscribeChatLog` - function to unsubscribe

Receive the entire conversation log whenever it's updated. The array is ordered **newest first**: `chatLog[0]` is the most recent entry, so reverse it (or iterate from the end) to render in chronological order.

### Subscribe to 'Chat states' changes from the session

```typescript
function subscribeChatStates(
  callback: (chatStates: Set<ChatState>) => void
): () => void;
```

| Parameter | Description |
|-----------|-------------|
| `callback` | Callback function for receiving chat state changes |

**Callback parameter:**

| Parameter | Description |
|-----------|-------------|
| `chatStates` | A set containing the processes currently in progress. Multiple states can be included at the same time. If empty, it indicates an available state. |

**Returns:** `unsubscribeChatStates` - function to unsubscribe

Receive 'Chat states' changes during conversation.

### Set error handler

```typescript
function setErrorHandler(callback: (error: Error) => void): () => void;
```

| Parameter | Description |
|-----------|-------------|
| `callback` | Callback function that receives errors the SDK cannot deliver as a rejection — failures that surface after a call has returned (for example `processTTS()` and `processTTSTF()` failures). LLM failures are not sent here; they arrive as `error` chunks from `processLLM()` |

**Returns:** Function to remove the error handler

The handler receives:

| Error | Raised by |
|-------|-----------|
| `TTSError` | `processTTS()` (the call then resolves `undefined`; a resampling failure on a streamable voice arrives as a plain `Error` instead); `processStreamingTTS()` — a streaming connection that will not open (resolves `undefined`) and every mid-stream failure, which is also thrown from the iteration |
| `STFError` | `code: 'server_rejected'` — the server refused an STF turn (`processSTF()` still resolves); `code: 'channel_closed'` — `processTTSTF()` could not send its request |
| `ApiError` / `Error` | The heartbeat of a non-WebRTC session failed; the session is closed afterwards |

Errors that reject a call — `stopProcessSTT()`, `transcribeAudio()`, `processSTF()` (other than the two codes above), `TTSNotStreamableError` — are not duplicated into the handler. STT failures never reach it: `stopProcessSTT()` rejects, and a `startRealtimeSTT()` cycle throws from its `for await` loop. `processLLM()` never uses it: its failures are yielded as `error` chunks.

### Log session event

```typescript
function logSessionEvent(detail?: string | Record<string, unknown>): Promise<void>;
```

Sends a `SESSION_LOG` event for the current session. Use this to record custom analytics or debugging information.

| Parameter | Description |
|-----------|-------------|
| `detail` | Optional event description. Strings are sent as-is; objects are JSON-stringified. |

**Usage:**

```typescript
// String detail
await session.logSessionEvent("user clicked submit button");

// Object detail (JSON-stringified internally)
await session.logSessionEvent({ action: "button_click", target: "submit" });

// No detail
await session.logSessionEvent();
```

### Stop session

```typescript
function stopSession();
```

Closes the session and ends the AI avatar conversation immediately. On a WebRTC session, `onClose` callbacks receive `true`, unless the session had already closed: if the server, the network, or a connection timeout closed it first, they received `false` then and are not called again. `stopSession()` releases the connection either way.

## ChatState

```typescript
enum ChatState {
  RECORDING = "RECORDING",
  LLM = "LLM",
  ANALYZING = "ANALYZING",
  SPEAKING = "SPEAKING",
  TTS = "TTS",
}
```

These values represent the conversation state.

| State | Description |
|-------|-------------|
| `RECORDING` | An STT recording (`startProcessSTT()`) or a `startRealtimeSTT()` cycle is open. |
| `LLM` | The LLM is generating a response to the user's message. |
| `ANALYZING` | A `processSTF()` or `processTTSTF()` turn is being prepared or has been sent, and the server has not answered it yet. It can overlap `SPEAKING`: a live `processSTF()` source keeps it on until the source ends. |
| `SPEAKING` | The AI avatar is speaking. It follows the server's rendering, so it turns on and off about half a second before the audio you hear. |
| `TTS` | `processTTS()` is generating audio from text, or a `processStreamingTTS()` stream is still open — the state is held until that stream is drained, cancelled, or fails. |

## ChatTool

Perso Interactive supports 'Tool calling'.  
There are two types of tool calling: Remote MCP tool and Client tool.  
Remote MCP tools can be registered and managed through the Perso Interactive back office.  
This section explains Client tools only.

### What is 'Client tool'?

A Client tool is an external module or function that performs tasks that the LLM (Large Language Model) cannot execute directly.  
In other words, it's a tool that enables the LLM to carry out real-world actions—such as data retrieval, calculations, or file processing—that it can't handle by "just talking."

LLM → calls Client tool → performs actual operation → returns result  
The LLM only knows how and when to use the Client tool.  
The Client tool handles the actual logic.

'ChatTool' is a Perso Interactive class used to define a Client tool and register it with the LLM.

```typescript
class ChatTool<TArg = any, TResult extends object = object> {
  constructor(
    public name: string,
    public description: string,
    public parameters: object,
    public call: (arg: TArg) => TResult | Promise<TResult>,
    public executeOnly: boolean = false
  );
}
```

| Parameter | Required | Description |
|-----------|----------|-------------|
| `name` | Yes | The name of the ChatTool. It must be a unique value that distinguishes it from other tools (such as Remote MCP tools or Client tools). |
| `description` | Yes | A description of the ChatTool's purpose and functionality. Since the LLM refers to this information to understand how and when to use the Client tool, it should be written clearly. |
| `parameters` | Yes | The parameters required to call this ChatTool, defined in JSON Schema format. |
| `call` | Yes | Defines the actual operation. You can implement the necessary logic—such as connecting to external APIs—and return the result as an Object. |
| `executeOnly` | No | Set to true if the LLM does not need to provide a response after the ChatTool is executed. In some special cases (e.g., when multiple tools are requested simultaneously), this setting may be ignored. On an [interactive agent](#interactive-agent) session the agent decides per call and its `execute_only` value overrides this setting. Default: `false` |

### Example: Using a Client tool

Suppose you want the LLM to provide real-time weather information.  
(However, by default, an LLM cannot provide real-time weather data.)  
But, you already have a function that retrieves weather information.

```typescript
/**
 * Retrieves the current weather for a given location
 * @param location - City and country, e.g. 'San Francisco, CA' / examples: 'New York, US', 'Seoul, KR'
 * @param units - The temperature unit to use, enum Units
 * @returns Weather
 */
function getCurrentWeather(
    location: string,
    units: Units = Units.CELSIUS
): Promise<Weather> {
    ...
}

enum Units {
    CELSIUS = 'celsius',
    FAHRENHEIT = 'fahrenheit'
}

interface Weather {
    temperature: number,
    condition: string,
    humidity: number,
    wind: number
}
```

You can define a ChatTool to expose getCurrentWeather as a Client tool and register it with the LLM.  
Below is an example ChatTool definition based on getCurrentWeather.

```typescript
const chatTool = new PersoInteractive.ChatTool(
  "get_current_weather",
  "Retrieves the current weather for a given location",
  {
    type: "object",
    properties: {
      location: {
        examples: ["New York, US", "Seoul, KR"],
        type: "string",
        description: "City and country, e.g. 'San Francisco, CA'",
      },
      units: {
        type: "string",
        description: "The temperature unit to use",
        enum: ["celsius", "fahrenheit"],
        default: "celsius",
      },
    },
    required: ["location", "units"],
  },
  async (arg) => {
    const location: string = arg.location;
    // convert string to Units, 'celsius' -> Units.CELSIUS
    const units = Object.values(Units).find((v) => v === arg.units);
    if (units === undefined) {
      return { result: "failed" };
    }

    try {
      const weather = await getCurrentWeather(location, units);
      return {
        temperature: `${weather.temperature}${
          units === Units.CELSIUS ? "℃" : "℉"
        }`, // 30℃, 86℉
        condition: weather.condition, // e.g. 'Mostly clear'
        humidity: `${weather.humidity}%`, // e.g. 68%
        wind: `${weather.wind}km/h`, // e.g. 10.3km/h
      };
    } catch (error) {
      return { result: "failed" };
    }
  },
  false
);
```

### Example Interaction

When a user asks:  
&emsp;"Tell me the current weather in Seoul."

The LLM analyzes the request and asks the client to execute the 'get_current_weather' tool.  
It sends the tool name and the arguments needed for execution:  
&emsp;name : 'get_current_weather'  
&emsp;arg.location : 'Seoul' (or 'Seoul, KR')  
&emsp;arg.units : 'celsius' (since no specific unit was mentioned, the default 'celsius' is used)

The client receives the 'get_current_weather' request, finds the ChatTool with that name, and calls call(arg).  
The result is returned to the LLM, which then generates a suitable response.

Example:  
&emsp;Q. Tell me the current weather in Seoul.  
&emsp;A. It's currently 30°C in Seoul with 68% humidity and clear skies.

&emsp;Q. Tell me the current weather in Seoul, in Fahrenheit.  
&emsp;A. It's currently 86°F in Seoul with 68% humidity and clear skies.

## ApiError

An error that occurs while using the Perso Interactive API. They include details such as the error type and description.

```typescript
class ApiError extends Error {
  constructor(
    public errorCode: number,
    public code: string,
    public detail: string,
    public attr?: string
  );
}
```

| Property | Required | Description |
|----------|----------|-------------|
| `errorCode` | Yes | HTTP error code |
| `code` | Yes | Error code string |
| `detail` | Yes | Detailed error description |
| `attr` | No | Additional attribute information |

## SessionCreationError

An error thrown by `createSessionId()` (including the `getSessionTemplate` path) when the underlying API returns an `ApiError`. Extends `ApiError`, so existing `instanceof ApiError` branches keep working — use this subclass when you want to distinguish session creation failures from other API errors.

```typescript
class SessionCreationError extends ApiError {
  constructor(source: ApiError);
}
```

The original `errorCode`, `code`, `detail`, and `attr` fields are preserved verbatim from the server response. The SDK does not parse `detail` strings — callers inspect the raw fields to decide how to react. When session creation fails because a feature is unavailable to the caller, the relevant signals are typically:

| Server response | Typical meaning | SDK error |
|-----------------|-----------------|-----------|
| `code: "does_not_exist"` (often with `attr` set) | Referenced resource (e.g. prompt) does not exist | `DoesNotExistError` (subclass of `SessionCreationError`) |
| `code: "not_in_organization"` | Resource exists but is not assigned to the caller's organization | `NotInOrganizationError` (subclass of `SessionCreationError`) |
| `code: "invalid"` with a `"… not found"` detail | Org-level feature (STT/TTS/LLM/Model Style) is not assigned | `SessionCreationError` — inspect `detail` |

## DoesNotExistError

A `SessionCreationError` subclass thrown when the server's response `code` is `"does_not_exist"` — the referenced resource (e.g. an invalid `prompt_id`) does not exist at all. The `attr` field, when present, identifies which input field referenced the missing resource (e.g. `"prompt"`).

```typescript
class DoesNotExistError extends SessionCreationError {
  constructor(source: ApiError);
}
```

## NotInOrganizationError

A `SessionCreationError` subclass thrown when the server's response `code` is `"not_in_organization"` — the resource exists in the platform catalog but is not assigned to the caller's organization (e.g. an LLM/TTS/STT type that requires admin enablement). The `attr` field, when present, identifies which input field referenced the unavailable resource.

```typescript
class NotInOrganizationError extends SessionCreationError {
  constructor(source: ApiError);
}
```

**Usage Example:**

```typescript
import {
  createSessionId,
  DoesNotExistError,
  NotInOrganizationError,
  SessionCreationError,
  ApiError
} from 'perso-interactive-sdk-web/server';

try {
  const sessionId = await createSessionId({ apiKey, params });
} catch (err) {
  if (err instanceof DoesNotExistError) {
    // e.g. invalid prompt_id — err.attr identifies which input field.
  } else if (err instanceof NotInOrganizationError) {
    // Resource exists but not enabled for this organization.
  } else if (err instanceof SessionCreationError) {
    // Other session creation failures (still has errorCode/code/detail/attr).
  } else if (err instanceof ApiError) {
    // Any other API error.
  } else {
    throw err;
  }
}
```

> When chaining `instanceof` checks, order from narrowest to broadest:
> `DoesNotExistError` / `NotInOrganizationError` → `SessionCreationError` → `ApiError`. Because `SessionCreationError extends ApiError`, an `ApiError` check first would absorb every session creation error.

## LLMError

An error that occurs during an LLM turn, which wraps `ApiError` and `LLMStreamingResponseError`. `processLLM()` yields it as an `error` chunk. A protocol failure's code is forwarded on `.code`.

```typescript
class LLMError extends Error {
  public underlyingError: ApiError | LLMStreamingResponseError;
  get code(): string | undefined;
}
```

| Property | Description |
|----------|-------------|
| `underlyingError` | The underlying error (`ApiError` or `LLMStreamingResponseError`). For a transport-level failure the wrapped `ApiError` status is `0`, since it carries no HTTP status |
| `code` | The LLM protocol error code, or the connection reason (an open string) when the transport failed. `undefined` only when `underlyingError` is an `LLMStreamingResponseError`: from `processLLM()` that is the 10-round tool follow-up cap |

Match `code` against the exported `LLM_ERROR_CODE` table:

| Member | Value | Meaning |
|--------|-------|---------|
| `CANCELLED` | `cancelled` | The turn was aborted by a cancel (barge-in). A client-requested stop, **not a failure** — the SDK converts it into a normal end of iteration, so `processLLM()` consumers never observe an `error` chunk with this code |
| `BUSY` | `llm_busy` | Past the per-connection in-flight LLM cap |
| `RATE_LIMITED` | `ws_rate_limited` | Too many requests on the connection |
| `IDLE_TIMEOUT` | `llm_idle_timeout` | SDK-raised: no frame arrived within the idle window |

When the streaming connection cannot be opened, or drops mid-turn, its reason
(`ws_closed`, `ws_disposed`, or the server's pre-accept reason such as
`ws_session_not_ready` / `ws_session_not_found`) is forwarded into `code`
unchanged. A top-level transport `error` forwards its code the same way. Both are open
strings — log the ones you do not handle.

**Treat `code` as an open string** — the server relays provider codes verbatim and adds new ones without a version bump. Match the values you handle and fall through on the rest.

## LLMStreamingResponseError

An error that occurs during the streaming of an LLM response.

```typescript
class LLMStreamingResponseError extends Error {
  public description: string;
}
```

| Property | Description |
|----------|-------------|
| `description` | Detailed error description |

## STTError

An error that occurs during STT (Speech-To-Text) processing. This error wraps `ApiError` and is thrown by `stopProcessSTT()`. Streaming failures use the same type, so consumers do not have to branch on which transport produced the transcript.

```typescript
class STTError extends Error {
  public underlyingError: ApiError;
  readonly code: string;
}
```

| Property | Description |
|----------|-------------|
| `underlyingError` | The underlying `ApiError` containing status code and error details. For a streaming failure the status is `0`, since it carries no HTTP status |
| `code` | Error code from the API or the streaming protocol |

Match `code` against the exported `STT_ERROR_CODE` table:

| Member | Value | Raised by | Meaning |
|--------|-------|-----------|---------|
| `CANCELLED` | `cancelled` | server | The stream was cancelled server-side. A client-requested stop, **not a failure** |
| `CHUNK_TOO_LARGE` | `chunk_too_large` | SDK | A base64 payload exceeded the server cap. On a stream, one chunk did — the SDK's own chunk is ~1/120th of the cap, so this signals a capture configuration the stream was not opened for — and it is thrown from the `startRealtimeSTT()` loop. On a whole-utterance request the entire clip exceeded 5 MiB as base64 (about 3.75 MiB of raw audio), and it **rejects** `stopProcessSTT()` / `transcribeAudio*()` before anything is sent |
| `TERMINAL_TIMEOUT` | `terminal_timeout` | SDK | No result arrived within 30s of stopping the stream (stream) or of the request (whole utterance) |
| `START_TIMEOUT` | `start_timeout` | SDK | The server did not acknowledge the stream start within 15 s; the `startRealtimeSTT()` loop throws, the microphone is released, and a cancel is sent so a late acceptance cannot leave the stream running server-side |
| `MODE_UNSUPPORTED` | `mode_unsupported` | SDK / server | `startProcessSTT()` on a `STREAMING` session and `startRealtimeSTT()` on a `NON_STREAMING` session raise this before the mic opens; the server also sends it when the provider cannot stream |
| `STREAM_BUSY` | `stream_busy` | server | The connection already has an active stream |
| `STREAM_STATE` | `stream_state` | server / SDK | A frame for an unknown or already-finished stream |
| `STREAM_IDLE_TIMEOUT` | `stream_idle_timeout` | server | No chunk or stop for 30s |
| `STREAM_MAX_DURATION` | `stream_max_duration` | server | Past 600s, or 3600s with end-of-turn detection |
| `PROVIDER_CLOSED` | `provider_closed` | server | The recognition provider dropped the stream |
| `STT_BUSY` | `stt_busy` | server | A whole-utterance request found the per-connection in-flight STT cap (3) full |
| `REALTIME_STT_BUSY` | `realtime_stt_busy` | server | Starting a stream found that same shared STT cap full |
| `BAD_REQUEST` | `bad_request` | server | The request failed server-side validation; the message names the field |
| `API_ERROR` | `stt_api_error` | server | Any other server-side STT failure |
| `RATE_LIMITED` | `ws_rate_limited` | server | Too many frames on the connection |

A transport fault that aborts a stream forwards its reason into `code` unchanged.
A top-level transport `error` on a whole-utterance request forwards its code the
same way. Both are open strings — log the ones you do not handle.

**Treat `code` as an open string** — the server forwards the speech provider's
own codes verbatim, and new protocol codes are added without a version bump.
Match against the values you handle and fall through on the rest.

**Usage Example:**

```typescript
import { STTError, STT_ERROR_CODE } from 'perso-interactive-sdk-web/client';

// NON_STREAMING: catch around startProcessSTT/stopProcessSTT
try {
  await session.startProcessSTT({ language: 'ko' });
  const text = await session.stopProcessSTT();
  console.log('Transcript:', text);
} catch (error) {
  if (error instanceof STTError) {
    console.error('STT failed:', error.code, error.message);
  } else {
    // Microphone access denied (browser NotAllowedError) or other setup error
    console.error('Recording error:', error instanceof Error ? error.message : error);
  }
}

// STREAMING: catch around the for-await loop
const stt = session.startRealtimeSTT({ language: 'ko' });
try {
  for await (const event of stt) {
    if (event.type === 'utterance') console.log('Utterance:', event.text);
    if (event.type === 'finished') console.log('Done, utterances:', event.utteranceCount);
  }
} catch (error) {
  if (error instanceof STTError) {
    switch (error.code) {
      case STT_ERROR_CODE.REALTIME_STT_BUSY:
        // Another stream is already running; wait and retry.
        console.warn('STT busy; retry shortly.');
        break;
      case STT_ERROR_CODE.STREAM_MAX_DURATION:
        // Server ended the stream (600 s, or 3600 s with end-of-turn detection).
        // Start a new cycle if the user is still speaking.
        console.warn('Stream duration limit reached.');
        break;
      case STT_ERROR_CODE.MODE_UNSUPPORTED:
        // This session's STT type is not STREAMING.
        console.error('Use startProcessSTT() for this session.');
        break;
      default:
        console.error('STT error:', error.code, error.message);
    }
  } else {
    // Microphone access denied or other non-protocol error.
    console.error('Non-STT error:', error instanceof Error ? error.message : error);
  }
}
```

## TTSError

An error that occurs during the TTS (Text-to-Speech) process, which wraps `ApiError`. Passed to the error handler when `processTTS()` fails, and thrown from a `processStreamingTTS()` stream. A protocol failure's code is forwarded on `.code`.

```typescript
class TTSError extends Error {
  public underlyingError: ApiError | TTSDecodeError;
  get code(): string | undefined;
}
```

| Property | Description |
|----------|-------------|
| `underlyingError` | The underlying error. TTS calls wrap an `ApiError`; the type still names `TTSDecodeError` for compatibility. The wrapped `ApiError` status is always `0`, since it carries no HTTP status |
| `code` | The TTS protocol error code, or the connection reason (an open string) when the transport failed |

Match `code` against the exported `TTS_ERROR_CODE` table:

| Member | Value | Meaning |
|--------|-------|---------|
| `CANCELLED` | `cancelled` | The request was aborted by a cancel (barge-in). A client-requested stop, **not a failure** |
| `BUSY` | `tts_busy` | Past the per-connection in-flight TTS cap |
| `RATE_LIMITED` | `ws_rate_limited` | Too many requests on the connection |

When the streaming connection cannot be opened, or drops mid-request, its reason
(`ws_closed`, `ws_disposed`, or the server's pre-accept reason such as
`ws_session_not_ready` / `ws_session_not_found`) is forwarded into `code`
unchanged. A top-level transport `error` forwards its code the same way. Both are open
strings — log the ones you do not handle.

**Treat `code` as an open string** — new protocol codes are added without a version bump. Match the values you handle and fall through on the rest. `underlyingError.errorCode` (after narrowing to `ApiError`) is `0` for every `TTSError`; other failures, such as a resampling error, reach the error handler as a plain `Error`.

**Example error handling:**

```typescript
session.setErrorHandler((error) => {
  if (error instanceof TTSError) {
    if (error.underlyingError instanceof ApiError) {
      console.error(`TTS failed (code=${error.code}):`, error.underlyingError.detail);
    }
  }
});
```

## TTSDecodeError

An error that occurs when decoding Base64 audio data fails. `processTTS()` and `processStreamingTTS()` no longer produce it; the class is kept for compatibility.

```typescript
class TTSDecodeError extends Error {
  public description: string;
}
```

| Property | Description |
|----------|-------------|
| `description` | Detailed error description |

## TTSNotStreamableError

`processStreamingTTS()` was called on a session whose `tts_type.streamable` is not `true`. Unlike `TTSError`, this **rejects the call** instead of going to the error handler, and it is raised before the request goes out.

```typescript
class TTSNotStreamableError extends Error {
  public ttsType?: string;
}
```

| Property | Description |
|----------|-------------|
| `ttsType` | Name of the TTS type that rejected the request, when the session row carried one. Absent when the row has no TTS type or could not be read |

Every unconfirmed state raises it: `false`, `null`, an absent field, a session created without TTS, and a row the SDK could not read. It is usually a setup error: create the session with a `tts_type` whose `streamable` is `true` (see [Get TTS list](#get-tts-list)) or from a session template whose `tts_type.streamable` is `true`. If the session could not be read, a later call may succeed. See [Only a streamable voice may stream](#only-a-streamable-voice-may-stream).

## STFError

Failure of an STF (Speech-To-Face) turn — the avatar audio behind `processSTF()` and `processTTSTF()`. Thrown from `processSTF()` when the failure is known at the call, and passed to `setErrorHandler()` when it arrives after the call has returned.

```typescript
class STFError extends Error {
  public reason: string;
  public code?: string;
}
```

| Property | Description |
|----------|-------------|
| `reason` | Human-readable description. `message` is `STF Error: <reason>`; `name` is `"STFError"` |
| `code` | Failure code, an **open string**. Optional in the type; every code the SDK raises sets it |

| `code` | Surfaces as | Meaning |
|--------|-------------|---------|
| `decode` | Thrown from `processSTF()` | The `Blob` could not be decoded |
| `channel_closed` | Thrown from `processSTF()`; reported to `setErrorHandler()` for `processTTSTF()` | The WebRTC control channel is not open, so the frame was dropped. The channel can be gone while the PeerConnection stays up |
| `server_rejected` | `setErrorHandler()` only — `processSTF()` still resolves | The server refused the frame that opens a turn (`stf-streaming-start` or `ttstf`). `reason` names the command and the server's code, e.g. `server rejected "stf-streaming-start": unknown_command` |
| `config`, `chunk_too_large`, `stream_state`, `stream_busy`, `flush_timeout` | Thrown from `processSTF()` | Local streaming-turn failures — see [Send audio to STF pipeline](#send-audio-to-stf-pipeline) |

`cancelled` is raised internally when `clearBuffer()` interrupts a turn, but `processSTF()` swallows it and resolves: an interruption that was asked for is not a failure, so application code never observes that code.

**Treat `code` as an open string.** The streaming STF frames carry no server-side error channel today, so every code above is raised locally; a future server error frame will forward its own code verbatim. Match the values you handle and fall through on the rest.

## ProcessLLMOptions

Options for the `processLLM()` method.

```typescript
interface ProcessLLMOptions {
  message: string;
  tools?: Array<ChatTool>;
  signal?: AbortSignal;
}
```

| Property | Required | Description |
|----------|----------|-------------|
| `message` | Yes | The user message to send to the LLM |
| `tools` | No | Optional array of tools to override the session's default client tools |
| `signal` | No | AbortSignal for cancellation support |

## LLMStreamChunk

Discriminated union type yielded by the `processLLM()` async generator.

```typescript
type LLMStreamChunk =
  | {
      type: 'message';
      chunks: string[];
      message: string;
      finish: boolean;
    }
  | ({
      type: 'tool_call';
      tool_calls: Array<object>;
    } & Record<string, unknown>)
  | ({
      type: 'tool_result';
      tool_call_id: string;
      result: object;
    } & Record<string, unknown>)
  | {
      type: 'error';
      error: Error;
    };
```

| Type | Description |
|------|-------------|
| `message` | Streaming text content. `chunks` contains all accumulated text pieces, `message` is the full concatenated text, `finish` indicates if this is the final chunk |
| `tool_call` | LLM requested tool execution. `tool_calls` contains the tool invocations — OpenAI-style `{ id, type, function: { name, arguments } }` objects on the wire, but typed `object`, so narrow before reading them. The `Record<string, unknown>` intersection lets extra server fields ride along |
| `tool_result` | Result of a tool execution. `tool_call_id` identifies which tool call this result belongs to, `result` contains the tool's return value |
| `error` | An error occurred during streaming. `error` contains the `LLMError` instance |

**Example handling all chunk types:**

```typescript
for await (const chunk of session.processLLM({ message: "What's the weather?" })) {
  switch (chunk.type) {
    case 'message':
      // Update UI with streaming text
      updateStreamingText(chunk.message);
      if (chunk.finish) {
        // Final response received
        finalizeResponse(chunk.message);
      }
      break;
    case 'tool_call':
      // Tool is being executed (handled internally). Entries are typed `object`;
      // narrow to the OpenAI-style shape before reading `function.name`.
      for (const call of chunk.tool_calls as Array<{ function: { name: string } }>) {
        console.log('Executing tool:', call.function.name);
      }
      break;
    case 'tool_result':
      // Tool execution completed
      console.log('Tool result:', chunk.tool_call_id, chunk.result);
      break;
    case 'error':
      // Handle error
      handleError(chunk.error);
      break;
  }
}
```

## LlmProcessor

A standalone module for LLM streaming, tool execution, and message history management. Use this when you need full control over the LLM interaction outside of a `Session`.

### Constructor

```typescript
class LlmProcessor {
  constructor(config: LlmProcessorConfig);
  dispose(): void;
}
```

A standalone `LlmProcessor` opens its own streaming connection on the
first turn. Call `dispose()` when you are done so that connection is released.
(`Session`-owned processors are cleaned up by `session.stopSession()`.)

### LlmProcessorConfig

```typescript
interface LlmProcessorConfig {
  sessionId: string;
  clientTools: Array<ChatTool>;
  callbacks: LlmProcessorCallbacks;
  // Internal: Session supplies its own socket here to reuse the connection.
  getSocket?: () => SessionSocket;
}
```

| Property | Description |
|----------|-------------|
| `sessionId` | Session ID for the LLM conversation |
| `clientTools` | Default client tools available for LLM tool calling |
| `callbacks` | Callback functions for side effects |
| `getSocket` | **Internal.** `Session` passes its own WebSocket so the connection is reused; omit it in standalone use — the processor then opens (and `dispose()` closes) its own. Not intended for application code, which is why `SessionSocket` is not part of the public client exports |

### LlmProcessorCallbacks

```typescript
interface LlmProcessorCallbacks {
  onChatStateChange: (add: ChatState | null, remove: ChatState | null) => void;
}
```

| Callback | Description |
|----------|-------------|
| `onChatStateChange` | Called when chat state should be added or removed |

### Stream LLM responses

```typescript
function processLLM(options: ProcessLLMOptions): AsyncGenerator<LLMStreamChunk>;
```

| Parameter | Description |
|-----------|-------------|
| `options` | Configuration object containing message, optional tools, and abort signal |

**Returns:** `AsyncGenerator<LLMStreamChunk>` - An async generator that yields streaming chunks

Streams LLM responses with full tool execution support. Tool calls are executed internally, with `tool_call` and `tool_result` chunks yielded for observability. If tools require a follow-up LLM call, the generator loops transparently (up to 10 rounds maximum).

**Example usage:**

```typescript
import { LlmProcessor, ChatTool, ChatState } from 'perso-interactive-sdk-web/client';

const processor = new LlmProcessor({
  sessionId: "your-session-id",
  clientTools: [weatherTool],
  callbacks: {
    onChatStateChange: (add, remove) => { /* update UI state */ },
  }
});

for await (const chunk of processor.processLLM({ message: "Hello!" })) {
  if (chunk.type === 'message' && chunk.finish) {
    console.log('Complete:', chunk.message);
  }
}
```

### Get message history

```typescript
function getHistory(): ReadonlyArray<object>;
```

**Returns:** Read-only array of the conversation history managed by this processor.

### Add to message history

```typescript
function addToHistory(entry: object): void;
```

| Parameter | Description |
|-----------|-------------|
| `entry` | A message history entry to append (e.g., `{ role: 'assistant', content: '...' }`) |

## WavRecorder

Records audio from the microphone and produces WAV files using Web Audio API with AudioWorklet. This is a standalone utility for capturing audio independently of the `Session` STT flow.

**Browser Support:**
- Chrome 66+
- Firefox 76+
- Safari 14.1+
- iOS Safari 14.5+
- Edge 79+

### Constructor

```typescript
class WavRecorder {
  constructor(options?: WavRecorderOptions);
}
```

### WavRecorderOptions

```typescript
interface WavRecorderOptions {
  channels?: number;
  targetSampleRate?: number;
}
```

| Property | Required | Description |
|----------|----------|-------------|
| `channels` | No | Number of audio channels (default: 1) |
| `targetSampleRate` | No | Target sample rate for the output WAV. If different from the device's native rate, audio will be resampled. |

### Start recording

```typescript
function start(): Promise<void>;
```

Starts recording audio from the microphone. Requests microphone permission via `getUserMedia`.

**Throws:**
- `Error` if already recording
- `Error` if microphone access is denied

### Stop recording

```typescript
function stop(): Promise<File>;
```

Stops recording and returns the recorded audio as a WAV `File`.

**Returns:** `Promise<File>` - A File containing the recorded WAV audio (`audio/wav`)

**Throws:** `Error` if not currently recording

### Check recording status

```typescript
function isRecording(): boolean;
```

**Returns:** `true` if recording is currently in progress, `false` otherwise

### Factory function

```typescript
function createWavRecorder(options?: WavRecorderOptions): WavRecorder;
```

Convenience factory function to create a `WavRecorder` instance.

**Example usage:**

```typescript
import { WavRecorder, createWavRecorder } from 'perso-interactive-sdk-web/client';

// Using factory function
const recorder = createWavRecorder({ targetSampleRate: 16000 });

// Or using constructor directly
const recorder = new WavRecorder({ channels: 1, targetSampleRate: 16000 });

// Start recording
await recorder.start();

// ... user speaks ...

// Stop recording and get WAV file
const audioFile = await recorder.stop();

// Use the file (e.g., send to server, play back, or pass to session.transcribeAudio)
const text = await session.transcribeAudio(audioFile, 'en');
```

## PcmStreamDecoder

Converts the raw PCM chunks a [`StreamingTTSStream`](#streaming-tts-pcm) yields into normalized float samples. Exported from `perso-interactive-sdk-web/client`.

```typescript
class PcmStreamDecoder {
  decode(chunk: Uint8Array): Float32Array;
}
```

| Method | Description |
|--------|-------------|
| `decode(chunk)` | Decodes one chunk of headerless little-endian 16-bit PCM into samples in `[-1, 1]`. Returns an empty array when the chunk only completed part of a split sample |

Chunk boundaries do not respect sample boundaries — 1-byte chunks occur — so the decoder holds a trailing odd byte and prepends it to the next call. **One instance per stream:** do not share a decoder across streams or reuse one after its stream ends, or the held byte leaks into the next stream and shifts every sample after it.

```typescript
import { PcmStreamDecoder } from "perso-interactive-sdk-web/client";

const stream = await session.processStreamingTTS("Hello, world!");
if (stream) {
  const decoder = new PcmStreamDecoder(); // one per stream
  for await (const chunk of stream) {
    const samples = decoder.decode(chunk); // Float32Array at stream.sampleRate
  }
}
```

## Audio Utilities

### Get WAV sample rate

```typescript
function getWavSampleRate(wavData: ArrayBuffer): number;
```

| Parameter | Description |
|-----------|-------------|
| `wavData` | Raw WAV file data as ArrayBuffer |

**Returns:** The sample rate of the WAV file (e.g., 16000, 44100, 48000)

Extracts the sample rate from WAV file header data. Useful for inspecting audio files before processing.

### TTS Target Sample Rate

```typescript
const TTS_TARGET_SAMPLE_RATE: number; // 16000
```

The target sample rate (16000 Hz) used by the TTS system. Use this constant when resampling audio for TTS compatibility.

## Migration guides

The upgrades below require code changes. Upgrades not listed need none.

### Migrating from 1.8.x

2.0.0 removes every interface deprecated in 1.x, including legacy voice chat mode (microphone audio sent to the server over WebRTC), and several that were unused or ignored. Two changes are most likely to hit existing code: `processChat()` is gone, and the replacement path behaves differently in the ways listed under the table; and `processSTF()`'s `format` argument is removed. The table also covers smaller changes to `SessionInfo` types and TTS.

TypeScript reports every removed member at compile time. Plain JavaScript does not: a removed method fails only when it is called, with `TypeError: session.processChat is not a function`. If you load the SDK from a CDN, pin the major version (`perso-interactive-sdk-web@1`) until you have migrated, because `@latest` moves to 2.0.0 on release.

| What you used | What to do |
|---------------|------------|
| `session.processChat(message)` | Removed. Run `processLLM()` and speak the reply one sentence at a time while it streams, with `processTTS()` → `processSTF()` or `processTTSTF()`. The behaviour differences are listed below the table |
| `session.processCustomChat(message)` | Removed. Use `processTTSTF(message)`. Unlike `processCustomChat()`, it also adds the message to the chat log as an assistant entry; if your UI already shows that line, drop your own copy. Neither call adds the text to the LLM history |
| `session.processTTSTF(message)` | Still available, but it no longer adds the text to the LLM history: later `processLLM()` turns and `getMessageHistory()` do not see it. In 1.8 it was part of the history `processChat()` sent. Put fixed lines such as a greeting in the prompt instead |
| `createSession()` with the `enableVoiceChat` flag (legacy voice chat mode) | Removed; the old call now rejects with a `TypeError`. Use the object form `createSession({ sessionId, width, height, clientTools })` and capture speech with `startProcessSTT()` / `stopProcessSTT()` or `startRealtimeSTT()` (see [STT interaction modes](#stt-interaction-modes)). In 1.8 the SDK answered each utterance recorded between `startVoiceChat()` and `stopVoiceChat()` by running `processChat()` itself; 2.0.0 never answers for you. The closest substitute is press-to-talk with `startProcessSTT()` / `stopProcessSTT()`, answering the transcript with your own turn (Recipe 5 in the Pipelines guide on the documentation site). For hands-free conversation, use `startRealtimeSTT()` on a `STREAMING` STT type with end-of-turn detection (Recipe 6). `clientTools` is optional; a value that is not an array rejects with a `TypeError` |
| `session.startVoiceChat()` / `session.stopVoiceChat()` | Removed. Use `startProcessSTT()` / `stopProcessSTT()` on a `NON_STREAMING` session or `startRealtimeSTT()` on a `STREAMING` session, and pass the transcript to your own turn (Recipe 5 in the Pipelines guide on the documentation site). `stopVoiceChat()` ran `processChat()` for you; that turn is now yours, with the differences listed under the table. `stopVoiceChat()` also turned on `ANALYZING` while the transcript was pending; `stopProcessSTT()` does not |
| `session.getLocalStream()` | Removed with legacy voice chat mode, with no replacement. The SDK opens and closes the microphone itself while an STT call records; for a level meter or your own recording, call `getUserMedia()` yourself |
| `session.setSttResultCallback()` | Removed. Take the transcript from `stopProcessSTT()`'s return value, or iterate `startRealtimeSTT()` |
| `makeTTS()` / `MakeTTSOptions` | Removed. In the browser, use [`session.processTTS()`](#generate-tts-audio-from-text). It resolves a `Blob` (or `undefined`) instead of `{ audio: base64, locale, normalized_text }`, and a failure resolves `undefined` with a `TTSError` sent to `setErrorHandler()` instead of rejecting. Arguments map as `makeTTS({ text, locale, output_format })` → `session.processTTS(text, { locale, output_format })`. On a streamable voice only `pcm` / `pcm_24000` (or no `output_format`) is accepted and the result is WAV (see the `output_format` row below). The resolved `locale` and `normalized_text` are not available; for base64, read the `Blob` with `FileReader.readAsDataURL()`. There is no server-side replacement |
| `session.processSTF(audio, format, message)` | The ignored `format` argument is removed, and `message` is deprecated because it has no effect: call `processSTF(audio)`. A three-argument call, `undefined` format included, now rejects with a `TypeError`. A two-argument `processSTF(audio, format)` call keeps working, but the argument is read as the deprecated `message`; drop it |
| `AIHumanModelFile` | Removed. Use `ModelFile`; the shape is identical |
| `session.sessionId` / `session.perso` and the other constructor properties | Private in TypeScript (still reachable from JavaScript, but unsupported). Use `getSessionId()` and the `Session` methods instead of the WebRTC controller |
| `session.clientTools` | No longer stored on the session. Pass tools to `createSession()`, or per turn in `processLLM({ tools })` |
| `PersoUtilServer.makeTTS()` / `makeSTT()` / `makeLLM()` | Removed, with no server-side replacement: the SDK no longer calls these REST endpoints. In the browser, use the `Session` methods (`processTTS()`, `transcribeAudio()`, `processLLM()`) |
| `TTSResponse` | Removed with `makeTTS()`; no SDK call returns it |
| `LlmProcessorCallbacks.onChatLog` / `onTTSTF` / `onError` | Removed; `LlmProcessor` never invoked them (errors arrive as `error` chunks from `processLLM()`). Drop them from the `callbacks` object |
| `SessionInfo.prompt` / `SessionInfo.llm_type` | Typed `Prompt \| null` / `LLMType \| null`. They are `null` on a session driven by `interactive_agent_config`; add a null check where strict mode now asks for one |
| `SessionInfo.tts_type` | Typed `TTSType \| null`. It is `null` on a session created without TTS; add a null check where strict mode now asks for one |
| `onClose()` callbacks that clean up only when `manualClosed` is `true`, or code that waits for `onClose(true)` after `stopSession()` | `onClose` now runs once per session, with the reason the session first closed. If the server, the network or a connection timeout closed the session (`false`), a later `stopSession()` no longer calls it again with `true`, and `stopSession()` is no longer followed by an extra `false` call. Clean up on every call, and run what follows `stopSession()` right after calling it rather than in the callback. A guard that ignored a `false` arriving right after `stopSession()` can go (see [Callback for when the session is closed](#callback-for-when-the-session-is-closed)) |
| `processTTS()` with `output_format` `'mp3*'`, `'wav*'` or `'pcm_44100'` on a streamable voice | Now fails with `TTSError` `code: 'bad_request'`. For WAV, omit `output_format` (24 kHz mono WAV). For MP3, create the session with a `tts_type` whose `streamable` is `false` (see [Get TTS list](#get-tts-list)) |
| `processTTS()` with text over 4,000 characters | Now fails with `TTSError` `code: 'bad_request'` on every voice. Split the text into several calls |
| `processStreamingTTS()` with text over 4,000 characters | The stream now fails with `code: 'bad_request'` from the server instead of a local `tts_stream_error`. Split the text into several calls |
| `processTTS()` with no `output_format` on a streamable voice whose `tts_type.streamable` is not confirmed `true` (`null`, absent, or the session row could not be read) | Now fails with a `TTSError`: the SDK cannot tell that the voice streams and asks for MP3. Pick a `tts_type` whose `streamable` is `true`; if the row could not be read, the next call reads it again |
| Many `processTTS()` calls at once on a voice that is not streamable | They now share the session's limit on concurrent TTS requests with `processStreamingTTS()`; calls over it fail with `code: 'tts_busy'`. Await one call before the next. `clearBuffer()` releases requests that never finish, but it is a barge-in: it also stops the avatar's speech and every other TTS request in flight (see [Stop AI avatar speaking](#stop-ai-avatar-speaking)) |
| `TTSError.underlyingError.errorCode` from `processTTS()` | Now `0` for every failure (it could be an HTTP status before). Branch on `error.code` |
| `TTS_ERROR_CODE.IDLE_TIMEOUT` (`tts_idle_timeout`) | No longer raised by `processTTS()` or `processStreamingTTS()` (the member is removed in 2.0.0): a long synthesis is not cut off after 30 s. Drop the branch. For an app-level limit on a stream, call `stream.cancel()` when your own timer fires; the stream ends quietly. For `processTTS()` the only lever is `clearBuffer()`, which resolves the pending call `undefined` but also stops the avatar's speech and every other TTS request in flight (see [Stop AI avatar speaking](#stop-ai-avatar-speaking)) |

What changes for `processChat()` callers:

- **Chat log**: only `processTTSTF()` writes to it, and only the reply. Keep the user's message (and, on the `processTTS()` path, the reply) in your own UI state.
- **LLM history**: `processLLM()` remembers only its own turns. Text spoken with `processTTSTF()`, such as a greeting, is no longer part of what the LLM sees. Put fixed lines in the prompt instead. In 1.8 `processChat()` kept a separate history that `getMessageHistory()` did not return and `processLLM()` did not see; now your `processLLM()` turns are that history, so `getMessageHistory()` lists them and every `processLLM()` call shares the same context.
- **Errors**: LLM failures arrive as `error` chunks from `processLLM()`, not through `setErrorHandler()`. `processChat()` never rejected; `processSTF()` does (`STFError`, and an `Error` on a session created without WebRTC), so wrap the turn in `try/catch`.
- **Empty input**: `processChat('')` did nothing. `processLLM({ message: '' })` throws, and whitespace is sent as is, so trim and check the input first.
- **Chat states**: `processChat()` kept `LLM` and then `ANALYZING` on for the whole turn. The new path adds a `TTS` state, and when each sentence is spoken as it arrives the states overlap: `LLM` stays on until the reply ends while `TTS`, `ANALYZING` and `SPEAKING` come and go for each sentence. The set can also be empty for a moment between steps, and `stopProcessSTT()`, unlike `stopVoiceChat()`, does not turn on `ANALYZING` while the transcript is pending. A UI that re-enables input when the set is empty should track its own "turn in progress" flag instead.
- **Cancel**: `clearBuffer()` does not stop `processLLM()`, which keeps generating and still adds the unheard reply to the LLM history. Pass a `signal` and abort it as well. Create a new `AbortController` for every turn: an already-aborted signal makes every later `processLLM()` call end at once with no chunks.
- **Early speech**: `processChat()` started speaking while the reply was still streaming. For the same early start, collect the growing `message` and speak each finished sentence with `processTTS()` → `processSTF()` (Recipe 1 in the Pipelines guide on the documentation site) or `processTTSTF()` (see [AI avatar speaks the 'message'](#ai-avatar-speaks-the-message)), and pass the same `signal`. Do not speak each `chunks` entry: they are raw stream fragments, and `processTTS()` adds a period to text that does not end with `.`, `?` or `!`, so the avatar would pause after every fragment. Each `processTTSTF()` call adds its own chat-log entry, so the reply shows there as one entry per sentence.
- **Echo**: dropping utterances that echo the avatar covers only speech sent with `processTTSTF()`, and only under end-of-turn detection (see [Realtime STT event stream](#realtime-stt-event-stream)). On the `processTTS()` → `processSTF()` path, rely on the browser's echo cancellation or headphones.
- **Client tools**: a tool that throws now sends `{ error: <message> }` to the LLM instead of `{ result: 'error!' }`, and a turn whose 10th tool round still needs a follow-up LLM call ends with an `LLMError` `error` chunk instead of a reply.

**Before / after — `processChat()`:**

```typescript
// 1.8.x
session.processChat('Hello!');

// 2.0.0 — one AbortController per turn; the stop button aborts the current one
// together with clearBuffer()
let turn: AbortController | null = null;

async function chat(text: string) {
  const message = text.trim();
  if (message.length === 0) return; // processLLM() throws on ''
  turn?.abort(); // stops the previous reply; sentences already sent still play
  const current = new AbortController();
  turn = current;
  try {
    let queued = 0; // speak one sentence at a time (takeSentences(): see processTTSTF())
    for await (const chunk of session.processLLM({ message, signal: current.signal })) {
      if (chunk.type === 'error') throw chunk.error; // no longer reported to setErrorHandler()
      if (chunk.type !== 'message' || current.signal.aborted) continue;
      const pending = chunk.message.slice(queued);
      const { sentences, rest } = chunk.finish
        ? { sentences: [pending], rest: '' }
        : takeSentences(pending);
      queued = chunk.message.length - rest.length;
      for (const sentence of sentences) {
        if (sentence.trim().length === 0 || current.signal.aborted) continue;
        const audio = await session.processTTS(sentence); // TTS failures go to setErrorHandler()
        if (audio && !current.signal.aborted) await session.processSTF(audio); // rejects on STF failure
      }
    }
  } catch (error) {
    console.error('Chat turn failed:', error);
  }
}

stopButton.onclick = () => {
  turn?.abort();
  void session.clearBuffer();
};
```

**Before / after — MP3 or WAV on a streamable voice:**

```typescript
// 1.8.x
const mp3 = await session.processTTS(text, { output_format: 'mp3' });
const wav = await session.processTTS(text, { output_format: 'wav_24000' });

// 2.0.0
const wav = await session.processTTS(text); // 24 kHz mono WAV on a streamable voice
// MP3: create the session with a non-streamable tts_type, then
const mp3 = await session.processTTS(text); // MP3 is the default there
```

**Before / after — `onClose`:**

```typescript
// 1.8.x
session.onClose((manualClosed) => {
  if (manualClosed) resetUi(); // a stopSession() after a server-side close still got here
  else showDisconnected();
});
await new Promise<void>((resolve) => {
  session.onClose((manualClosed) => manualClosed && resolve());
  session.stopSession();
});

// 2.0.0 — one call per session
session.onClose((manualClosed) => {
  if (!manualClosed) showDisconnected(); // server, network or connection timeout
  resetUi(); // on every call
});
session.stopSession(); // continue here: waiting for onClose(true) hangs if the session already closed
```

### Migrating from 1.7.x

Streaming STT moved to a dedicated `startRealtimeSTT()` API and the `realtime_stt.*`
server namespace (server 2026.09.06+). The subscribe API is gone.

| What you used | What to do |
|---------------|------------|
| `startProcessSTT()` / `stopProcessSTT()` on a `STREAMING` session | Use `startRealtimeSTT()`; `startProcessSTT()` now rejects a `STREAMING` session with `STTError` `code: 'mode_unsupported'` before the mic opens |
| `subscribeSttPartials(cb)` / `subscribeSttUtterances(cb)` | Removed. Read `partial` / `utterance` events from the `startRealtimeSTT()` loop — no pre-registration needed |
| `setSttResultCallback((text, meta) => ...)` | `meta` (`SttResultMeta`) removed. The callback is now `(text: string) => void` and serves only the legacy `startVoiceChat()` DataChannel path — transcripts come from `stopProcessSTT()` or the `startRealtimeSTT()` loop. `setSttResultCallback()` and `startVoiceChat()` were both removed in 2.0.0 |
| `SttUtterance.locale` | Renamed to `SttUtterance.language` (e.g. `'ko'`; `''` when unknown). TTS `locale` (e.g. `'ko-KR'`) is unchanged |
| `stopProcessSTT(language)` on a `STREAMING` session | No streaming path any more. `startProcessSTT({ language })` is now the `language` default for `stopProcessSTT()` |
| `startProcessSTT({ timeout })` on a `STREAMING` session | Streaming sessions have no timeout option. Call `stt.stop()` for an app-level limit (e.g. `AbortSignal.timeout`); the server enforces `stream_max_duration` (600 s / 3600 s with EOT) and `stream_idle_timeout` (30 s) |
| `clearBuffer()` to cancel an in-flight streaming STT stream | `clearBuffer()` no longer cancels a `startRealtimeSTT()` cycle — the cycle keeps recording. End it with `stt.stop()` |
| Streaming STT failures reaching `setErrorHandler` | Failures throw from the `startRealtimeSTT()` loop; `setErrorHandler` does not see them |
| `STTError.code === 'realtime_stt_busy'` / `'bad_request'` / `'stt_api_error'` | New codes in 1.8.0 — add handling or fall through to your default `error.code` branch |

**Server requirement:** streaming STT in 1.8.0 requires server 2026.09.06 or later
(the `realtime_stt.*` frame namespace).

**Before / after — streaming STT:**

```typescript
// 1.7.x
session.subscribeSttPartials((p) => showInterim(p.text));
session.subscribeSttUtterances((u) => reply(u.text)); // u.locale was the language
await session.startProcessSTT({ language: 'ko' });
// (when done)
await session.stopProcessSTT();

// 1.8.0
const stt = session.startRealtimeSTT({ language: 'ko' });
stopButton.onclick = () => stt.stop(); // only stop() (or break) ends the cycle
try {
  for await (const event of stt) {
    if (event.type === 'partial') showInterim(event.text);
    if (event.type === 'utterance') reply(event.text); // event.language, not .locale
  }
} catch (error) {
  if (error instanceof STTError) console.error('STT failed:', error.code);
  else console.error('Mic error:', error);
}
```

### Migrating from 1.6.x

Client-side audio now reaches the avatar one way — streamed.

| What you used | What to do |
|---------------|------------|
| `processChat` / `processTTSTF` / `processCustomChat` | Behavior unchanged through 1.8.x. `processChat` and `processCustomChat` are deprecated as of 1.7.0 and removed in 2.0.0 — prefer `processLLM()` → `processTTS()` → `processSTF()`, or `processTTSTF()`. |
| `processSTF` return value (`file_ref`) | Now returns `Promise<void>`. Drop any use of the return value. |
| `processSTF` `format` argument | Still accepted but ignored — the container is detected from the audio bytes. Removed in 2.0.0. |
| `session.perso.stf()` / `.sendFile()` | Removed. Use `processSTF`. |
| `processTTS()` `output_format` option type | Narrowed from `string` to the `TTSOutputFormat` union. Runtime behavior is unchanged, but a `string`-typed variable now needs narrowing (e.g. `as TTSOutputFormat`). |
| `processTTS()` on a streamable voice | Now returns a 24 kHz mono `audio/wav` Blob for `pcm`/`pcm_24000` (or no `output_format`). `resample: true`, mp3/wav, and non-streamable voices are unchanged. |
| Input size limits | STT audio > 5 MiB, TTS text > 4,000 characters (from 2.0.0 the server rejects it instead; see Migrating from 1.8.x), or LLM `messages`/`tools` > 512 / 64 KiB now fail locally as the matching error. |

```typescript
// 1.6.x
const fileRef = await session.processSTF(blob, 'wav', text);

// 1.7.x – 1.8.x: drop the return value
await session.processSTF(blob, undefined, text);

// 2.0.0: pass only the audio (the three-argument call above now throws)
await session.processSTF(blob);
```
