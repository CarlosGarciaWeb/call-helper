# Call Helper

Live help in interviews, demos and presentations, with your own local or cloud
AI. Free. See [PLAN.md](PLAN.md) for what it will be.

**Status: Phase 0.** This folder holds a test bench (the "lab"), not the
product yet.

## Run the lab

1. Open `chrome://extensions`, turn on **Developer mode**, click **Load
   unpacked**, and pick this folder.
2. Click the Call Helper icon. The lab opens in a new tab.
3. Work through the cards:
   - **Transcription settings:** if on-device speech says `downloadable`,
     press Download.
   - **1 · Me:** start the mic and talk. Watch turns appear when you pause,
     and the transcript.
   - **2 · Them:** open a call (or a YouTube interview) in another tab.
     - Try **A · Share a tab…**.
     - Then go to that tab, click the Call Helper icon, and try
       **B · Capture this tab**.
     - Check that you still hear it, and stay silent with Transcribe on to see
       whether *their* words are transcribed.
   - **3 · Background:** stop 1 and 2, then start both in the hidden
     background page. Switch to the call tab for a minute and come back.
   - **4 · AI:** connect to Ollama (here or on another computer; the setup is
     in the card), pick a model, and run **Quick test** then **Call-sized
     test**. Try more than one model if you have them.
4. Press **Copy report** and paste it back.

The report holds settings, timings, errors and word counts, never the words
spoken.
