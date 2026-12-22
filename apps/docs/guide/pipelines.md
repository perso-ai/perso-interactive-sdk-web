# Pipeline Recipes

Task-oriented recipes that compose `Session` methods into complete flows. Each
recipe is a copy-paste function with a "Best for" note. For an API-by-API
orientation see [Getting Started](/guide/getting-started); for full signatures
and return shapes see the [API Reference](/api/).

All recipes assume a session created as in
[Session lifecycle boilerplate](#session-lifecycle-boilerplate) below.

## Building blocks (Session methods)

| Method | Input → Output |
| --- | --- |
| `session.processLLM(options)` | text → `AsyncGenerator<LLMStreamChunk>` |
| `session.processTTS(text, options?)` | text → audio `Blob` |
| `session.processStreamingTTS(text)` | text → PCM chunk stream (streamable voices only) |
| `session.processSTF(audio)` | audio → avatar lip-sync (`Promise<void>`). The second argument, `message`, is deprecated since 2.0.1 |
| `session.processTTSTF(message)` | text → TTS + STF + chat log |
| `session.startProcessSTT(options?)` | start microphone capture (`NON_STREAMING` only) |
| `session.stopProcessSTT(language?)` | stop capture → transcribed text (`NON_STREAMING` only) |
| `session.startRealtimeSTT(options?)` | start one `STREAMING` cycle; iterate with `for await` (`partial` / `utterance` / `finished`) |
| `session.transcribeAudio(file, language?)` | audio file → text (no session mic) |
| `session.subscribeChatStates(cb)` | observe `Set<ChatState>` changes |
| `session.subscribeChatLog(cb)` | observe chat messages |
| `session.setErrorHandler(cb)` | handle typed errors |
| `session.onClose(cb)` | detect session close |
| `session.clearBuffer()` | barge-in: stop the avatar mid-speech |
| `session.setSrc(video)` | bind remote stream to a `<video>` element |
| `session.stopSession()` | tear down WebRTC + media |

## Choosing a pipeline

```
Need avatar speech?
├── Yes
│   ├── AI response needed?
│   │   ├── Yes
│   │   │   ├── Need to read/transform the response, or start playback early?
│   │   │   │   ├── Yes → Recipe 1 (Text chat, streaming: LLM → TTS → STF)
│   │   │   │   │        or Recipe 2 (sequential) for debugging
│   │   │   │   └── No  → Recipe 3 (LLM → processTTSTF)
│   │   │   └── Voice input? wrap with Recipe 5, or Recipe 6 (see its echo note)
│   │   └── No (pre-written text) → Recipe 7 (processTTSTF)
│   └── Want audio without the avatar? → Recipe 4 (streaming TTS playback)
└── No
    ├── Need an AI response only? → Recipe 9 (LLM only)
    ├── Need speech transcription? → Recipe 8 (STT only)
    └── Need to observe tool calls? → Recipe 10 (LLM + tool calling)
```

## Recipe 1: Text chat, streaming (LLM → TTS → STF)

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="/pipelines/recipe-1-still.svg">
  <img src="/pipelines/recipe-1.svg" alt="Text flows through LLM, TTS and STF to the avatar, one sentence at a time">
</picture>

Speaks each finished sentence while the LLM is still streaming, so the avatar starts
speaking before the full response is generated. Lowest time-to-first-speech.

`chunks` entries are raw stream fragments, not sentences, and `processTTS()` adds a
period to text that does not end with `.`, `?` or `!`, so the recipe cuts the growing
`message` at sentence
ends instead of speaking each entry. Pass a `signal` and abort it together with
`clearBuffer()` to stop the reply: `clearBuffer()` alone does not stop the LLM.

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

async function textChatStreaming(
  session: Session,
  text: string,
  signal?: AbortSignal,
): Promise<string> {
  const message = text.trim();
  if (message.length === 0) return ''; // processLLM() throws on ''

  let queue = Promise.resolve();
  const speak = (sentence: string) => {
    if (sentence.trim().length === 0) return;
    queue = queue.then(async () => {
      if (signal?.aborted) return;
      const audioBlob = await session.processTTS(sentence);
      if (audioBlob && !signal?.aborted) await session.processSTF(audioBlob);
    });
  };

  let queued = 0; // characters of `message` already handed to speak()
  let full = '';
  for await (const chunk of session.processLLM({ message, signal })) {
    if (chunk.type === 'error') {
      await queue.catch(() => {}); // let already-queued speech settle first
      throw chunk.error;
    }
    if (chunk.type !== 'message') continue;
    full = chunk.message;
    const pending = full.slice(queued);
    const { sentences, rest } = chunk.finish
      ? { sentences: [pending], rest: '' }
      : takeSentences(pending);
    sentences.forEach(speak);
    queued = full.length - rest.length;
  }

  await queue; // rejects with an STFError if a turn failed
  return full; // throws an LLMError or STFError: callers wrap it in try/catch
}
```

`processSTF()` always streams: the clip is decoded in the browser and sent as PCM,
so lip-sync starts before the whole clip is transmitted. The container is detected
from the bytes, so no format is passed; the call resolves with `void`.

::: warning Deprecated since 2.0.1
The optional second argument of `processSTF(audio, message)` has no effect: it is not
spoken, shown, or added to the chat log. Pass only the audio, as every recipe here does.
Existing two-argument calls keep working until the argument is removed in the next major
version. The 1.x three-argument form, `processSTF(audio, format, message)`, does not: it
rejects with a `TypeError`. To show the text on screen, render it in your own UI.
:::

Best for: production text chat with low-latency avatar response.

## Recipe 2: Text chat, sequential (LLM → TTS → STF)

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="/pipelines/recipe-2-still.svg">
  <img src="/pipelines/recipe-2.svg" alt="Text flows through LLM, then TTS, then STF to the avatar">
</picture>

Collects the whole LLM response first, then speaks it one sentence at a time with
`takeSentences()` from Recipe 1. Simpler to reason about when debugging or when you
post-process the text before speaking, but speech starts only once the whole reply
has been generated.

```ts
async function textChatSequential(session: Session, text: string) {
  const message = text.trim();
  if (message.length === 0) return; // processLLM() throws on ''
  const generator = session.processLLM({ message });
  let response = '';

  for await (const chunk of generator) {
    if (chunk.type === 'message' && chunk.finish) response = chunk.message;
    else if (chunk.type === 'error') return console.error('LLM error:', chunk.error);
  }

  // One sentence per call, even here: a whole reply in one call is synthesized
  // in full before any of it is spoken.
  const { sentences, rest } = takeSentences(response);
  for (const sentence of [...sentences, rest]) {
    if (sentence.trim().length === 0) continue;
    const audioBlob = await session.processTTS(sentence);
    if (audioBlob) await session.processSTF(audioBlob); // rejects on STF failure
  }
}
```

Best for: debugging, or transforming the LLM response before speaking.

## Recipe 3: Text chat via TTSTF (LLM → processTTSTF)

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="/pipelines/recipe-3-still.svg">
  <img src="/pipelines/recipe-3.svg" alt="Text flows through LLM, then processTTSTF to the avatar">
</picture>

`processTTSTF()` handles TTS, STF, and the chat log in one call. Use it when
you do not need separate control over the TTS and STF steps.

Send the reply one sentence at a time while the LLM is still streaming, with
`takeSentences()` from Recipe 1. Do not wait for the `finish` chunk and send the
whole reply in one call: nothing is spoken until the whole paragraph has been
synthesized, and a long paragraph can stop partway on some voices. The server
speaks the calls in order, so the sentences play back to back. Each call appends its
own assistant entry to the chat log (not to `getMessageHistory()`), so the reply
shows there as one entry per sentence; to show it as one message, render the
`message` text from `processLLM()` instead.

```ts
// Uses takeSentences() from Recipe 1.
async function textChatTTSTF(session: Session, text: string, signal?: AbortSignal) {
  const message = text.trim();
  if (message.length === 0) return; // processLLM() throws on ''

  let queued = 0; // characters of the reply already sent
  for await (const chunk of session.processLLM({ message, signal })) {
    if (chunk.type === 'error') return console.error('LLM error:', chunk.error);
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

Best for: the common case — speak the AI response without touching the audio.

## Recipe 4: Streaming TTS playback (audio only, no avatar)

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="/pipelines/recipe-4-still.svg">
  <img src="/pipelines/recipe-4.svg" alt="Text flows through streaming TTS to audio playback">
</picture>

`processStreamingTTS()` resolves as soon as the stream is established and yields
PCM chunks, so you can play speech through Web Audio without the avatar. Create
the session with a streamable voice — a `getTTSs()` entry whose `streamable` is
`true` (pass its `name` as `tts_type`), or create the session from a session
template whose `tts_type.streamable` is `true`. Any other session — or one that
could not be read — rejects with `TTSNotStreamableError` before any request goes
out. That is usually a setup error; after a failed read, a later call may
succeed.

```ts
import { PcmStreamDecoder, TTSNotStreamableError } from 'perso-interactive-sdk-web/client';

async function speakStreaming(session: Session, text: string) {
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
  if (!stream) return;

  const decoder = new PcmStreamDecoder();
  for await (const chunk of stream) {
    const samples = decoder.decode(chunk); // Float32Array in [-1, 1]
    // feed `samples` to playback at `stream.sampleRate` (24000, mono)
  }
}
```

Decode with a single `PcmStreamDecoder` across the stream — chunk boundaries split
samples, so decoding a chunk alone turns speech into noise. Abandon a turn with
`await stream.cancel()`. See
[Streaming TTS (PCM)](/api/#streaming-tts-pcm) for the wire format and
[Only a streamable voice may stream](/api/#only-a-streamable-voice-may-stream)
for the gating rules.

Best for: voice-only playback, or driving your own audio UI.

## Recipe 5: Voice chat, press-to-talk (STT → LLM → speech)

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="/pipelines/recipe-5-still.svg">
  <img src="/pipelines/recipe-5.svg" alt="Voice flows through STT, LLM, TTS and STF to the avatar">
</picture>

For a `NON_STREAMING` session, start recording when the button is pressed, and
transcribe and answer when it is released. Any text-chat recipe works for the
answer; this one uses Recipe 1 with a new `AbortController` per turn.

```ts
let turn: AbortController | null = null;
let recording: Promise<void> | null = null;

talkButton.onpointerdown = () => {
  turn?.abort(); // talking over the avatar cancels the reply in flight
  recording = session.clearBuffer().then(() => session.startProcessSTT({ language: 'en' }));
  recording.catch(() => {}); // a failed start is reported on release
};

talkButton.onpointerup = async () => {
  const started = recording;
  recording = null;
  if (!started) return;
  const current = new AbortController();
  turn = current;
  try {
    await started; // the mic may still be opening, e.g. behind a permission prompt
    const userText = await session.stopProcessSTT();
    if (userText.trim().length === 0) return;
    await textChatStreaming(session, userText, current.signal);
  } catch (error) {
    console.error('Voice turn failed:', error); // STTError, LLMError or STFError
  }
};
```

For a `STREAMING` session, use `startRealtimeSTT()` — the transcript and interim
text arrive as events in a `for await` loop:

```ts
async function voiceChatStreaming(session: Session) {
  const stt = session.startRealtimeSTT({ language: 'ko' });
  button.onpointerup = () => stt.stop();
  for await (const event of stt) {
    if (event.type === 'partial') showInterim(event.text);
    if (event.type !== 'utterance') continue;
    const current = new AbortController();
    turn = current; // the same `turn` as above, so the stop button ends this reply too
    try {
      await textChatStreaming(session, event.text, current.signal); // one failed turn keeps the cycle open
    } catch (error) {
      console.error('Turn failed:', error);
    }
  }
}
```

See [STT interaction modes](/api/#stt-interaction-modes).

Best for: push-to-talk voice conversation.

## Recipe 6: Continuous voice (end-of-turn detection)

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="/pipelines/recipe-6-still.svg">
  <img src="/pipelines/recipe-6.svg" alt="Each utterance flows through STT, LLM, then processTTSTF to the avatar">
</picture>

When the STT type sets `end_of_turn_detection`, use `startRealtimeSTT()` — the
microphone stays open and each committed utterance arrives as an `utterance` event.
Stop the cycle explicitly with `stt.stop()`.

```ts
const stt = session.startRealtimeSTT({ language: 'ko' });
endButton.onclick = () => stt.stop();
for await (const event of stt) {
  // Recipe 3: the reply is spoken one sentence at a time while it streams
  if (event.type === 'utterance') await textChatTTSTF(session, event.text);
}
```

Branch your UI on `end_of_turn_detection` (a live mic indicator instead of a
press-and-hold button), not on `mode`.

Echo: with the microphone always open, the avatar's own voice can come back as an
utterance. The SDK drops an utterance that closely matches one of the last three
lines spoken through `processTTSTF()` (as above), and never drops one shorter than
three words. Words are counted by spaces, so Japanese or Chinese text without spaces
is never dropped. Speech from Recipe 1 or 2 (`processSTF()`) is not compared, so if you
answer with those here, rely on the browser's echo cancellation or headphones.

If the loop `await`s the reply inside the `utterance` handler (as shown above),
turns are serial — the next utterance is not picked up until the previous one
finishes. Two turns overlap only if the caller does not await the reply before
handling the next event. For a strict one-at-a-time flow when not awaiting, drop
incoming utterances while a turn is in flight.

Best for: hands-free, always-listening conversation.

## Recipe 7: Direct speech (processTTSTF)

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="/pipelines/recipe-7-still.svg">
  <img src="/pipelines/recipe-7.svg" alt="Pre-written text flows through processTTSTF to the avatar">
</picture>

The avatar speaks pre-written text with no LLM involved.

```ts
session.processTTSTF('Welcome! How can I help you today?');
```

The line is added to the chat log but is not part of what `processLLM()` sees; put
anything the LLM must know in the prompt.

Best for: intro messages, announcements, scripted content.

## Recipe 8: STT only (speech → text)

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="/pipelines/recipe-8-still.svg">
  <img src="/pipelines/recipe-8.svg" alt="Voice flows through STT to text">
</picture>

Transcribe speech without any avatar output.

`NON_STREAMING` session:

```ts
async function transcribe(session: Session, language?: string): Promise<string> {
  await session.startProcessSTT(language ? { language } : undefined);
  // ... user speaks ...
  return session.stopProcessSTT();
}
```

`STREAMING` session — collect `utterance` text from the loop:

```ts
async function transcribeStreaming(session: Session, language?: string): Promise<string> {
  const stt = session.startRealtimeSTT(language ? { language } : {});
  button.onpointerup = () => stt.stop();
  let result = '';
  for await (const event of stt) {
    if (event.type === 'utterance') result += event.text;
  }
  return result;
}
```

To transcribe an existing audio file instead of the microphone, use
`session.transcribeAudio(file, language?)` (NON_STREAMING sessions only).

Best for: speech input for search, forms, or custom processing.

## Recipe 9: LLM only (text → AI response)

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="/pipelines/recipe-9-still.svg">
  <img src="/pipelines/recipe-9.svg" alt="Text flows through LLM to text">
</picture>

Get an AI response without speaking it.

```ts
async function askLLM(session: Session, message: string): Promise<string> {
  for await (const chunk of session.processLLM({ message })) {
    if (chunk.type === 'message' && chunk.finish) return chunk.message;
    if (chunk.type === 'error') throw chunk.error;
  }
  return '';
}
```

Best for: text-only chat, background AI queries.

## Recipe 10: LLM with tool-call observation

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="/pipelines/recipe-10-still.svg">
  <img src="/pipelines/recipe-10.svg" alt="Text flows through LLM, a client tool, and back through LLM to text">
</picture>

Watch tool calls and results as the LLM streams. Client tools are registered on
`createSession()` via `clientTools`; see [Client tools](/guide/getting-started#client-tools-—-chattool).

```ts
async function llmWithTools(session: Session, message: string) {
  for await (const chunk of session.processLLM({ message })) {
    switch (chunk.type) {
      case 'message':
        if (chunk.finish) console.log('Complete:', chunk.message);
        break;
      case 'tool_call':
        console.log('Tool called:', chunk.tool_calls);
        break;
      case 'tool_result':
        console.log('Tool result:', chunk.tool_call_id, chunk.result);
        break;
      case 'error':
        return console.error('Error:', chunk.error);
    }
  }
}
```

Best for: debugging tool calls, or building a custom tool-result UI.

## Session lifecycle boilerplate

Common setup that wraps around any recipe above. The session id must come from
your server — never call `createSessionId` in the browser with a real API key.

```ts
import {
  createSession,
  getSessionInfo,
  ChatState,
  STFError,
  TTSError,
  type Session,
} from 'perso-interactive-sdk-web/client';

// 1. Create the session (sessionId comes from your server endpoint)
const session = await createSession({
  sessionId,
  width: 1920,
  height: 1080,
});

// 2. Bind the avatar video
session.setSrc(videoElement);

// 3. Subscribe to state, chat log, and errors
const unsubs: Array<() => void> = [];

unsubs.push(
  session.subscribeChatStates((states: Set<ChatState>) => {
    // update UI (RECORDING / LLM / TTS / SPEAKING ...)
  }),
);

unsubs.push(
  session.subscribeChatLog((chatLog) => {
    // render chat messages
  }),
);

// Failures reported after a call has returned (TTS, processTTSTF, STF server
// rejections). A dropped connection fires onClose() below instead, and LLM
// failures arrive as `error` chunks from processLLM().
session.setErrorHandler((err: Error) => {
  if (err instanceof TTSError) console.error('TTS error:', err.code, err.underlyingError);
  else if (err instanceof STFError) console.error('STF error:', err.code);
  else console.error('Session error:', err);
});

session.onClose((manualClosed: boolean) => {
  if (!manualClosed) {
    getSessionInfo({ sessionId }).then((info) => {
      if (info?.termination_reason) console.warn('Session ended:', info.termination_reason);
    });
  }
});

// 4. Drive interaction with any recipe above. Create a new AbortController for
//    every turn (an aborted one cannot be reused: processLLM() would end at once),
//    keep it where the stop button can reach it, and catch what the turn throws:
let turn: AbortController | null = null;
async function send(text: string) {
  turn?.abort();
  const current = new AbortController();
  turn = current;
  try {
    await textChatStreaming(session, text, current.signal);
  } catch (error) {
    console.error('Turn failed:', error);
  }
}

// 5. Cleanup on unmount
unsubs.forEach((fn) => fn());
session.stopSession();
```

`clearBuffer()` is what a "stop speaking" button calls: it drops audio the avatar
has not spoken yet and stops a live source `processSTF()` is still consuming, so a
barged-in turn ends instead of queueing behind the old one. It does not stop a
`processLLM()` stream, which keeps generating and adds the unheard reply to the LLM
history, or the sentences an app still has queued, so the stop button should also
abort the turn's `signal`:

```ts
stopButton.onclick = () => {
  turn?.abort(); // the current turn's AbortController from step 4
  void session.clearBuffer();
};
```

## Error handling

Every recipe may surface errors. LLM failures arrive as `error` chunks from
`processLLM()`. Catch the calls that throw or reject (`processLLM` on an empty
message, `processSTF`, `processStreamingTTS`, `stopProcessSTT`) directly, and use
`setErrorHandler` for failures reported after a call has returned.

| Error | Underlying / meaning |
| --- | --- |
| `LLMError` | yielded as an `error` chunk from `processLLM()`; `.code` carries the LLM protocol error code or the connection reason |
| `TTSError` | wraps `ApiError` (request failed); `.code` carries the TTS protocol error code |
| `TTSNotStreamableError` | `processStreamingTTS()` on a session without a confirmed streamable `tts_type` — create it with a `tts_type` whose `streamable` is `true` |
| `STTError` | STT request failed (`code` names the cause) |
| `STFError` | avatar lip-sync (STF) failed |
| `ApiError` | a REST call returned a non-2xx response |

See the [error hierarchy](/api/) in the API Reference for the full list.

`startRealtimeSTT()` failures are thrown from the `for await` loop, not delivered to
`setErrorHandler`. Wrap the loop — not the `startRealtimeSTT()` call — in a `try/catch`:

```ts
const stt = session.startRealtimeSTT({ language: 'ko' });
try {
  for await (const event of stt) { ... }
} catch (error) {
  if (error instanceof STTError) { /* handle */ }
  else { /* microphone denied or other browser error */ }
}
```
