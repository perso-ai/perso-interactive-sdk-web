---
layout: home

hero:
  name: 'Perso Interactive SDK'
  text: 'Real-time AI avatar sessions for the web'
  tagline: 'WebRTC-based SDK with LLM chat, TTS/STT, and client-side tool calling.'
  image:
    src: /hero.svg
    alt: Perso Interactive SDK
  actions:
    - theme: brand
      text: Get Started
      link: /guide/getting-started
    - theme: alt
      text: API Reference
      link: /api/
    - theme: alt
      text: View on GitHub
      link: https://github.com/perso-ai/perso-interactive-sdk-web

features:
  - title: LLM chat with streaming
    icon:
      src: /icons/llm.svg
      width: 28
      height: 28
      wrap: true
    details: First-class streaming responses, message history, and conversational state machine (RECORDING / LLM / ANALYZING / SPEAKING / TTS).
  - title: Speech to text
    icon:
      src: /icons/stt.svg
      width: 28
      height: 28
      wrap: true
    details: Record-and-transcribe or realtime recognition with interim results from the microphone, or transcribe an audio file.
  - title: Text to speech
    icon:
      src: /icons/tts.svg
      width: 28
      height: 28
      wrap: true
    details: Turn text into speech as an audio Blob, or stream PCM chunks with streamable voices.
  - title: Speech to face
    icon:
      src: /icons/stf.svg
      width: 28
      height: 28
      wrap: true
    details: Drive the avatar's lip-sync from an audio Blob such as TTS output, or from a live audio stream.
  - title: WebRTC real-time
    icon:
      src: /icons/webrtc.svg
      width: 28
      height: 28
      wrap: true
    details: Sub-second latency video/audio sessions with an AI avatar, powered by RTCPeerConnection and a typed DataChannel protocol.
  - title: Client-side tool calling
    icon:
      src: /icons/tool.svg
      width: 28
      height: 28
      wrap: true
    details: Expose local functions as ChatTool so the LLM can invoke them inside the session.
  - title: Server-safe session creation
    icon:
      src: /icons/server.svg
      width: 28
      height: 28
      wrap: true
    details: Dedicated server subpath keeps your API key off the browser — works with SvelteKit, Next.js, and any Node.js server.
  - title: Typed and tested
    icon:
      src: /icons/typed.svg
      width: 28
      height: 28
      wrap: true
    details: Strict TypeScript types, structured error hierarchy, and Jest test coverage for the session lifecycle.
---
