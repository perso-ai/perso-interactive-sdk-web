# Getting Started

The Perso Interactive SDK lets you embed a real-time, WebRTC-based AI avatar
session in a web app, with LLM chat, TTS/STT, and client-side tool calls.

This page is a short orientation. For the complete API surface, see the
[API Reference](/api/).

## Install

```bash
# npm
npm install perso-interactive-sdk-web

# yarn
yarn add perso-interactive-sdk-web

# pnpm
pnpm add perso-interactive-sdk-web
```

## Entry points

The package exposes two subpath exports:

| Subpath                                  | Use from                | Purpose                                                                |
| ---------------------------------------- | ----------------------- | ---------------------------------------------------------------------- |
| `perso-interactive-sdk-web/client`       | Browser                 | `createSession`, `ChatTool`, `ChatState`, error classes.               |
| `perso-interactive-sdk-web/server`       | Node.js / SSR runtime   | `createSessionId`, `getIntroMessage` — keeps your API key off the wire. |

::: warning Security
Never call the server-only `createSessionId` from browser code with a real API
key. Create the session id on your server and pass only the id to the client.
:::

## Quick start

The two functions you need are `createSessionId` (server) and `createSession`
(browser). Both take a single options object.

```ts
// --- Server (Node.js) ---
import { createSessionId } from 'perso-interactive-sdk-web/server';

const sessionId = await createSessionId({
  apiKey: process.env.PERSO_INTERACTIVE_API_KEY!,
  params: {
    using_stf_webrtc: true,
    model_style: '<model_style_name>',
    prompt: '<prompt_id>',
    llm_type: '<llm_name>',
    tts_type: '<tts_name>',
    stt_type: '<stt_name>',
  },
});
// Return `sessionId` to the browser via your API endpoint.
```

```ts
// --- Browser ---
import { createSession } from 'perso-interactive-sdk-web/client';

const session = await createSession({
  sessionId,           // received from your server endpoint
  width: 1920,
  height: 1080,
  clientTools: [],
});

session.setSrc(document.getElementById('video') as HTMLVideoElement);
```

## Minimal flow

1. On your server, fetch the available settings (LLMs, TTSs, STTs, model styles, prompts, …)
   — e.g. `getAllSettings({ apiKey })`.
2. On your server, call `createSessionId({ apiKey, params })` (or pass
   `sessionTemplateId` instead of `params`) and return the id to the browser.
3. In the browser, call `createSession({ sessionId, width, height, clientTools })`.
4. Bind media: `session.setSrc(videoElement)` or use `session.getRemoteStream()`.
5. Subscribe to state and chat log:
   - `session.subscribeChatStates(handler)`
   - `session.subscribeChatLog(handler)`
   - `session.setErrorHandler(handler)`
6. Drive interaction with one of the main APIs below.

## Main interaction APIs

### Chat (Recommended) — processLLM → processTTS → processSTF

Full pipeline with individual step control. Use this when you need to handle
each stage (LLM response, TTS audio, avatar animation) separately.

Speak the reply one sentence at a time while the LLM is still streaming. Do not wait
for the `finish` chunk and speak the whole reply in one call: nothing is heard until
the whole paragraph has been synthesized.

```ts
// Splits finished sentences off `text`; the unfinished tail is kept for later.
// Japanese and Chinese end marks need no space after them, and a line break
// ends a sentence too, so list items without end marks are not run together.
// A number that starts a line (a list item such as `1. `) stays with its item.
function takeSentences(text: string): { sentences: string[]; rest: string } {
  const parts = text.split(/(?<=[.?!])(?<!(?:^|\n)\s*\d+\.)\s+|(?<=[。？！])(?![。？！])\s*|\s*\n\s*/);
  const rest = parts.pop() ?? '';
  return { sentences: parts, rest };
}

try {
  // 1. Stream the LLM response — failures arrive as `error` chunks, not via setErrorHandler
  let queued = 0; // characters of the reply already spoken
  for await (const chunk of session.processLLM({ message: 'Hello!' })) {
    if (chunk.type === 'error') throw chunk.error;
    if (chunk.type !== 'message') continue;
    const pending = chunk.message.slice(queued);
    const { sentences, rest } = chunk.finish
      ? { sentences: [pending], rest: '' }
      : takeSentences(pending);
    queued = chunk.message.length - rest.length;

    for (const sentence of sentences) {
      if (sentence.trim().length === 0) continue;
      // 2. Convert one sentence to speech (a TTS failure resolves `undefined` and goes to setErrorHandler)
      const audioBlob = await session.processTTS(sentence);
      // 3. Animate avatar with audio — decoded locally and streamed to the server,
      //    so the avatar starts speaking before the whole clip has been transmitted.
      //    Rejects with an STFError on failure.
      if (audioBlob) await session.processSTF(audioBlob);
    }
  }
} catch (error) {
  console.error('Chat turn failed:', error);
}
```

`processLLM()` throws on an empty `message`, so trim and check user input first. To
stop a reply, pass a `signal` to `processLLM()` and abort it together with
`clearBuffer()`: `clearBuffer()` alone stops the speech but not the LLM. An aborted
stream still ends with a `finish` chunk holding the partial reply, so check
`signal.aborted` before speaking it.

`processSTF()` always streams: the clip is decoded in the browser and sent as PCM
rather than uploaded as a file. The container is detected from the audio bytes, so
no format is passed. The call resolves with `void`, not a file reference. Pass only the
audio: the optional second argument, `message`, is deprecated since 2.0.1 and has no
effect. It will be removed in the next major version. See
[How audio reaches the avatar (STF)](/api/#how-audio-reaches-the-avatar-stf).

With voice input (STT → LLM → TTS → STF):

```ts
await session.startProcessSTT();
const text = await session.stopProcessSTT();
if (text.trim()) {
  // Pass `text` to the processLLM pipeline above
}
```

### Streaming TTS

`processTTS()` resolves with a finished `Blob`, so nothing is audible until
synthesis completes. `processStreamingTTS()` resolves as soon as the stream is
established and hands back PCM chunks, so playback can start on the first one.

```ts
import { PcmStreamDecoder } from 'perso-interactive-sdk-web/client';

const stream = await session.processStreamingTTS('Hello, world!');
if (stream) {
  const decoder = new PcmStreamDecoder();
  for await (const chunk of stream) {
    const samples = decoder.decode(chunk); // Float32Array, [-1, 1]
    // feed `samples` to playback at `stream.sampleRate` (24000, mono)
  }
}
```

Decode with `PcmStreamDecoder` rather than per chunk. The chunks cannot
describe themselves: the bytes are little-endian 16-bit PCM, the sample rate is
not carried in the frames — read `stream.sampleRate` — and chunk boundaries
split samples, so decoding a chunk on its own turns speech into noise. Abandon a
turn with `await stream.cancel()`.

**Unlike STT, this transport is not chosen for you.** `processStreamingTTS()`
requires a session created with a streamable voice: pick `tts_type` from the
`getTTSs()` entries whose `streamable` is `true` and pass the entry's `name`, or
create the session from a session template whose `tts_type.streamable` is
`true`. Every other case rejects with `TTSNotStreamableError` before any
request goes out — `false`, a null or absent field, a session created without
TTS, or a session that could not be read. A session without a streamable voice
keeps that setup for its lifetime, so no retry can make it stream.

A `TTSNotStreamableError` is usually a setup error: create the session with a
streamable voice as above. If the session could not be read, a later call may
succeed.

```ts
import { TTSNotStreamableError } from 'perso-interactive-sdk-web/client';

let stream;
try {
  stream = await session.processStreamingTTS(text);
} catch (error) {
  if (error instanceof TTSNotStreamableError) {
    // Usually a setup error: create the session with a tts_type whose `streamable` is true.
    console.error(`TTS type ${error.ttsType ?? 'unknown'} cannot stream`);
  }
  throw error;
}
if (stream) {
  // consume `stream` as above
}
```

`processTTS()` is never gated this way, but it returns the whole clip at once,
so it does not replace a stream. On a streamable voice it returns a WAV clip; on
any other voice it returns the requested `output_format` (MP3 by default). A
streamable voice accepts only `pcm`/`pcm_24000`, so any other `output_format` on
one fails with a `TTSError`; omit `output_format` there to get WAV.

::: warning
Whether audio arrives progressively is decided by the voice's TTS provider, not
by this method — a `streamable: true` voice may still deliver everything at the
end. The flag governs availability, not latency. Its value is server-side data
that can change without an SDK release, so read it for the session with
`getSessionInfo()`.
:::

See [Only a streamable voice may stream](/api/#only-a-streamable-voice-may-stream)
for the gating rules and [Streaming TTS (PCM)](/api/#streaming-tts-pcm) for the
wire format.

### Speech recognition modes

An STT type works in one of two modes, fixed when the session is created.
`NON_STREAMING` records the whole utterance and transcribes it on stop via
`startProcessSTT({ language })` / `stopProcessSTT()`. `STREAMING` streams audio as the user
speaks; use `startRealtimeSTT()`, which returns an event stream you read with
`for await`. The two modes require different calling code.

`STREAMING` — one cycle per press, with interim hypotheses:

```ts
const stt = session.startRealtimeSTT({ language: 'ko' });
button.onpointerup = () => stt.stop();
for await (const event of stt) {
  if (event.type === 'partial') showInterim(event.text);
  if (event.type === 'utterance') await reply(event.text);
}
```

One `startRealtimeSTT()` call is one cycle: `stop()` (or breaking out of the loop)
ends it immediately, releasing the mic. Failures throw from the loop — wrap it in
`try/catch`.

With `end_of_turn_detection` the microphone stays open for the whole conversation
and each utterance is committed automatically. Keep the same `for await` pattern;
the difference is that multiple `utterance` events arrive without calling `stop()`:

```ts
const stt = session.startRealtimeSTT({ language: 'ko' });
endButton.onclick = () => stt.stop();
for await (const event of stt) {
  if (event.type !== 'utterance') continue;
  const message = event.text.trim();
  if (message.length === 0) continue; // processLLM() throws on ''
  let queued = 0; // one sentence per call, with takeSentences() from the chat example
  for await (const chunk of session.processLLM({ message })) {
    if (chunk.type === 'error') { console.error('LLM error:', chunk.error); break; }
    if (chunk.type !== 'message') continue;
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

`mode` picks the call; `end_of_turn_detection` then shapes the UI: a microphone
that stays open needs a live indicator rather than a press-and-hold button.

See [STT interaction modes](/api/#stt-interaction-modes) for the full reference.

### Direct Speech — processTTSTF

Avatar speaks text directly without LLM. Useful for scripted greetings,
announcements, or guided messages. The line is added to the chat log but is not
part of what `processLLM()` sees; put anything the LLM must know in the prompt.

```ts
session.processTTSTF('Welcome! How can I help you today?');
```

### Client tools — ChatTool

The `clientTools` array passed to `createSession()` is how the LLM calls back
into your app. Each entry is a `ChatTool`: a name, a description the model reads
to decide when to call it, a JSON-schema parameter spec, and the function to run.

```ts
import { ChatTool, createSession } from 'perso-interactive-sdk-web/client';

const weatherTool = new ChatTool(
  'get_weather',
  'Get current weather for a location',
  {
    type: 'object',
    properties: {
      location: { type: 'string', description: 'City name' }
    },
    required: ['location']
  },
  async (args) => {
    return { temperature: 22, condition: 'Sunny' };
  },
  false // executeOnly: true runs the tool without a follow-up LLM response
);

const session = await createSession({
  sessionId,
  width: 1920,
  height: 1080,
  clientTools: [weatherTool]
});
```

See [ChatTool](/api/#chattool) for the argument shapes and a full interaction
trace.

## Lifecycle & observability

```ts
session.setSrc(videoElement);        // bind remote video stream
session.subscribeChatStates(handler) // ChatState set updates
session.subscribeChatLog(handler);   // full chat log updates
session.setErrorHandler(handler);    // typed Error reporting
session.onClose((manual) => { ... }) // 200 close vs disconnect
await session.clearBuffer();         // barge-in: stop the avatar mid-sentence
session.stopSession();               // tear down WebRTC + media
```

`clearBuffer()` is what a "stop speaking" button calls. It drops the audio the
avatar has not spoken yet and also stops a live source `processSTF()` is still
consuming, so a barged-in turn ends instead of queueing behind the old one.
`clearBuffer()` does not stop a `processLLM()` stream, which keeps generating and
adds the unheard reply to the LLM history, so the stop button should also abort the
`signal` passed to `processLLM()`. An open
`startRealtimeSTT()` cycle keeps recording after `clearBuffer()` — call `stt.stop()`
to end the cycle as well.

## Where to go next

- [Pipeline Recipes](/guide/pipelines) — task-oriented, copy-paste recipes that
  compose these APIs into complete flows, with a pipeline-selection guide.
- [API Reference](/api/) — full function/type signatures, return shapes, and
  error hierarchy.
- [README on npm](https://www.npmjs.com/package/perso-interactive-sdk-web) —
  quick install snippets and project links.
