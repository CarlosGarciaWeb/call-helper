# Call Helper — plan

_Started 2026-12-16._

## What it is

A free Chrome extension that sits with you in interviews, demos,
presentations and calls. It:

- **answers** questions the other side asks, from what you prepared;
- **reminds** you of what you meant to ask or show and haven't yet;
- **refocuses** you when the conversation drifts from your goal;
- **records** the session as a written record you can keep and export.

It works on its own first. Later it fits
[Demo Training](../demo_builder) as a gear: the two extensions exchange JSON
messages inside Chrome, with no server.

## Principles

- **The AI is never always on.** It runs at trigger points, one request at a
  time.
- **Useful without AI.** A keyword search over your cards shows the best match
  instantly. The AI's answer replaces it when it's ready, so a slow local model
  still gives you something right away.
- **Small models first.** Context is cut into small cards, and every request
  has a token budget sized to the model. Ask the model to choose rather than
  write ("which card answers this?"). Keep replies to 40 words or fewer, in a
  fixed JSON shape.
- **Your data stays in your browser.** No backend. Audio is not stored by
  default. A consent reminder shows when a session starts, because recording
  the other side needs their consent in many places.

## The playbook (prepared before a session)

| Part | Demo example | Interview example |
|---|---|---|
| Goal (1 line) | "Show reporting saves her team time" | "Judge system-design depth" |
| Agenda / chapters | Intro → Reporting → Pricing | Background → Design problem → Q&A |
| Must-cover items, with priority | "Ask about current tool", "Show export" | "Ask about a failure they owned" |
| Knowledge cards | Pricing facts, objection answers | Role details, team info |

Templates per kind of session (demo, interview, presentation, discovery
call), duplicated and edited for each person.

## The four jobs, cheapest first

1. **Record** (always on, no AI)
   - A transcript split by speaker (me / them), with chapter markers,
     timestamps, the questions they asked and the questions I asked.
   - Export as Markdown or JSON.
2. **Answer** (on a trigger)
   - Trigger: they stop talking and it sounds like a question, or I press the
     hotkey.
   - The best card shows instantly; the AI's short answer follows.
3. **Coverage** (mostly no AI)
   - Must-cover items are ticked by keyword matches in what I say, or by hand.
   - When nothing else is running, the AI checks every few minutes: "Which of
     these item IDs were covered in these turns?"
   - It nudges me at a natural pause, or when time runs short with
     high-priority items still open.
4. **Refocus** (mostly no AI)
   - Cheap signals first:
     - how much each side is talking;
     - time spent in the current chapter against the plan;
     - how little the recent turns match the goal and agenda.
   - The AI is asked only when those signals look off: "on track / drifting /
     stuck, plus one-line reason".

## How it works

```
mic (me) ──┐                          ┌─> Turn{me,  t0,t1,text, chapter}
           ├─ turn detection + STT ───┤
call tab ──┘   (offscreen document)   └─> Turn{them,t0,t1,text, chapter}
                                                │
                                   trigger? ◄───┘
                                                ▼
             instant keyword search over cards → show the best card
                                                ▼
             AI queue (one request at a time, priority, streamed)
               [instructions][goal][chapter card][top cards][last turns][summary][question]
                                                ▼
             suggestion: answer · show · ask · "you haven't covered X" · refocus
```

- **Speakers:** the mic is "me" and the call tab's audio is "them", so no
  model is needed to tell them apart. Several people on the other side come
  through mixed together as "them".
  - Two ways to get the call audio: (A) Chrome's "share a tab" picker;
    (B) `tabCapture`, without a picker, after the icon is clicked on the call
    tab. B mutes the tab for you, so we play it back.
  - Browser calls only in v1 (Meet, Zoom web, Teams web). Desktop call apps
    need system audio; that's later.
- **Turns:** loudness-based voice detection on the audio thread. A turn ends
  after ~900 ms of quiet (adjustable).
- **Speech to text, in order of preference:**
  1. Chrome's Web Speech API in on-device mode (`processLocally`);
  2. a Whisper server with an OpenAI-style `/audio/transcriptions` endpoint
     (on the AI computer, or OpenAI);
  3. Whisper in the browser.

  Phase 0 decides which.
- **AI queue priorities:**

  | Priority | Job |
  |---|---|
  | P0 | Hotkey |
  | P1 | Their question |
  | P2 | Coverage or refocus check |
  | P3 | Rolling summary |

  A higher priority cancels a lower one. A newer job replaces an older one of
  the same priority.
- **AI connection:** same approach as Demo Training's `sidepanel/ai.js`. Plain
  `fetch`, the user's own key or local server, nothing in between. Ollama
  (or LM Studio) goes through its OpenAI-compatible `/v1`, the same setup as
  Demo Training's; Anthropic, OpenAI and Gemini take the user's own key. A
  warm-up call loads the model when a session starts.
- **Ollama on another computer:** a setup guide with the exact commands
  (`OLLAMA_HOST`, `OLLAMA_ORIGINS`). The extension asks permission for that
  one address only, when needed, instead of `<all_urls>`.

## Gear: Demo Training

Inside the core, these are code interfaces; between the extensions they're
JSON messages (`chrome.runtime.sendMessage(otherId, …)` /
`onMessageExternal`), with each side checking the other's ID.

| Slot | Standalone | With Demo Training |
|---|---|---|
| Context | Playbook cards, pasted docs | Tour context + one card per step |
| Chapters | Agenda + "next section" hotkey | Step changes, live |
| Actions | Suggestions are text | "Show step 7" (through its own confirm) |
| Record | Markdown / JSON export | Questions saved to step notes |

Messages: see `shared/bridge.js` (built 2026-12-16, protocol 2). Demo
Training sends a snapshot (`STATE`) on every change; Call Helper asks `PING`,
`GET_STATE`, `GET_TOUR`, and `ACTION` for the actions Demo Training lists
(so far `tickCheck`). If Demo Training doesn't answer `PING`, Call Helper
runs standalone. `tools/check-bridge.mjs` checks both sides still fit.

## Phases

| Phase | Delivers |
|---|---|
| **0: Tests** (done 2026-12-16, transcription of the call still to check in real Chrome) | The lab: mic, call audio (A and B), in a background page, on-device speech, Ollama on this or another computer with call-sized timings |
| **1: Core loop** (built 2026-12-16) | Side panel, playbook editor and templates (incl. podcast host/guest), no-playbook sessions, AI connection setup, hotkey/typed ask, live transcript, chapters by hotkey, record export. Pulled in from Phase 2: call-tab audio (no picker), coverage auto-tick, talk-ratio meter, opt-in auto-ask |
| **2: Their audio + Answer + Coverage** (mostly built; coverage nudges not yet) | Call audio as "them", automatic turn ends, question detection, coverage tracking and nudges, talk-ratio meter |
| **3: Refocus + after the session** (not started) | Drift detection, post-session summary, session history, "add these questions to the playbook" |
| **4: Demo Training gear** (built, protocol 2) | The messages above, on both sides |

## Open decisions

- Licence for this extension (MIT or GPL). Whether the shared AI connection
  code gets the same licence.
- Default trigger: hotkey only, with automatic triggering opt-in until
  question detection proves itself?
- ~~Where suggestions show while presenting with Demo Training.~~ Decided
  and built 2026-12-16: Demo Training shows this extension's own panel page
  in a strip at the bottom of its side panel (compact when closed, the full
  panel when open). Nothing is rebuilt in Demo Training.
