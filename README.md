# Call Helper

Live help in interviews, demos, podcasts and presentations, with your own
local or cloud AI. Free and open source (MIT). It lives in Chrome's side panel. See
[PLAN.md](PLAN.md) for where it's going.

**Status: Phase 1 done, most of Phase 2 and the Demo Training
connection built.** Built:
- playbooks;
- sessions that listen to your mic and the call tab;
- cards, answers and checks:
  - matching cards shown instantly;
  - AI answers on request;
  - must-cover items that tick themselves;
- a session record you can export.

## Install

Open `chrome://extensions`, turn on **Developer mode**, click **Load
unpacked**, and pick this folder. After changing files, press the reload
arrow on the extension's card.

## First-time setup (5 minutes)

1. **Click the Call Helper icon.** The side panel opens.
2. **Allow the microphone.** The start card shows a link for it. Allow it in
   the tab that opens, then close that tab.
3. **⚙ Settings:**
   - **Transcription:** pick your language. If it says `downloadable`, press
     Download (about 60 MB, once).
   - **AI** (optional): pick Ollama and enter its address. If Ollama is on
     another computer, the setup steps are under the address field. Press
     Load models, pick one, then press Save and test.
     - Choose **Small** model size for models up to about 8B.

## Test it: a podcast interview

You need two Chrome tabs. One is the "call": a real call, or a YouTube video
of a podcast interview standing in for the guest.

1. **Make a playbook.** In the side panel: **New playbook** → *Podcast
   interview (host)*.
   - Write a goal.
   - Look over the must-cover questions.
   - Under **Cards**, open "Paste notes and split them into cards" and paste
     the guest's bio and a few facts. Blank lines separate cards.
   - Press ‹ to go back.
2. **Pick up their audio.** Go to the call (or YouTube) tab and click the Call
   Helper icon. Back in the panel, "Their audio" now shows that tab with ★.
3. **Start.** Tick "Everyone… knows it is being transcribed" and press
   **Start**.
4. **During the interview:**
   - **Turns:** your words and theirs appear in Transcript, one turn per
     pause.
   - **Their questions:** when they ask something, matching cards appear at
     the top.
   - **Getting help:** press **Alt+Shift+A**, or type a question and press
     Enter. The AI's suggestion streams in.
   - **Must-cover questions:** they tick themselves when you ask them. "Next:"
     shows what's still open.
   - **Agenda:** **Alt+Shift+N** moves to the next part. **Alt+Shift+M**
     marks a moment.
   - **Closing the panel** doesn't stop the session; reopen it to pick up
     where you were.
5. **Stop.** Press **Stop** twice. The record opens: coverage, the questions
   they asked, the AI's help, and the transcript by part. Export it as
   Markdown or JSON.

**Without a playbook:** choose "No playbook (just listen)". It still records,
transcribes and answers questions, from general knowledge.

**Things to check and report back:**
- Does *their* side get words in the transcript, or only times? This depends
  on your Chrome. If the panel says it stopped transcribing the call, Chrome
  was transcribing your mic instead.
- How long do AI answers take with your model? The time shows under each
  answer.
- Do you still hear the call normally while it's captured?

## With Demo Training

If Demo Training is installed in the same Chrome, its tours appear in the Playbook list as
"Demo Training · <tour>". Each step becomes a section, and its text becomes a card for
search and for the AI. Lines flagged in the tour ("DO NOT RUSH", "SAY THIS EARLY", "MUST
ASK"…) become reminders. Press Next or Back in Demo Training and Call Helper moves to the
same section. If a tour is already playing when you open Call Helper, it's picked for you.

Checklist lines in a step's notes (`[ ] Ask about their current tool`) become
must-cover items, kept in step both ways: tick the box in Demo Training and
it's covered here; say it (or tick it here) and the box ticks there.

The two extensions talk directly inside Chrome (`chrome.runtime.sendMessage` with each
other's ID); nothing goes to a server. Everything about how they talk (both IDs,
the messages, the snapshot Demo Training sends, the actions it accepts) is in
`shared/bridge.js`, the same file in both extensions (MIT, so it can sit in both).
After changing it, copy it to the other extension and run
`node tools/check-bridge.mjs`. Without Demo Training, Call Helper works as before.

**Inside Demo Training's panel.** Chrome shows one side panel at a time, so
Demo Training shows Call Helper in a strip at the bottom of its own panel.
Closed, the strip is one glance: the clock, the part you're in, the latest
help, Ask, ★, and what's next to cover. Open (click the bar, or Start a
session…), it's this whole panel. It's this extension's own page
(`sidepanel/panel.html?embed=dt`) running as Call Helper, with the same
sessions, settings and AI; Demo Training only gives it room. The manifest's
`web_accessible_resources` lets only Demo Training's ID show it. Demo
Training can switch the strip off in its Settings.

To rehearse it, import any tour into Demo Training, add a few `[ ]` lines to its
notes, play it, and start a Call Helper session on it.

## Phase 0 lab

The test bench used to check each piece is still under ⚙ Settings →
Developer → Open the Phase 0 lab.

## Privacy

There's no server. Everything is stored in this browser: playbooks and
settings in extension storage, sessions in IndexedDB. Audio is never stored.
Transcription runs on this computer unless you turn that off in Settings.
Your AI gets a short request only when you ask for help, or when you turn on
"Ask the AI as soon as they finish a question". The request goes straight to
the model or provider you chose.

## License

[MIT](LICENSE): free to use, change and share, including with any AI model or
subscription you connect. Demo Training is a separate extension under its own
license; nothing here depends on it.
