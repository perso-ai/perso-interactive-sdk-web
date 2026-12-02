<p align="center">
  <img src="./apps/docs/public/readme-banner.svg" alt="Perso Interactive SDK" width="520" />
</p>

<div align="center">
  <p>Prototype and compare Perso Interactive integrations across the Next.js and TypeScript demos.</p>
</div>

<p align="center">
  <img alt="Node 20+" src="https://img.shields.io/badge/Node-20%2B-3cba92?style=for-the-badge&labelColor=151515" />
  <img alt="pnpm workspace" src="https://img.shields.io/badge/pnpm-workspace-f6921e?style=for-the-badge&labelColor=151515" />
  <img alt="Platforms" src="https://img.shields.io/badge/Platforms-Web%20%7C%20WebRTC-00b4d8?style=for-the-badge&labelColor=151515" />
</p>

<p align="center">
  <a href="#installation">Installation</a>
  &nbsp;•&nbsp;
  <a href="#how-to-run">Get Started</a>
  &nbsp;•&nbsp;
  <a href="#sample-app-guide">Sample Apps</a>
  &nbsp;•&nbsp;
  <a href="#quick-look">Quick Look</a>
  &nbsp;•&nbsp;
  <a href="./packages/perso-interactive-sdk/example-guide/en/README.md">Example Guide</a>
  &nbsp;•&nbsp;
  <a href="https://perso-ai.github.io/perso-interactive-sdk-web/docs/api/">API Reference</a>
</p>

---

# Perso Interactive SDK

Provides Perso Interactive Web SDK and demo apps.

### **Demo App Spec**

- Next.js (React)
- Typescript

## Installation

Install the SDK using your preferred package manager:

```bash
# npm
npm install perso-interactive-sdk-web

# yarn
yarn add perso-interactive-sdk-web

# pnpm
pnpm add perso-interactive-sdk-web
```

### Usage

**Client-side (browser):**

```ts
import { createSession, ChatTool, ChatState } from 'perso-interactive-sdk-web/client';
```

**Server-side (Node.js/SvelteKit/Next.js):**

```ts
import { createSessionId, getIntroMessage } from 'perso-interactive-sdk-web/server';
```

## How to run

1.  [Install `nodejs`(+v20)](https://nodejs.org/ko/download) and [Install `pnpm`](https://pnpm.io/ko/installation):

    ```bash
      nvm install 20
    ```

    ```bash
      npm install -g pnpm
    ```

2.  Install dependencies once at the repo root:

    ```bash
      pnpm install
    ```

3.  Build the SDK:

    ```bash
      pnpm build:sdk
    ```

4.  Start any demo with the dedicated script (each command runs from the repo root):
    - Next.js app:
      ```bash
        pnpm nextjs
      ```
    - TypeScript app:
      ```bash
        pnpm typescript
      ```

## Sample app guide

- **apps/nextjs (`@perso-interactive-sdk-web/app-nextjs`)**
  Next.js (React) demo with server-side session creation via App Router API route. Run `pnpm nextjs` to start on port 5174.

  ```ts
  // .env.local
  PERSO_INTERACTIVE_API_KEY = 'YOUR API KEY'
  ```

- **apps/typescript (`@perso-interactive-sdk-web/app-typescript`)**
  An HTML/TypeScript demo powered by Vite. It creates the session in the browser, which exposes the API key, so use it for local testing only. Run `pnpm typescript` to start it.

## Session flow overview

<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="./apps/docs/public/pipelines/recipe-5-still.svg">
    <img src="./apps/docs/public/pipelines/recipe-5.svg" width="640" alt="Voice flows through STT, LLM, TTS and STF to the avatar">
  </picture>
</p>

1. Collect the Perso Interactive API key from the operator.
2. Fetch configuration options using `getLLMs()`, `getTTSs()`, `getSTTs()`, `getModelStyles()`, `getPrompts()`, `getDocuments()`, `getBackgroundImages()`, `getMcpServers()`, and `getInteractiveAgentConfigs()` for the UI — or call `getAllSettings()` for all of them except the interactive agents in one round-trip. These getters are exported from both the `/client` and `/server` entry points; prefer the `/server` entry to keep the API key off the browser.
3. When the user clicks **START**, invoke `createSessionId` with the selected options (plus optional padding), then `createSession` with the returned `sessionId` and your client tools (`ChatTool[]`) to bind the media stream to a `<video>` element.
4. Subscribe to chat logs and chat states to render transcripts, voice/speech controls, and availability indicators. Use client tools for app-specific actions and handle SDK errors via the provided callbacks.

## Quick Look

### Server Side

#### 1. Create Session ID

```ts
// Import from server subpath
import { createSessionId, getIntroMessage } from 'perso-interactive-sdk-web/server';

// 1. Initialize SDK
const apiKey = 'YOUR API KEY';

// 2. Create session id with configuration
const sessionId = await createSessionId({
	apiKey,
	params: {
		using_stf_webrtc: true,
		model_style, // Selected model style
		prompt, // Selected prompt
		llm_type, // Selected LLM
		tts_type, // Selected TTS
		stt_type, // Selected STT
		document, // Selected document
		background_image, // Selected background
		mcp_servers, // Selected MCP servers
		padding_left,
		padding_top,
		padding_height
	}
});

// 3. Get intro message (optional)
const introMessage = await getIntroMessage({ apiKey, promptId: prompt });

return { sessionId, introMessage };
```

#### 2. Create Session WebRTC (Browser)

```ts
// Import from client subpath
import { createSession } from 'perso-interactive-sdk-web/client';

// Create WebRTC session
const session = await createSession({
	sessionId,
	width: chatbotWidth,
	height: chatbotHeight,
	clientTools: clientTools ?? [] // Refer to the following reference
});
```

To run the conversation on an interactive agent from the Perso AI backoffice, pass `interactive_agent_config` (from `getInteractiveAgentConfigs()`) in step 1 instead of `llm_type` and `prompt`. `document` and `mcp_servers` cannot be combined with it either, and the intro message comes from the agent entry's `intro_message` instead of `getIntroMessage()`. See [Interactive agent](core/api-docs.md#interactive-agent).

### Client Side

> ⚠️ **Warning**: Using `createSessionId` on the client side is **not recommended**. This exposes your API KEY in the browser, making it vulnerable to theft. If your API KEY is compromised due to client-side implementation, the SDK provider assumes no responsibility. For security, please use server-side session creation instead.

#### 1. Create Session ID + Create Session WebRTC

```ts
// Import from client subpath
import {
	createSessionId,
	createSession,
	ChatTool,
	ChatState
} from 'perso-interactive-sdk-web/client';

// 1. Initialize SDK
const apiKey = 'YOUR API KEY';

// 2. Fetch features and get session id
const sessionId = await createSessionId({
	apiKey,
	params: {
		using_stf_webrtc: true,
		model_style, // Selected model style
		prompt, // Selected prompt
		llm_type, // Selected LLM
		tts_type, // Selected TTS
		stt_type, // Selected STT
		document, // Selected document
		background_image, // Selected background
		mcp_servers, // Selected MCP servers
		padding_left,
		padding_top,
		padding_height
	}
});

// 3. Create WebRTC Session
const session = await createSession({
	sessionId,
	width: chatbotWidth,
	height: chatbotHeight,
	clientTools: clientTools ?? [] // Refer to the following reference
});
```

> reference) Tool calling example: [English](./packages/perso-interactive-sdk/example-guide/en/05-pipeline.ts#L180)

## Example Guide

> 📖 **Example Guide**: [English](./packages/perso-interactive-sdk/example-guide/en/README.md)

## API Reference

For detailed API documentation, see the **[API Reference](https://perso-ai.github.io/perso-interactive-sdk-web/docs/api/)**.

# License

Perso Interactive SDK for Web is commercial software. [Contact our sales team](https://perso.ai/contact).
