# SDK 파이프라인 인터페이스별 지연 로깅 (내부 전용)

- **Author:** cola9k
- **Date:** 2026-11-24
- **상태:** 2026-11-27 측정 가드와 앱 로그 세션 전송 생략(#123) 반영본

## Overview

Perso Interactive Web SDK(`packages/perso-interactive-sdk`, 브라우저 클라이언트 `src/client/`)의 공개 메서드 6개(`stopProcessSTT`, `processLLM`, `processTTS`, `processStreamingTTS`, `processSTF`, `processTTSTF`)가 호출될 때마다 **SDK 가 일을 시작한 시각부터 고객에게 넘길 첫 결과가 준비된 시각까지**를 ms 단위로 기록한다. 기록은 기존 `SESSION_LOG` 이벤트로 서버에 보내고, 회사는 백오피스에서 세션을 사후에 추적해 어느 단계에서 지연이 생기는지 찾는다.

SDK 는 노드 사이를 연결하지 않는다. 호출 하나가 노드 하나이고, 노드는 자기 시작 시각과 첫 결과 시간만 담는다. 파이프라인은 백오피스가 노드의 시작 순서(seq)와 시각으로 추정해 재구성한다. SDK 는 고객이 따로 부른 호출 사이의 인과를 알 수 없기 때문이다.

### 동기

지금은 고객이 "아바타가 늦게 말한다"고 문의하면 STT, LLM, TTS, STF 중 어느 단계가 느린지, SDK 내부인지 서버나 네트워크인지 구분할 데이터가 없다. 서버 로그는 단계마다 따로 남고, 고객 코드가 단계 사이에서 쓴 시간은 어디에도 남지 않는다.

### 용어

| 용어 | 뜻 |
|---|---|
| STF | Speech-To-Face. 오디오를 받아 아바타가 립싱크하며 말하는 영상과 음성을 WebRTC 로 내보내는 단계. `processSTF(audio)` |
| TTSTF | 텍스트를 WebRTC 제어 채널의 `ttstf` 프레임으로 보내면 서버가 TTS 와 STF 를 한 번에 처리하는 경로. `processTTSTF(text)` |
| WebRTC 세션 | 아바타 영상과 음성을 WebRTC 로 받는 세션. stf 노드는 이 세션에서만 생긴다. WebRTC 없는 세션의 ttstf 노드는 `firstMs` 없이 닫힌다 |
| WebRTC 없는 세션 | WebRTC 없이 LLM, TTS 등만 쓰는 세션. SDK 가 5초마다 `SESSION_DURING` heartbeat 를 보낸다(`Session.startHeartbeat`) |
| 바지인 | 아바타가 말하는 중에 사용자가 끼어드는 것. 고객 코드가 `clearBuffer()` 를 불러 재생과 대기 중인 요청을 끊는다 |
| trace 모듈 | 이 기능의 SDK 내부 구현. `client/trace/` 아래에 두고 export 하지 않는다 |
| 고객사 LLM | 고객이 `processLLM` 대신 자기 LLM 을 쓰는 경우. 이때 llm 노드는 없다 |
| 백오피스 | 회사 내부 운영 화면. 현재 뷰어는 `apps/console`(PR #122)이다 |

## Goals vs. Non-Goals

- **Goals**
  - 공개 메서드 6개(아래 표)의 노드별 `firstMs` 기록. WS 요청은 `netMs` 도 기록
  - 첫 결과 전에 끊긴 노드는 `error: 'cancelled'`, 30초 안에 닫히지 않은 노드는 `error: 'timeout'`
  - 기존 `SESSION_LOG` 로 `{ type, nodes }` 배치 전송, 실패하면 버림
  - Session 이 닫힐 때(`stopSession()`, heartbeat 실패) 버퍼에 남은 닫힌 노드를 한 번 전송
  - 앱이 같은 Session 에서 `logSessionEvent()` 를 부르면 그 세션은 이후 배치를 보내지 않음(서버 이벤트 한도를 앱에 남김)
- **Non-Goals**
  - SDK 에서 노드 사이 연결 (`parentId`, `rootId`, 반환 결과 비교)
  - 실시간 STT, `processChat`, `processCustomChat`, `transcribeAudio`, 레거시 `startVoiceChat` 계측
  - LLM 도구 호출 라운드별 노드
  - 페이지를 닫거나 이동할 때 남은 배치 전송 (`keepalive`/`pagehide`/`sendBeacon`)
  - AudioContext 기반 첫 발화 감지
  - 서버 변경, 공개 API 변경
  - 응답 완료 시각(`doneMs`), SDK 안의 파이프라인 시간 계산
  - 텍스트, 오류 메시지 원문 전송
  - 고객 고지

## 노드 스키마

```ts
{
  id: string;       // "<epochMs>_<seq>", e.g. "1732350000123_3"
  type: 'stt' | 'llm' | 'tts' | 'stf' | 'ttstf';
  firstMs?: number; // SDK start -> first result ready for the caller
  netMs?: number;   // WS request sent -> first frame with the same request id
  error?: 'cancelled' | 'timeout' | 'error';
}
```

- 값이 없는 필드는 생략한다.
- `error` 는 세 값만 쓴다. 서버나 오류 객체의 문자열은 넣지 않는다. 오류 원인 분석은 이 로그의 목적이 아니다.

### id 와 seq

- id 는 `<노드 시작 epoch ms>_<seq>` 이다. 시각은 `performance.timeOrigin + performance.now()` 를 반올림한 값이고 보정하지 않는다.
- seq 는 Session 인스턴스마다 1부터 1씩 증가한다. **seq 는 노드 시작 순서다.** 노드 시작은 `begin()` 이 불린 시점이고, 공개 메서드 호출 시점과 다를 수 있다(llm 은 첫 pull).
- 구간 길이(`firstMs`, `netMs`)는 `performance.now()` 차이로 계산한다. 단조 시계라 같은 세션 안의 차이는 정확하다.
- id 의 절대 시각은 근사치다. `timeOrigin` 은 페이지 로드 시점의 벽시계에 고정되어 이후 시스템 시계 보정이나 절전으로 벽시계와 어긋날 수 있다. 같은 세션 노드끼리의 비교에는 영향이 없지만, 서버 타임스탬프와 ms 단위로 정밀하게 조인하는 데 쓰지 않는다.
- `begin()` 에는 `await` 이 없다. 브라우저 메인 스레드는 동기 코드를 중간에 끊지 않으므로 동시 요청에서도 seq 는 겹치지 않는다. trace 는 메인 스레드에서만 호출한다.
- seq 는 순서만 뜻한다. 빈 번호가 유실이라는 보장은 하지 않는다. 마찬가지로 받은 노드에 seq 1 이 없으면 세션 시작 부분이 **유실되었을 가능성**만 뜻한다. 원인은 전송 실패(`429` 포함), 열린 채 Session 이 닫혀 버려진 노드, 페이지 닫힘으로 보내지 못한 배치, 뷰어의 이벤트 조회 한도 등이다.

## 측정 지점

### 원칙

- **노드 생성(`begin`)은 공개 메서드의 실행 경로에서 한다.** 같은 내부 함수를 쓰는 비계측 메서드(`processChat`, `transcribeAudio` 등)가 노드를 만들지 않게 하기 위해서다.
- **첫 결과 표시(`first`)는 그 결과를 만드는 내부 지점에서 한다.** 공개 메서드는 결과를 즉시 돌려주거나(스트림) 위임만 하는 경우가 있어서 공개 메서드 본문에서는 첫 결과 시점을 볼 수 없다.
- `firstMs` 는 고객 코드 실행 시간을 포함하지 않고, SDK 내부 시간(인코딩, 디코딩, WS 연결 대기, STF 큐 대기)은 포함한다. 예외: stf 는 호출부터 재므로 라이브 소스가 첫 청크를 내기까지의 시간(고객 코드나 앞 TTS 포함)도 들어간다(아래 "첫 발화 감지").
- `netMs` 는 WS 요청만 잰다. `firstMs - netMs` 가 SDK 내부 시간이다.

### 인터페이스별 정의

| type | 공개 메서드 | `begin` | `first` (첫 결과) | `netMs` |
|---|---|---|---|---|
| stt | `stopProcessSTT()` | 호출 | 텍스트를 resolve 하기 직전 | `stt.request` |
| llm | `processLLM()` | 반환된 generator 의 첫 pull | 첫 chunk 를 yield 하기 직전 | 첫 라운드의 `llm.request` |
| tts | `processTTS()` | 호출 | Blob 을 resolve 하기 직전 | `tts.request` |
| tts | `processStreamingTTS()` | 호출 | 첫 오디오 청크가 내부 큐에 들어간 시각 | `tts.request` |
| stf | `processSTF()` | 호출 | 첫 발화 감지 (아래) | 없음 |
| ttstf | `processTTSTF()` | 호출 | 첫 발화 감지 (아래) | 없음 |

- **stt** 는 녹음 시간을 빼기 위해 `startProcessSTT()` 가 아니라 `stopProcessSTT()` 호출부터 잰다.
- **llm** 은 호출 하나에 노드 하나다. 노드는 종류를 가리지 않고 첫 chunk 에서 닫힌다. 첫 chunk 가 `tool_call` 이면 그때 닫히므로, 도구 핸들러 실행과 그 뒤 라운드의 LLM 시간은 이 노드에 들어가지 않고 별도 노드도 만들지 않는다(아래 "위험"의 알려진 한계). 서버가 넣은 RAG `tool_call`(synthetic)도 첫 chunk 로 노드를 닫으므로, 이때 `firstMs` 는 첫 텍스트가 아니라 RAG `tool_call` 알림까지의 시간이다. 첫 chunk 가 `error` 면 `error: 'error'` 로 닫힌다. 첫 pull 전에는 요청이 나가지 않으므로(`LlmWsStream.run()` 이 첫 pull 에서 `llm.request` 를 보낸다) 그 대기 시간을 빼려고 첫 pull 에서 `begin` 한다.
- **tts** `processTTS()` 는 모든 음성과 포맷을 세션 WebSocket 으로 보낸다(PR #101 에서 REST `/tts/` 경로 제거). 두 경로(streamable 음성의 PCM, 그 밖의 음성의 파일)가 모두 `drainTtsOverWs()` 를 지나므로 응답 프레임을 받은 tts 노드에는 `netMs` 가 있다. 소켓 연결이 실패하거나 요청 전에 취소된 노드에는 없다. streamable 이 아닌 음성은 서버가 파일을 다 만든 뒤 잘라 보내므로 `netMs` 가 `firstMs` 에 가깝게 나오는 것이 정상이다.
- **ttstf** 는 WebRTC 제어 채널로 보내므로 WS 요청-응답 쌍이 없다.
- **WebRTC 가 없는 세션:** `processTTSTF()` 는 보낼 채널이 없어 `firstMs` 없는 ttstf 노드를 남긴다. `processSTF()` 는 노드를 만들기 전에 throw 하므로 stf 노드가 없다.

### netMs 측정

- `SessionSocket` 에 노드를 모르는 관찰 훅 하나를 둔다. 송신(`send`) 직후와, 수신 프레임을 `dispatch()` 하기 직전에 `(요청 id, performance.now())` 를 알린다. 내부 옵션이며 `SessionSocket` 은 export 되지 않는다.
- 요청 id 와 노드의 연결은 trace 모듈이 맡는다. 드라이버(`SttRequest`, `TtsRequest`, `LlmWsStream`)는 생성자에서 `readonly id` 를 만들므로, 드라이버를 만드는 지점에서 그 노드의 span 에 `span.bind(driver.id)` 를 부른다.
- 멈추는 기준은 **같은 요청 id 로 처음 받은 프레임**이다. 프레임 종류(결과, 오디오, 오류)는 가리지 않는다.
- 바인딩은 첫 프레임을 받거나 노드가 닫히면 지운다. Session 이 닫히면 tracer 가 남은 바인딩을 모두 지운다.
- llm 은 드라이버를 `LlmProcessor` 안에서 만들므로, `processLLM` 이 호출자의 options 객체에 노드를 연결해 두고(trace 모듈의 내부 `WeakMap`), `LlmProcessor` 가 첫 `LlmWsStream` 을 만들 때 그 연결을 꺼내며 지우고 bind 한다. 첫 요청을 만들기 전에 끝난 호출(빈 메시지로 throw, 이미 abort 된 `signal`, 소켓 열기 실패)은 `traceLLM` 의 `finally` 에서 그 연결이 아직 자기 노드면 지운다(`releaseSpan`). 재사용되는 options 가 닫힌 Session 을 붙잡지 않게 하고, 같은 options 를 쓰는 나중 호출의 연결은 남기기 위해서다. 객체가 아닌 options 는 연결할 수 없어 노드는 그대로 남고 `netMs` 만 빠진다.

### 노드 수명

노드는 다음 중 먼저 일어난 것으로 닫힌다. 닫힌 노드만 전송 버퍼에 들어간다.

| 사건 | 결과 |
|---|---|
| 첫 결과 | `firstMs` 기록 |
| 실패: 공개 메서드가 throw 하거나, 에러 핸들러(`setErrorHandler`)로 알리고 `undefined` 를 반환함 | `error: 'error'` |
| llm 의 첫 chunk 가 `error` | `error: 'error'` |
| 취소 (아래) | `error: 'cancelled'` |
| 결과 없이 정상 종료: 첫 chunk 없이 끝난 `processLLM`(abort 아님), 오디오 청크 없이 끝난 `processStreamingTTS` 요청 | `firstMs` 없이 닫음 |
| 첫 발화를 측정할 수 없음: 측정 조건 불충족, 보낼 것이 없거나 오디오 없이 끝난 호출, WebRTC 없음, `audioLevel` 없음 (아래) | `firstMs` 없이 닫음 |
| 시작 후 30초 동안 닫히지 않음 | `error: 'timeout'` |
| Session 종료 | 열린 노드는 버림 |

노드가 아예 생기지 않는 경우: 이모지를 빼면 빈 텍스트인 `processTTS`, `processStreamingTTS`, 공백뿐인 `processTTSTF`, WebRTC 없는 세션의 `processSTF`(위), 한 번도 pull 하지 않았거나 첫 pull 전에 `return()` 된 `processLLM` generator, Session 이 닫힌 뒤의 호출, lifetime 타이머를 걸 수 없는 경우(이때 seq 번호는 비어 남는다).

### 첫 발화 감지 (stf, ttstf)

- `RTCPeerConnection.getStats()` 의 수신 오디오(`inbound-rtp`, `kind: 'audio'`) `audioLevel` 을 약 50ms 간격으로 확인하고, 임계값 이상이 된 것을 **확인한 시각의 `performance.now()`** 를 첫 결과 시각으로 쓴다. 이 값은 디코딩된 음성 기준이라 사용자가 듣는 시점에 가깝다. 다음 확인은 앞 `getStats()` 읽기가 끝난 뒤 50ms 타이머로 걸리고, 기록 시각도 읽기가 끝난 뒤의 값이다. 그래서 늦는 정도는 0 부터, 각 항목이 최대일 때 `audioLevel` 갱신 주기(Chrome 약 100ms) + 확인 간격(50ms) + `getStats()` 응답 시간(Chrome 캐시 포함)까지이며, 이 합은 상한 쪽 근사다. 정해진 상한은 없다(아래 "측정 특성").
- 수신 오디오 통계(`inbound-rtp` audio)가 아직 없으면 무음으로 본다(첫 오디오 패킷 전). 리포트가 끝내 생기지 않으면(수신 오디오 트랙이 없거나 브라우저가 통계를 내지 않음) 30초 뒤 `timeout` 으로 닫힌다.
- `getSynchronizationSources()` 의 `audioLevel` 은 쓰지 않는다. 서버가 RTP 오디오 레벨 확장 헤더 값을 싣지 않아 stage·stable 모두 항상 `undefined` 였다(2026-11-25 실측).
- 확인은 노드가 기다리는 동안에만 돌고, 공개 메서드는 이를 기다리지 않는다. 따라서 호출 자체의 지연에는 영향이 없다. 대기 노드 하나는 `getStats()` 를 한 번에 하나씩 부른다(이전 읽기가 끝난 뒤 다음 예약). 대기 노드가 바뀌는 순간에만 앞 노드의 읽기가 한 번 겹칠 수 있고, 그 결과는 버린다. 취소되거나 timeout 된 노드는 다음 확인 전에 읽기를 멈춘다.
- **감지 시작:** 노드의 시계는 공개 메서드 호출 시점에 시작하지만, 첫 발화 감지는 그 호출의 오디오가 실제로 나간 순간에 시작한다. ttstf 는 `ttstf` 프레임을 보낸 직후, stf 는 그 턴의 첫 오디오를 쓴 직후다. 대기열에서 앞 턴을 기다리거나 아직 청크를 내지 않은 라이브 소스는 감지 대기를 차지하지 않는다. 감지 시작 순간 Session 이 앞 발화를 아직 재생 중이면 측정하지 않는다. "재생 중"은 `ChatState.SPEAKING` 이 켜져 있거나, 오디오를 쓰기 시작한 **다른** `processSTF` 호출이 아직 끝나지 않은 상태다. 서버는 STF 턴의 `stf` 응답을 스트림이 끝난 뒤 보내므로 STF 턴을 보내는 동안 `SPEAKING` 은 꺼져 있어, 보내는 구간을 따로 본다. 이 STF 가드는 내부 카운터 `stfTurnsSending` 으로 센다. 턴이 첫 오디오를 쓰면 자기 노드의 감지를 먼저 시작한 뒤 +1 하므로 자기 턴은 자기 판정에 들어가지 않고, 오디오를 쓴 턴만 호출의 `finally` 에서 -1 한다. 가드는 `processSTF` 호출이 끝날 때, 즉 `StfStream.end()` 가 resolve 될 때 풀린다. 이 시점은 마지막 프레임과 `stf-streaming-end` 를 데이터 채널 `send()` 에 넘긴 때이고, 브라우저 송신 버퍼에는 아직 남아 있을 수 있다(최대 256KB, 약 4초 분량). 재생 종료나 `stf` 응답까지 덮지 않으므로 그 사이에 틈이 남는다("위험"의 "STF 가드 해제 뒤 `stf` 응답까지"). 대기열에서 앞 STF 턴 바로 뒤에 나온 **Blob** 턴은 await 없이 첫 오디오를 써서 앞 턴의 `finally` 보다 먼저 감지를 시작하므로, 앞 턴이 오디오를 보냈다면 측정되지 않는다. 규칙이 아니라 promise 연결 순서(마이크로태스크 하나 차이)에서 나온 결과이며 테스트로 고정했다. 라이브 턴은 첫 청크를 기다린 뒤 쓰므로 앞 턴의 `finally` 뒤에 감지를 시작해 측정되고, 아래 틈에 놓인다. 무음 판정 한 번으로는 문장 사이 쉼과 발화 끝을 구분할 수 없어, 쉬는 순간 시작한 노드가 앞 호출이 다시 내는 소리를 자기 첫 발화로 잡기 때문이다.
- **측정 조건:** 다음 네 가지를 모두 만족할 때만 잰다. (2)~(4) 는 감지를 시작하는 순간, (1) 은 그 직후 첫 읽기에서 확인한다. (1) 한 번 읽은 `audioLevel` 이 임계값 아래, (2) 앞 발화가 재생 중이 아님(위의 `SPEAKING` 또는 전송 중인 다른 `processSTF` 턴), (3) 탭이 보임, (4) 첫 발화를 기다리는 다른 노드가 없음. 기다리는 동안 탭이 숨겨지면 역시 `firstMs` 없이 닫는다. 감지 시작 중 예외가 나면 공개 호출로 넘기지 않고 `firstMs` 없이 닫는다.
- **보내지 않은 호출:** 이모지만 있는 메시지처럼 보낼 것이 없거나 오디오 없이 끝난 소스는 감지 없이 바로 `firstMs` 없이 닫는다. `ttstf` 프레임을 보내지 못하면 `error` 로 닫는다.
- 조건을 만족하지 않으면 기다리지 않고 바로 `firstMs` 없이 닫는다. 이전 발화를 기다린 시간은 측정하지 않는다. 문장마다 `processTTSTF` 나 `processSTF` 를 연달아 부르는 앱은 대개 첫 문장만 `firstMs` 가 남는다. 뒤 호출은 앞 노드가 아직 감지를 기다리거나, 감지 시작 순간 앞 문장이 재생 중이면 측정 조건에서 빠진다(`processTTSTF` 는 클라이언트 대기열 없이 바로 보내고, `processSTF` 의 대기열 턴은 앞 턴의 전송이 끝나면 나오는데, Blob 턴은 앞 턴이 오디오를 보냈다면 위의 STF 가드에 걸린다). 앞 문장이 재생 중으로 표시된 동안은 쉼이어도 측정하지 않는다. `SPEAKING` 은 첫 `stf` 응답 때 "재생 시간 + 2초" 뒤 꺼지도록 잡히고, 이어지는 `stf` 응답마다 그 응답의 재생 시간 + 1초씩 늘어난다(기존 `ChatState` 동작이며 바꾸지 않는다). 그래서 N 문장 답변이 끝난 뒤 약 (N+1)초 안에 보낸 호출은 측정에서 빠진다. 값이 틀리는 대신 빠지며, 빠진 노드는 `firstMs` 없는 stf, ttstf 노드로 셀 수 있다. `clearBuffer()` 가 끝나기 전(await 하지 않고) 보낸 호출은 이전 답변의 `SPEAKING` 이 남아 있어 같은 이유로 빠진다. 끝난 뒤 보낸 호출은 `SPEAKING` 이 초기화되어 이 가드에는 걸리지 않는다(취소된 STF 턴의 STF 가드가 그 전에 풀리는지는 확인하지 않았다).
- **대표 범위:** stf, ttstf 의 `firstMs` 는 주로 턴의 첫 발화 노드에 남는다. 위 조건으로 빠지는 노드와 "위험"에 남긴 틈(가드 해제 뒤 `stf` 응답까지, `clearBuffer()` 직후 꼬리, 열린 라이브 소스)은 값이 빠지거나 드물게 틀리는 것으로 수용한다. "측정 특성"의 감지 오류 판단에 걸리는 값이 반복해서 보이면 이 가드를 다시 검토한다. 비율 기준은 근거가 없어 두지 않는다.
- stf 의 `firstMs` 는 호출부터 잰다. 라이브 소스가 첫 청크를 늦게 내면 그 대기도 `firstMs` 에 들어가므로, 이 값은 SDK 지연이 아니라 그 호출이 만든 첫 발화까지의 시간으로 읽는다.
- WebRTC 가 없거나 `getStats()` 의 수신 오디오 통계에 `audioLevel` 필드가 없으면 바로 `firstMs` 없이 닫는다.
- 백그라운드 탭에서는 브라우저가 타이머를 1초 이상으로 늦춰 확인 간격이 늘어난다. 그래서 감지 시작 순간 탭이 숨겨져 있거나, 기다리는 동안 한 번이라도 숨겨지면(`visibilitychange`) `firstMs` 없이 닫는다.
- `ChatState.SPEAKING` 전환을 첫 발화 시각으로는 쓰지 않는다(위처럼 "앞 발화가 아직 재생 중"인지 판단에만 쓴다). 경로에 따라 실제 발화보다 이르거나(ttstf, 약 0.75초 이름) 늦다(스트리밍 STF, 2026-10 prod 측정에서 수 초 이상 늦은 사례).

### 취소

- `clearBuffer()` 가 불리면 열린 **tts, stf, ttstf** 노드를 `cancelled` 로 닫는다. `clearBuffer()` 는 고객이 iterate 중인 `processLLM` 과 진행 중인 `stopProcessSTT` 를 멈추지 않으므로 llm, stt 노드는 건드리지 않는다.
- `processStreamingTTS()` 가 돌려준 스트림을 소비자가 첫 청크 전에 cancel 하면 그 노드를 `cancelled` 로 닫는다.
- `processLLM` 은 호출자가 넘긴 `signal` 이 abort 된 채 첫 chunk 없이 끝나면 `cancelled` 로 닫는다. 첫 chunk 를 받은 뒤의 abort 는 이미 닫힌 노드라 바뀌지 않는다.
- Session 이 닫힐 때 열려 있던 노드는 위 "노드 수명" 대로 버려지므로, 종료로 끝난 호출은 로그에 남지 않는다.
- 노드를 남기지 않거나 취소 시각까지를 `firstMs` 로 기록하지 않는다. 앞의 것은 유실과 구분되지 않고, 뒤의 것은 빠른 응답처럼 보여 통계를 왜곡한다.

## 전송

```text
POST /api/v1/session/{session_id}/event/create/
{ "event": "SESSION_LOG", "detail": "{\"type\":\"pipeline_latency\",\"nodes\":[...]}" }
```

- 판별 키는 기존 `client_info`(`client-info.ts` 의 `type: 'client_info'`)와 같은 `type` 이다. 노드 안의 `type` 과는 객체 수준이 달라 섞이지 않는다.
- SDK 버전은 같은 세션의 `client_info.sdk_version` 으로 세션 id 조인해서 얻는다. 뷰어가 세션 이벤트를 최근 일부만 받아 오는 경우(`apps/console` 은 50개) 긴 세션에서는 `client_info` 가 빠져 버전을 모를 수 있다.
- 전송은 `PersoUtil.sessionEvent(apiServer, sessionId, SESSION_LOG, detail)` 를 결과를 기다리지 않고 부르고 실패는 무시한다(`reportClientInfo` 와 같은 방식).
- 보내는 시점:
  - 마지막으로 노드가 닫힌 뒤 2초 동안 새로 닫힌 노드가 없을 때 (2초 타이머는 노드가 닫힐 때마다 다시 건다)
  - 또는 버퍼에 첫 노드가 들어온 지 30초가 지났을 때 (30초 타이머는 빈 버퍼에 첫 노드가 들어올 때만 걸고, 전송하면 둘 다 멈춘다)
  - 노드가 2초보다 촘촘히 계속 닫히면 30초마다 한 번 보낸다.
- 버퍼가 비어 있으면 보내지 않는다. 보낼 때 버퍼를 비우고, 실패한 배치는 버린다. 진행 중인 요청 수는 제한하지 않는다.
- **앱 로그 세션은 보내지 않음:** 서버는 `event/create` 를 이벤트 종류와 상관없이 세션당 분당 300건으로 센다("서버 확인 결과"). 앱이 같은 `Session` 인스턴스에서 `logSessionEvent()` 를 한 번이라도 부르면, 그 뒤로 이 세션의 배치(종료 시 전송 포함)는 보내지 않는다. 측정과 노드 닫기는 그대로 하고 전송만 생략한다. 감지 범위는 그 `Session` 의 `logSessionEvent()` 뿐이고, 서버 번들의 `PersoUtilServer.sessionEvent`, REST 직접 호출, 같은 세션 id 로 연 다른 `Session` 은 감지하지 않는다. 백오피스는 `type` 이 `client_info`, `pipeline_latency` 가 아닌 `SESSION_LOG` 가 있는 세션을 앱 로그 세션으로 보고, 그 세션의 노드가 중간에 끊기는 것을 정상으로 읽는다.
- Session 이 닫히면(`stopSession()`, heartbeat 실패 등 `close()` 를 거치는 모든 경로) 버퍼에 남은 닫힌 노드를 한 번 보내고 타이머를 멈춘다. 열린 노드는 버린다. 이 전송이 없으면 마지막 전송 뒤 종료 전까지 닫힌 노드(대개 마지막 턴)를, 짧은 세션은 노드 전체를 잃는다. 페이지 이동 중이 아닌 한 일반 요청이 그대로 끝나고, 서버는 종료된 세션의 이벤트도 받는다(아래 "서버 확인 결과"의 "종료 뒤 수신"). 다만 heartbeat 실패로 닫힌 경우는 같은 서버나 네트워크 문제로 이 마지막 전송도 대개 실패한다.
- 페이지를 닫거나 이동하면 Session 이 닫히지 않은 채 타이머와 함께 사라지므로, 마지막 전송 이후 닫힌 노드를 모두 잃는다. 최소 2초, 노드가 계속 닫히던 중이면 최대 30초치다. 서버를 바꿀 수 없고 `pagehide`+`keepalive`, `sendBeacon` 은 채택하지 않았으므로(Alternatives Weighed) 이 손실은 수용한다.
- 모든 trace 코드는 예외를 삼키고 `setError` 로 넘기지 않는다. 계측 결함이 고객 API 동작을 바꾸면 안 된다.

## 서버 확인 결과

2026-11-24 확인. 근거 열의 "stage" 는 stage 서버 실측, "코드" 는 서버 저장소 `develop` 브랜치 코드다.

| 항목 | 결과 | 근거 | 설계 영향 |
|---|---|---|---|
| `detail` 크기 | 16KB ~ 4MB 모두 `201` | stage | 배치 분할 불필요 |
| rate limit | 세션당 분당 300건, 이후 `429`. 이벤트 종류와 상관없이 한 세션의 모든 `event/create` 를 함께 센다(`SESSION_LOG` 300건 뒤 `SESSION_DURING` 도 `429`, 반대 순서도 같음). 다른 세션은 따로 센다 | 300건 한도: stage. 종류 합산과 세션 분리: stable 2026-11-27, `event/create` 직접 호출, 세션 2개(순서를 바꿔 각 1회, 두 번째 세션은 첫 세션이 한도에 닿은 같은 분 안에 다시 300건 수용). 창 방식(고정, 슬라이딩)은 미확인 | 2초 묶음 전송은 많아야 분당 30건이라 혼자서는 닿지 않음. 앱이 같은 Session 에서 `logSessionEvent()` 를 부르면 trace 를 보내지 않음("전송", "위험"). `429` 도 실패로 버림 |
| 종료 뒤 수신 | `TERMINATED` 세션도 `201` | stage | 종료 시 보내는 마지막 배치가 서버의 종료 처리보다 늦게 도착해도 저장된다 |
| 저장 형식 | `detail` 이 Python repr 로 저장 (`{'type': ...}`) | stage | 백오피스는 repr 로 파싱 (`ast.literal_eval` 등) |
| idle 판정 | 스케줄러가 `IN_PROGRESS` 세션 중 마지막 이벤트(종류 무관)가 `session_event_update_duration_sec`(기본 10초)보다 오래된 세션을 종료 | 코드 (stage 미재현) | 아래 |

idle 판정 영향:

- `SESSION_LOG` 도 마지막 이벤트 시각을 갱신한다. Session 이 닫힐 때 보내는 마지막 배치도 서버가 아직 `IN_PROGRESS` 로 보는 동안 도착하면 이 시각을 갱신할 수 있다.
- WebRTC 없는 세션은 5초 heartbeat 가 이미 있다. 닫힐 때의 마지막 배치는 마지막 heartbeat 뒤 heartbeat 간격(5초) 안에 나가므로, 서버의 idle 종료가 늦어지더라도 그 간격 이내다.
- WebRTC 세션에서는 `SESSION_LOG` 가 SDK 가 보내는 유일한 이벤트다. 이 세션에도 스케줄러가 적용됐다면, 이 기능 전에도 이벤트가 없어 시작 10초 뒤 이미 끊겼을 것이다. 실제로는 그렇지 않으므로 WebRTC 세션은 이 판정을 받지 않거나 다른 기준을 쓰는 것으로 보고, `SESSION_LOG` 가 그 수명을 바꾸지 않는다고 본다. 서버 담당자 확인은 기록용이다(아래 "남은 확인").
- stage 에서 API 를 직접 호출해 만든(SDK 를 거치지 않은) LLM 전용 세션은 이벤트 없이 90초 동안 `IN_PROGRESS` 로 남았다. stage 는 스케줄러가 꺼져 있거나 설정이 다른 것으로 보인다.

## 백오피스 재구성 (비규범 예시)

이 절은 백오피스 설계를 위한 예시다. SDK 가 보장하는 것은 노드 스키마와 seq 뿐이다. 아래 규칙은 현재 뷰어 `apps/console`(PR #122)의 `latency/turns.ts` 가 쓰는 규칙이다.

**규범 한 줄:** 단계별 기여는 `firstMs` 를 더하지 말고 첫 결과 시각의 차이로 계산한다. 스트리밍 TTS 를 STF 에 바로 넘기면 두 호출이 겹쳐 `stf.firstMs` 안에 TTS 대기가 들어 있기 때문이다.

```text
첫결과(n)      = ts(n.id) + n.firstMs
앞 노드(n)     = 턴 안에서 n 앞에 있고 첫결과가 있는 가장 가까운 노드
턴 전체         = 첫결과(턴의 첫 발화 노드) - ts(턴 첫 노드)
단계 기여(n)    = 첫결과(n) - 첫결과(앞 노드(n))    // 앞 노드가 없으면 ts(턴 첫 노드) 기준
단계 사이(n)    = ts(n) - 첫결과(앞 노드(n))        // 고객 코드, 고객사 LLM. 겹치면 음수
```

첫 발화 노드(턴의 첫 stf 또는 ttstf)까지, 첫결과가 있는 노드의 단계 기여를 더하면 턴 전체와 같다. 그 뒤 노드의 기여는 합계에 넣지 않는다. 첫 발화 노드에 `firstMs` 가 없으면 그 턴의 전체 시간은 결측으로 둔다.

턴 분할(`turns.ts`): seq 로 정렬하고 다음 중 하나면 새 턴을 연다.

1. stt 노드
2. llm 노드. 단, 지금 턴에 stt 노드만 있으면 같은 턴이다
3. ttstf 노드. 단, 지금 턴에 이미 발화 노드(stf, ttstf)가 있을 때만. 없으면 그 턴의 답을 말하는 노드로 본다

바지인, 미리 받아 둔 TTS, 인트로처럼 사용자 턴과 별개인 발화가 섞이면 틀릴 수 있다. 어느 경우든 노드별 값은 재구성 결과와 무관하다.

뷰어의 한계: `apps/console` 은 세션 이벤트를 최근 50개까지만 받아 온다. 긴 세션에서는 앞쪽 배치와 `client_info` 가 빠질 수 있어, 뷰어는 이벤트가 50개거나 최소 seq 가 1보다 크면 첫 턴을 부분 턴으로 표시하고 턴 전체 통계에서 뺀다.

## 위험

| 위험 | 영향 | 대응 |
|---|---|---|
| 재구성은 추정이다 | 겹친 턴, 별개 발화에서 턴과 단계가 틀림 | 백오피스 화면에 추정임을 표시. 노드별 통계는 영향 없음 |
| 첫 발화 임계값 | 너무 낮으면 잡음, 너무 높으면 늦게 잡힘 | stable 실측(2026-11-25)으로 0.01 확정. 무음 0.00003, 발화 최대 약 0.97, 0.001~0.05 모두 같은 시점 |
| `audioLevel` 미지원 | stf, ttstf 의 `firstMs` 가 모두 빔 | RTP 확장 헤더 값은 서버가 보내지 않아 `getStats()` 값을 쓴다. `audioLevel` 필드가 없으면 `firstMs` 없이 닫히고, 수신 오디오 통계 자체가 없으면 30초 뒤 `timeout` 으로 남는다(동작 오류 없음) |
| 원격 kill switch 없음 | 계측 결함을 배포 후 끌 수 없음 | 모든 trace 코드 예외 격리, 격리 테스트 |
| 종료 직전 노드 손실 | Session 이 닫히지 않은 채 페이지를 닫으면 마지막 전송 이후 닫힌 노드가 빠짐(최소 2초, 최대 30초치) | `stopSession()` 등 Session 이 닫힐 때는 남은 노드를 보낸다. 페이지 닫기는 수용(서버 변경 불가, `pagehide`+`keepalive`, `sendBeacon` 미채택) |
| 첫 발화 폴링 비용 | stf, ttstf 노드가 기다리는 동안 50ms 마다 `getStats()` 를 부른다 | 수용. 대기 노드가 있을 때만, 한 번에 하나씩 돌고 첫 발화나 30초 timeout 에서 끝난다 |
| `event/create` 분당 한도 공유 | 세션당 분당 300건 한도를 이벤트 종류와 상관없이 함께 센다(실측, "서버 확인 결과"). trace 몫(많아야 분당 30건)이 더해지면, 고객 로그가 많은 세션에서 이전에 받지 않던 `429` 가 고객 로그(`logSessionEvent()` reject)나 heartbeat(WebRTC 없는 세션, 에러 핸들러 호출 뒤 Session 종료)에 날 수 있다 | 완화("전송"의 앱 로그 세션 규칙). 앱 로그가 없는 세션은 trace, heartbeat(분당 12건), `client_info`·`SESSION_START` 각 1건만 써서 한도에 닿지 않는다. 남는 경우("고객 동작 불변" 제약의 유일한 예외, PR #123 에서 소유자 수용 2026-11-27): (1) 앱이 첫 로그를 보내기 전 1분 안에 나간 trace 배치(많아야 30건)가 그 뒤 같은 분 안에 몰린 앱 로그(약 257건 이상)와 합쳐 한도를 넘는 경우, (2) 앱이 `logSessionEvent()` 가 아닌 경로(서버 번들 `PersoUtilServer.sessionEvent`, REST 직접 호출, 같은 세션 id 의 다른 `Session`)로 로그를 보내는 경우 |
| 열린 라이브 STF 소스 | 소스가 닫히지 않은 라이브 `processSTF` 는 오디오를 쓴 뒤 호출이 끝날 때까지 STF 가드를 켜 두므로, 그동안 보낸 `processTTSTF` 는 모두 `firstMs` 가 없다 | 수용. 값이 틀리지 않고 빠질 뿐이다 |
| DevTools 노출 | 고객이 네트워크 탭에서 내용을 볼 수 있음 | 수용. 텍스트는 보내지 않음 |
| 같은 options 로 동시 `processLLM` | 같은 options 객체를 두 호출이 동시에 쓰면 `netMs` 가 서로 바뀌거나 한쪽에서 빠질 수 있다 | 수용. 측정값 귀속만 틀리고 공개 동작은 같다. options 를 복사하지 않는 대가 |
| STF 프레임 버퍼 | 감지는 첫 오디오를 `StfStream` 에 쓴 직후 시작하지만, 100ms 미만 청크는 프레임이 찰 때까지 전송되지 않는다. 라이브 소스가 그런 청크 하나를 내고 멈추면 실제 전송 전부터 감지한다. Blob 경로도 데이터 채널 백프레셔로 프레임이 내부 큐에 머무는 동안 같은 상태가 된다 | 수용(알려진 한계). 정확히 하려면 전송 계층에 훅이 필요하다 |
| 대기 중 다른 호출의 발화 | 감지를 기다리는 노드가 있을 때 나중 호출은 측정하지 않는다. 서버가 보낸 순서대로 재생한다는 전제에서 먼저 들리는 발화는 먼저 보낸 호출의 것이다 | 수용(알려진 한계). 순서가 뒤바뀌는 서버 동작이 확인되면 재검토 |
| 앞 호출의 쉼을 무음으로 판정 | 무음 판정이 `getStats()` 한 번이라, 앞 호출이 문장 사이에서 쉬는 순간 새 ttstf, stf 가 감지를 시작하면 앞 호출이 다시 내는 소리를 자기 첫 발화로 잡아 `firstMs` 가 짧게 나온다 | 감지 시작 순간 `SPEAKING` 이거나 전송 중인 다른 `processSTF` 턴이 있으면 측정하지 않는다. 남는 틈은 아래 두 행 |
| STF 가드 해제 뒤 `stf` 응답까지 | STF 가드는 `processSTF` 가 resolve 될 때(프레임을 `send()` 에 넘긴 때) 풀리고, `SPEAKING` 은 그 뒤 서버의 `stf` 응답이 와야 켜진다. 그 사이에 시작한 호출은 STF 턴의 소리를 자기 첫 발화로 잡을 수 있다 | 수용(알려진 한계). stable Blob 실측(2026-11-27, 1·3·6·10초 클립 각 1회): resolve 때 송신 버퍼 64~206KB, 12~23ms 안에 비움, `SPEAKING` 은 resolve 뒤 36~448ms, 실제 소리는 609~668ms 뒤. 이 Blob 실측에서는 STF 노드가 아직 자기 첫 발화를 기다려 조건 (4)로 나중 호출이 측정되지 않았다(resolve 직후 보낸 `processTTSTF` 2회 모두 `firstMs` 없음, STF 노드는 정상 측정). 측정 범위: Chrome, 이 문서의 IIFE 빌드를 띄운 로컬 페이지, 사인파 WAV, `bufferedAmount`·`audioLevel` 5ms 폴링, `subscribeChatStates` 시각. 다음 턴에서는 STF 노드가 resolve 때 이미 기다리지 않으므로 틈이 남는다: 라이브 STF(보내는 중 자기 발화로 닫힘, 마지막 청크 뒤 `stf` 응답이 수 초 늦은 사례 2026-10 prod)와 그 뒤 대기열 라이브 턴, 노드가 측정에서 빠진 턴(앞 답변 `SPEAKING`, 다른 대기 노드, 탭 숨김, 대기열 뒤 Blob 턴), 30초 timeout 으로 닫힌 노드. 라이브 경로의 틈 길이는 미측정 |
| `clearBuffer()` 직후 오디오 꼬리 | await 한 `clearBuffer()` 직후에는 `SPEAKING` 이 초기화되지만 끊긴 답변의 오디오 꼬리가 아직 재생 중일 수 있어, 그 쉼에서 시작한 호출이 꼬리를 잡을 수 있다 | 수용(알려진 한계, 미측정) |
| llm 노드가 첫 `tool_call` 에서 닫힘 | 도구 핸들러 실행과 그 뒤 라운드의 LLM 시간이 llm 노드 밖, 재구성의 "단계 사이"(고객 코드 시간)로 들어간다. 서버가 넣은 RAG `tool_call`(synthetic)이 첫 chunk 면 `firstMs` 는 첫 텍스트가 아니라 그 알림까지의 시간이고, 같은 라운드의 텍스트 대기가 노드 밖으로 빠진다 | 수용(알려진 한계). 라운드별 노드는 Non-Goals. 고치려면 별도 PR |
| 30초 `timeout` 이 정상 지연도 잡음 | 큐에서 앞 턴을 기다리는 등 정상적으로 30초를 넘긴 호출도 실제 장애와 같은 `timeout` 으로 남는다 | 수용(알려진 한계). `timeout` 은 장애가 아니라 "30초 안에 첫 결과 없음"으로 읽는다 |
| 백그라운드 탭의 타이머 지연 | 백그라운드 탭에서 50ms 확인이 1초 이상으로 늘어 stf, ttstf 의 `firstMs` 가 늦게 기록된다 | 감지 시작 때 숨겨져 있거나 기다리는 동안 숨겨지면(`visibilitychange`) `firstMs` 없이 닫는다. 탭은 보이지만 메인 스레드가 바쁜 경우의 지연은 남는다(수용). 폴링 지연 임계값으로 버리는 대안은 Alternatives Weighed 참고 |
| `SPEAKING` 가드로 빠지는 측정 | 앞 답변이 끝난 뒤 (N+1)초 안의 호출과 `clearBuffer()` 가 끝나기 전(await 하지 않고) 보낸 호출은 `firstMs` 가 없다 | 수용. 가드를 서버가 알린 재생 시간만으로 좁히는 대안은 Alternatives Weighed 참고. 실측은 "측정 특성"의 `SPEAKING` 가드 행 |

## Alternatives Weighed

- **`parentId`, `rootId` 로 노드 연결:** SDK 는 고객이 따로 부른 호출 사이의 인과를 알 수 없어 어떤 규칙으로도 정확도를 보장할 수 없다.
- **반환 결과 비교로 연결 (문자열, `WeakMap`, 스트리밍 청크):** 고객이 결과를 가공하면 빠지고, 고객사 LLM 구간은 이을 수 없으며, 결과를 기억하는 로직이 늘어난다.
- **SDK 에서 순서로 부모 추정 (최근 노드, FIFO, 타입별 큐):** 같은 추정을 SDK 에 고정하면 규칙을 바꿀 때 SDK 를 다시 배포해야 한다. 백오피스에서 하면 언제든 바꿀 수 있다.
- **고객이 id 를 넘기는 공개 API:** 공개 API 변경과 고객 고지가 필요하다.
- **`LlmProcessor` 에 노드를 인자로 넘김:** `LlmProcessor` 는 공개 export 라 생성자나 메서드 인자를 늘리면 공개 API 가 바뀐다. 그래서 `processLLM` 이 받은 options 객체에 trace 모듈 내부 `WeakMap` 으로 노드를 매달고, `LlmProcessor` 는 그 연결을 꺼내 쓴다("netMs 측정").
- **흐름 전체를 모아 끝날 때 한 번에 기록:** 흐름이 끝나지 않아도 노드가 남아야 한다.
- **응답 완료 시각(`doneMs`):** 스트리밍 TTS 의 소비 중단, LLM 도구 라운드, 바지인 등 끝의 정의가 경우마다 달라진다.
- **같은 ms 충돌 시 timestamp 에 1을 더하는 id:** 시각 정보가 손상된다.
- **네트워크 송수신 시각만으로 `firstMs`:** SDK 내부 시간이 빠진다.
- **고객이 결과를 꺼내 간 시각을 끝으로:** 고객 코드 시간이 섞인다.
- **서버가 알린 재생 시간만으로 재생 중 가드 좁히기:** `SPEAKING` 의 여유 시간(첫 응답 2초, 이어지는 응답 1초)을 빼면 빠지는 측정이 줄지만, ttstf 는 `SPEAKING` 이 실제 발화보다 약 0.75초 일찍 켜지는 오프셋이 있어 다시 틀린 값이 생길 수 있다. 값이 틀리는 것보다 빠지는 것을 택했다.
- **폴링이 예정보다 늦게 돌면 버림(폴링 지연 임계값):** 숨김 탭 대신 실제 지연으로 가르는 방식이지만, 몇 ms 를 넘으면 버릴지 정할 근거가 없다. 숨김 탭 가드(`visibilitychange`)를 쓴다.
- **`ChatState.SPEAKING` 으로 첫 발화 판단:** 경로에 따라 실제 발화보다 이르거나(ttstf, 약 0.75초) 늦게(스트리밍 STF, 수 초 이상) 전환된다.
- **소스 `timestamp` 로 첫 발화 시각 계산:** 기준 시계가 `performance.now()` 와 같은지 브라우저마다 확인해야 하고, 가장 최근 프레임 시각이라 확인 간격 오차도 그대로 남는다.
- **이전 발화 뒤 다음 무음 -> 소리 전환을 기다려 배정:** 문장 안 쉼을 오판하지 않으려면 최소 무음 시간 실측과 상태 처리가 더 필요하다.
- **AudioContext + AnalyserNode 로 첫 발화 감지:** autoplay 정책, iOS 오디오 세션 부작용, jsdom 에서 테스트할 수 없는 문제가 있다.
- **ttstf 를 stf type 으로 기록:** 클라이언트 오디오가 없고 서버 TTS 시간이 포함되어 stf 와 같은 분포로 비교할 수 없다.
- **실시간 STT 계측:** 발화 경계를 SDK 가 판단해야 하고 마이크 임계값 실측이 따로 필요해 이번 범위에서 뺐다.
- **`processChat`, `processCustomChat` 계측:** 폐기 예정이거나 내부 경로만 쓰는 API 다.
- **LLM 도구 라운드별 노드:** 라운드 루프가 `LlmProcessor` 내부에 있어 계측이 깊어지고, 백오피스가 새 턴과 라운드를 구분해야 한다.
- **페이지를 닫을 때 `keepalive` 전송:** 자체 `fetch`, 종료 훅 세 곳, `pagehide`/bfcache 처리, 64KB 본문 제한, 세션 종료 지연이 따라온다. 얻는 것은 페이지를 닫을 때 마지막 전송 이후 닫힌 노드(최소 2초, 최대 30초치)뿐이다. `sendBeacon` 도 같은 이유로 쓰지 않는다. (Session 이 닫힐 때의 전송은 페이지가 살아 있으므로 이 비용 없이 일반 전송 경로로 한다. 전송 절의 "보내는 시점" 참고.)
- **노드가 닫힐 때마다 즉시 전송:** 페이지를 닫을 때의 손실까지 줄지만 요청 수가 턴당 노드 수만큼 늘어난다. Session 이 닫힐 때 남은 노드를 보내는 것으로 일반 종료 경로의 손실은 이미 없앴다.
- **trace 모듈 자체 `fetch`:** 엔드포인트 정의가 두 곳이 되고, `PersoUtil.sessionEvent` 를 spy 하는 기존 테스트가 로그 요청을 검증하지 못한다.
- **봉투에 SDK 버전, 스키마 버전, 배치 번호:** SDK 버전은 `client_info` 로 조인하고, 배치 순서는 노드 seq 로 충분하다.
- **오류 코드 원문이나 화이트리스트 매핑:** 서버 문자열이 섞일 수 있고 SDK 가 분류 체계를 관리해야 한다. 지연 분석에는 세 값이면 된다.
- **노드 수, 바이트 상한과 연속 실패 차단:** 30초 timeout 과 전송 시 버퍼 비우기로 버퍼가 자라지 않는다.
- **5초 고정 타이머 전송:** 노드가 없을 때도 요청이 생기고 기존 SESSION_LOG 횟수 테스트를 깬다.
- **계측 예외 퓨즈(첫 예외에서 tracer 정지):** 예외 격리 경로가 하나 더 생긴다. 격리 테스트로 충분하다.
- **WS 연결 대기 별도 노드:** `firstMs - netMs` 로 드러난다.
- **고객 고지:** 하지 않는다. 새 식별자나 텍스트를 보내지 않고, 기존 `client_info` 와 같은 `SESSION_LOG` 채널을 쓰며, 내부 진단에만 쓴다.

## Key Decisions

1. 노드 스키마 `{ id, type, firstMs?, netMs?, error? }`, `error` 는 `'cancelled' | 'timeout' | 'error'`
2. id 는 `<노드 시작 epoch ms>_<seq>`, seq 는 Session 마다 1부터, 노드 시작 순서
3. 노드 생성은 공개 메서드 경로, 첫 결과 표시는 결과를 만드는 내부 지점
4. llm 은 `processLLM` 호출당 노드 하나, 첫 pull 에서 시작
5. `netMs` 는 WS 요청만, `SessionSocket` 관찰 훅과 `span.bind(driver.id)`, 같은 요청 id 첫 프레임까지
6. 첫 발화는 오디오가 나간 순간부터 감지하고, 그때 "말하고 있지 않고(레벨 무음, `SPEAKING` 아님, 전송 중인 다른 STF 턴 없음. STF 가드는 `processSTF` resolve 때 풀리고 `stf` 응답까지 틈은 "위험"), 탭이 보이고(기다리는 동안 숨겨지면 측정 안 함), 다른 대기 노드가 없을" 때만, 폴링 시점 `performance.now()`
7. 노드는 첫 결과, 오류, 취소, 측정 불가, 30초 timeout 으로 닫히고, Session 종료 시 열린 노드는 버림
8. `clearBuffer()` 는 tts, stf, ttstf 만 취소
9. 전송은 `{ type: 'pipeline_latency', nodes }` 를 `PersoUtil.sessionEvent` 로, 마지막 닫힘 후 2초 또는 첫 노드 후 30초, 실패 버림. Session 이 닫힐 때 남은 닫힌 노드를 한 번 보내고, 페이지를 닫을 때는 보내지 않음(마지막 전송 이후 최소 2초, 최대 30초치 손실 수용). 같은 Session 에서 앱이 `logSessionEvent()` 를 부르면 이후 보내지 않음
10. 파이프라인은 백오피스가 추정. 규범은 "단계 기여는 첫 결과 시각 차이"

## 측정 특성

통과·실패를 가르는 허용 오차는 두지 않는다. 정확도 요구사항이 없어 어떤 숫자도 근거가 없고, 백오피스에 필요한 것은 값의 성질이다. prod 실측(2026-11-25)으로 확인한 성질은 다음과 같다.

| 값 | 특성 | 근거 |
|---|---|---|
| 첫 발화 `firstMs` (stf, ttstf) | 실제 발화보다 **늦게** 기록된다. 늦는 정도는 0 부터 `audioLevel` 갱신 주기(약 100ms) + 확인 간격(50ms) + `getStats()` 응답 시간(Chrome 캐시 포함)까지로 보며(상한 쪽 근사), 정해진 상한은 없다. 실측 4건은 21~75ms 였다. 시작 때 또는 대기 중 숨겨진 탭의 노드와 앞 발화 재생 중에 시작한 노드는 측정하지 않는다("위험") | Chrome 에서 디코딩된 수신 오디오(약 5ms 샘플링)와 대조한 4건뿐: 21·46·61·75ms (평균 51). 다른 브라우저는 측정하지 않았다 |
| `SPEAKING` 가드로 빠지는 측정 | 3문장 답변(문장마다 `processTTSTF`)의 소리가 끝난 뒤 0.5·1.5·3초에 보낸 다음 턴은 첫 문장 `firstMs` 가 없었고, 5초 뒤 턴은 측정됐다(1486ms). 이 실측에서는 답변 뒤 3초 안에 이어진 턴의 첫 발화 측정이 모두 빠졌다 | stable 1세션 2026-11-26, 각 지연 1회. 가드가 없던 #116 에서는 이 턴들이 측정됐다 |
| `netMs` (stt, llm, tts) | 원시 WebSocket 프레임 시각과 같다 | 원시 송수신 시각과 대조: tts 344ms, llm 972ms 모두 차이 0ms |

- 백오피스는 첫 발화 값으로 약 150ms 보다 작은 차이를 비교하지 않는다. 이 값은 위 상한 쪽 근사에서 `getStats()` 응답 시간을 뺀 보수적인 기준이다. 늦는 방향은 일정하지만 크기는 이 실측에서도 21~75ms 로 흩어졌으므로, 추이는 같은 브라우저끼리 비교한다.
- **감지 오류 판단:** 첫 발화가 녹음보다 앞서거나 초 단위로 어긋나면 감지 로직 버그로 본다. 예외는 "위험"에 남긴 틈("STF 가드 해제 뒤 `stf` 응답까지", "`clearBuffer()` 직후 오디오 꼬리", 메인 스레드 지연)이다. 실측 4건은 모두 자기 발화를 잡았다.

## 남은 확인

| 항목 | 담당 | 결과에 따라 바뀌는 것 |
|---|---|---|
| WebRTC 세션에도 idle 스케줄러가 적용되는지, prod 설정 값 | 서버 담당자 | 없음. 적용됐다면 이벤트 없는 WebRTC 세션이 이미 10초 뒤 끊겼을 것이므로 적용되지 않는 것으로 본다("서버 확인 결과"의 idle 판정 영향). 기록만 |

완료된 확인: `event/create` 분당 한도의 집계 단위(세션 전체, 이벤트 종류 무관, stable 실측 2026-11-27), Blob STF 의 가드 해제 뒤 구간(위험 표, stable 실측 2026-11-27. 라이브 STF 의 같은 구간과 `clearBuffer()` 꼬리는 미측정), `audioLevel` 지원과 무음 레벨(stable 실측, 임계값 0.01, `getStats()` 기반), 첫 발화와 `netMs` 의 prod 실측(위 측정 특성), `pipeline_latency` 를 읽어 재구성하는 뷰어 `apps/console`(PR #122, 한계는 "백오피스 재구성" 절).

## Detailed Implementation Plan

새 동작은 TDD(실패 테스트 먼저)로 진행한다. 이미 동작하는 경로를 고정하는 회귀 테스트는 처음부터 통과할 수 있다. 모든 단계는 `pnpm build:sdk`, `pnpm test` 를 통과해야 한다. 경로는 `packages/perso-interactive-sdk/src/` 기준이다.

D1~D3 은 #116 에서 시작해 이후 PR(#123 등)의 변경까지 누적한 계획이라, 표의 설명에는 #116 이후 추가된 동작(`releaseSpan`, 앱 로그 세션 전송 생략 등)도 들어 있다. "생성"은 그 파일을 처음 만든 단계를 뜻하고, PR 별 변경분은 각 PR 본문에서 구분한다.

### 기존 테스트 영향

trace 전송도 `PersoUtil.sessionEvent` 를 쓰므로, 노드가 생기고 fake timer 가 2초 이상 흐르는 기존 테스트와, 노드가 닫힌 뒤 `stopSession()` 하는 기존 테스트에서 `SESSION_LOG` 호출이 늘 수 있다. 각 단계에서 `pnpm test` 를 돌려 깨지는 단언을 찾고, `detail` 의 `type` 이 `client_info` 인 호출만 세도록 단언을 고친다. 테스트 전용 플래그로 trace 를 끄는 방식은 쓰지 않는다.

### D1: trace 코어와 전송

| 동작 | 경로 |
|---|---|
| 생성 | `client/trace/tracer.ts` (`Tracer` 클래스: `begin()` 이 seq 와 30초 timeout 을 가진 span 을 돌려주고, span 은 `first`, `fail`, `skip`, `bind` 를 가진다. `cancelOpen(types)`, `markSent`/`markFrame`, `stop()`, 버퍼와 전송 타이머, 예외 격리. 모듈 함수: options 연결용 `attachSpan`/`takeSpan`, 아직 자기 노드일 때만 연결을 지우는 `releaseSpan`) |
| 수정 | `client/session.ts` (Session 마다 tracer 생성, `clearBuffer()` 의 `cancelOpen`, `close()` 에서 남은 닫힌 노드 전송 후 정지, `logSessionEvent()` 를 부른 세션은 전송 생략) |
| 생성 | `__tests__/unit/trace.unit.test.ts` |

`__tests__/unit/trace.unit.test.ts` 가 확인하는 동작:

- seq 와 id 시각 순서, 빈 필드 생략, `first`/`fail`/`skip` 으로 닫힌 노드의 필드, 닫힌 뒤 호출 무시
- 전송 타이머: 마지막 닫힘 후 2초, 계속 닫혀도 첫 노드 후 30초, 닫힌 노드가 없으면 보내지 않음, 30초 열린 노드의 `timeout`
- 예외 격리: 전송 reject 뒤 다음 배치 정상, 전송이나 시계가 throw 해도 호출자에게 전파되지 않음, lifetime 타이머를 걸 수 없으면 노드를 남기지 않음
- `cancelOpen` 은 지정한 타입의 열린 노드만 취소, `netMs` 는 bind 된 요청의 송신부터 첫 프레임까지, bind 되지 않은 id 와 송신 전 프레임은 무시, 노드가 닫히면 바인딩 제거
- `stop()` 은 버퍼에 남은 노드를 한 번 보내고 그 뒤로 보내지 않음, 버퍼가 비면 보내지 않음
- Session 연결: `SESSION_LOG` 로 `PersoUtil.sessionEvent` 호출, `clearBuffer()` 는 tts, stf, ttstf 만 취소, `stopSession()` 때 마지막 노드 전송
- `attachSpan` 은 객체가 아닌 options 를 무시, `takeSpan` 으로 꺼낸 뒤에는 연결이 남지 않음, `releaseSpan` 은 자기 노드만 지우고 나중 호출의 연결은 남김

heartbeat 실패로 닫히는 경로의 마지막 전송은 `stopSession()` 과 같은 `close()` 를 지나지만 따로 테스트하지 않는다.

### D2: stt, llm, tts 와 netMs

| 동작 | 경로 |
|---|---|
| 수정 | `client/session-socket.ts` (내부 관찰 훅 옵션) |
| 수정 | `client/session.ts` (`stopProcessSTT`, `processLLM` generator 래핑(시작 때 `attachSpan`, 끝날 때 `finally` 에서 `releaseSpan`), `processTTS`, `processStreamingTTS`, 드라이버 생성 지점의 `bind`) |
| 수정 | `client/llm.ts` (`takeSpan(options)` 로 노드를 꺼내 첫 `LlmWsStream` 의 id 를 bind. 연결과 해제 규칙은 "netMs 측정" 절. 공개 타입 변경 없음. options 는 복사하지 않고 그대로 넘긴다. 복사하면 getter 동작이 바뀐다) |
| 생성 | `__tests__/unit/trace-session.unit.test.ts` (`fakeWebSocket.ts` 재사용) |

`__tests__/unit/trace-session.unit.test.ts` 가 확인하는 동작:

- `SessionSocket` 관찰 훅: 송신과 첫 프레임에서 요청 id 를 알림, 훅이 throw 해도 전송이 계속됨
- tts: `processTTS()` 의 `firstMs`, `netMs`(파일 음성 포함), 합성 실패의 `error`, 바지인의 `cancelled`. `processStreamingTTS()` 는 첫 청크가 큐에 들어갈 때 닫힘, 소비자 cancel 과 바지인 중 실패는 `cancelled`, 서버 거절은 `error`
- stt: `stopProcessSTT()` 의 `firstMs`, `netMs`, 실패의 `error`. stf: 디코딩 실패의 `error`
- llm: 첫 pull 에서 시작, pull 전 `return()` 이면 노드 없음, 첫 chunk 전 abort 는 `cancelled`, 첫 chunk 가 `error` 면 `error`, 도구 호출 라운드가 있어도 노드 하나, `throw()`/`return()` 과 options getter 가 그대로 동작, 빈 메시지나 이미 abort 된 `signal` 로 끝나거나 소켓이 열리지 않아도 options 연결이 남지 않음
- `processChat`, `transcribeAudio` 는 노드를 만들지 않음
- 앱이 `logSessionEvent()` 를 부른 뒤로는 종료 시와 2초 타이머 전송 모두 배치를 보내지 않음(앱 로그가 reject 돼도 유지)

### D3: stf, ttstf 첫 발화

| 동작 | 경로 |
|---|---|
| 생성 | `client/trace/speech-onset.ts` (`getStats()` 수신 오디오 레벨, 50ms 확인, 임계값 상수, 재생 중 판정 콜백, 숨김 탭(`visibilitychange`) 가드, `watch()` 예외 격리) |
| 수정 | `client/session.ts` (`processSTF`, `processTTSTF` 의 `begin`, 재생 중 판정 `SPEAKING` 활성 또는 `stfTurnsSending > 0` 전달, 첫 오디오 쓰기 시점에 `watch(span)` 뒤 `stfTurnsSending` +1(순서를 바꾸면 모든 stf 노드가 자기 가드에 걸린다), 오디오를 쓴 턴만 `finally` 에서 -1) |
| 수정 | `client/trace/tracer.ts` (span 에 `isOpen()` 추가) |
| 생성 | `__tests__/unit/speech-onset.unit.test.ts` (가짜 `pc.getStats()` 는 테스트 안에서 `FakePerso` 인스턴스에 붙인다. 공용 mock 은 바꾸지 않아 기존 테스트에 영향이 없다) |

`__tests__/unit/speech-onset.unit.test.ts` 가 확인하는 동작:

- `SpeechOnsetDetector`: 처음 소리를 들은 확인 시각으로 닫힘, 시작 때 이미 말하고 있거나 다른 노드가 대기 중이거나 레벨을 읽을 수 없으면 `firstMs` 없이 닫힘, 대기 노드가 없거나 취소되면 확인 중지, 이전 읽기가 끝나기 전 다음 읽기를 시작하지 않음, 다음 확인을 예약할 수 없으면 `firstMs` 없이 닫힘, 앞 발화가 재생 중(쉼 포함)이면 측정 안 함, 탭이 숨겨진 채 시작하거나 기다리는 동안 숨겨지면 `firstMs` 없이 닫힘, 탭이 계속 보이면 측정함, 재생이 끝나면 다시 측정함(감지기 단위), 가드 판정이 throw 해도 예외를 넘기지 않고 `firstMs` 없이 닫힘, 다른 곳에서 닫힌 노드는 다음 확인 때 리스너를 뗌
- `audioLevelReader`: `inbound-rtp` audio 통계에서 레벨을 읽음, 연결이나 `audioLevel` 이 없으면 `null`, 수신 오디오 통계가 아직 없으면 무음(0)
- Session: `processTTSTF`, `processSTF` 가 발화 시작까지 시간을 잼, 연결 없음이나 보낼 것 없음은 `firstMs` 없이 닫힘, `ttstf` 프레임 전송 실패는 `error`, 오디오 없이 끝난 소스는 감지 없이 닫힘, 앞 답변이 `SPEAKING` 인 동안이나 라이브 `processSTF` 가 전송 중일 때 보낸 `processTTSTF` 는 측정 안 함, `processSTF` 턴이 끝난 뒤와 앞 답변의 `SPEAKING` 이 풀린 뒤에는 `processTTSTF` 를 다시 잼, 오디오를 보낸 STF 턴 바로 뒤 대기열에서 나온 Blob `processSTF` 는 측정 안 함(실제로 오디오를 보냈는지도 확인)하고 같은 위치의 라이브 `processSTF` 는 측정함, 감지 시작 중 예외가 나도 `processTTSTF`, `processSTF` 는 그대로 동작, 아직 오디오를 내지 않은 라이브 소스가 있으면 나중 `processTTSTF` 가 발화를 잼

머지 조건: 무음 레벨을 실측해 임계값 상수를 정한다. 충족: stage 는 아바타 오디오가 무음이라 stable 에서 `getStats()` 의 무음·발화 레벨을 실측하고 `SPEECH_LEVEL_THRESHOLD` 를 0.01 로 정했다("남은 확인"의 완료 목록). 같은 stable 세션의 `processTTSTF` 두 번 실측(호출부터 실제 음성까지 1.70초·1.46초, `SPEAKING` 은 이보다 약 0.75초 이름)은 임계값이 아니라 `SPEAKING` 오프셋의 근거이며, Alternatives Weighed 의 재생 중 가드 대안에서 쓴다. 첫 발화 지연의 성질은 "측정 특성"의 prod 실측이 근거다.
