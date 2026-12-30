<p align="center">
  <img src="public/icon.svg" width="56" height="56" alt="">
</p>
<h1 align="center">DialPrep</h1>
<p align="center">
  Practice technical interviews over the phone, with questions about your own projects.
</p>
<p align="center">
  <a href="#try-it-locally">Quick start</a> &nbsp;·&nbsp;
  <a href="#connect-a-phone-number">Phone setup</a> &nbsp;·&nbsp;
  <a href="#verify-the-setup">Tests</a> &nbsp;·&nbsp;
  <a href="LICENSE">MIT</a>
</p>

<p align="center">
  <img src="docs/dialprep.gif" width="960" alt="DialPrep pairs a phone call with a browser, asks about duplicate payments, follows up on a race condition and returns practice notes.">
  <br>
  <sub>Browser recording with simulated call events and model responses.</sub>
</p>

### Take a practice call

1. **Choose a role** and 3, 5 or 8 questions. Add a GitHub username to bring in topics, languages and descriptions from up to six recent public projects.
2. **Dial in** and enter the six-digit code. Speak naturally, interrupt, or say “repeat.” Each answer guides the next question.
3. **Get feedback** on what worked, what to improve and what to practice next. Stay on the line to hear it or save the transcript and notes in your browser.

**Phone only?** Dial the configured number and press `0#` at the consent prompt for a three-question backend round. During practice, say “end the interview” or press `#` to finish early.

### Try it locally

Use Node.js 24.12 or later.

```sh
git clone https://github.com/sundaram2021/dialprep.git
cd dialprep
npm ci
npm start
```

Open [localhost:3000](http://localhost:3000). Without credentials, you can play a scripted sample for backend, frontend or platform engineering. Preview mode makes no phone calls.

### Connect a phone number

[Twilio ConversationRelay](https://www.twilio.com/docs/voice/conversationrelay/onboarding) handles speech recognition, playback and interruptions. DialPrep exchanges text with Twilio over a secure WebSocket and streams questions from the [OpenAI Responses API](https://developers.openai.com/api/docs/guides/streaming-responses).

<details>
<summary><strong>Set up the server and incoming webhook</strong></summary>

1. Run one always-on Node.js instance with public HTTPS and WebSocket upgrades enabled. Use `npm ci --omit=dev` and `npm start`. The app listens on `PORT` or `3000`.
2. Enable ConversationRelay on an upgraded Twilio account and accept its AI terms. Add these settings to your host’s secret manager or a local, ignored `.env` file.
3. In the Twilio number’s **Voice configuration**, set **A call comes in** to **Webhook** with **HTTP POST** at `https://your-domain.example/twilio/incoming`. Restart the app after configuration changes.

| Setting | Value |
| --- | --- |
| `PUBLIC_URL` | Your HTTPS origin without a trailing slash |
| `TWILIO_ACCOUNT_SID` | Account that owns the number |
| `TWILIO_AUTH_TOKEN` | That account’s auth token for validating Twilio signatures |
| `TWILIO_PHONE_NUMBER` | Voice number in E.164 format, including the country code |
| `OPENAI_API_KEY` | Server-side API key with access to the configured model |

</details>

<details>
<summary><strong>Callbacks and optional settings</strong></summary>

Set both `ALLOWED_NUMBERS` (comma-separated E.164 destinations) and `CALL_ACCESS_CODE` (a random secret of at least 12 characters) to enable **Call me**. Only approve numbers you control or have permission to call. Confirm on the web and press 1 on the call. Allow one minute between callbacks to the same number.

`OPENAI_MODEL` defaults to `gpt-5.4-mini`. Choose a model that supports streaming and structured output. `GITHUB_TOKEN` is optional for higher public API limits.

</details>

### Verify the setup

Run `npm run doctor` on the configured host to check the public endpoint, Twilio routing and model access. It makes no calls. Then dial in, interrupt a question and finish with `#` to check audio and feedback.

<details>
<summary><strong>Run the automated tests</strong></summary>

```sh
npm ci
npm run check
npm test
npx playwright-core install chromium
npm run test:browser
```

Set `CHROMIUM_PATH` to use an existing browser. Tests use local provider fixtures, including signed webhooks and a real WebSocket connection.

</details>

### Privacy and limits

Twilio processes speech after consent. OpenAI receives text. DialPrep stores no audio. Keep your code private because the setup browser can read the transcript. In-memory sessions disappear on restart or about 15 minutes after a call. Providers have their own retention policies.

Practice lasts up to 12 minutes. Anyone who knows the number can dial in, so monitor provider usage and costs before sharing it publicly.
