import { WebSocketServer, WebSocket } from 'ws';
import { z } from 'zod';
import type { Server } from 'node:http';
import { type Sessions, validSignature } from './calls.ts';
import type { Config } from './config.ts';
import type { Session } from './session.ts';

const incoming = z.discriminatedUnion('type', [
  z.object({ type: z.literal('setup'), callSid: z.string(), accountSid: z.string() }),
  z.object({ type: z.literal('prompt'), voicePrompt: z.string(), last: z.boolean() }),
  z.object({ type: z.literal('interrupt'), utteranceUntilInterrupt: z.string().default('') }),
  z.object({ type: z.literal('dtmf'), digit: z.string() }),
  z.object({ type: z.literal('error') }),
]);

function relay(ws: WebSocket, s: Session, c: Config) {
  let bound = false;
  const deadline = setTimeout(() => ws.close(1008, 'Expected setup'), 8000).unref();
  ws.on('error', () => ws.terminate());
  ws.on('close', () => {
    clearTimeout(deadline);
    if (bound && !s.ended) void s.finish();
  });
  ws.on('message', (data) => {
    let parsed;
    try {
      parsed = incoming.safeParse(JSON.parse(data.toString()));
    } catch {
      ws.close(1007);
      return;
    }
    if (!parsed.success) return;
    const event = parsed.data;
    if (event.type === 'setup') {
      if (
        bound ||
        s.phase !== 'ringing' ||
        s.sid !== event.callSid ||
        event.accountSid !== c.TWILIO_ACCOUNT_SID
      ) {
        ws.close(1008);
        return;
      }
      clearTimeout(deadline);
      bound = true;
      void s.connect((frame) => {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(frame));
      });
      return;
    }
    if (!bound || s.ended) return;
    switch (event.type) {
      case 'prompt':
        if (event.last) void s.answer(event.voicePrompt);
        break;
      case 'interrupt':
        s.interrupt(event.utteranceUntilInterrupt);
        break;
      case 'dtmf':
        if (event.digit === '#') void s.finish();
        break;
      case 'error':
        s.fail('Voice service interrupted. Please start another round.');
        break;
    }
  });
}

export function attachRelay(server: Server, c: Config, sessions: Sessions) {
  const sockets = new WebSocketServer({
    noServer: true,
    maxPayload: 32768,
    perMessageDeflate: false,
  });
  server.on('upgrade', (req, socket, head) => {
    const path = req.url ?? '';
    const key = /^\/twilio\/relay\/([a-f0-9]{48})$/.exec(path)?.[1];
    const s = key ? sessions.byKey(key) : undefined;
    const signature = req.headers['x-twilio-signature'];
    if (
      !s ||
      s.phase !== 'ringing' ||
      !s.sid ||
      typeof signature !== 'string' ||
      !validSignature(c, path, signature)
    ) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    sockets.handleUpgrade(req, socket, head, (ws) => relay(ws, s, c));
  });
  return sockets;
}
