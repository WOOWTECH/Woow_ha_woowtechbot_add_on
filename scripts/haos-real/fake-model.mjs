// Test branch only (test/haos-real-20261228): scripted OpenAI-compatible model on the runner, reached by the add-on
// inside the HAOS VM at http://10.0.2.2:<port>/v1 (QEMU user networking maps 10.0.2.2 to the runner's loopback).
// It is a fixture, not a model: what it answers is decided by markers in the latest user message.
//   HAOS-HELLO <token>    -> replies "HAOS fake model reply: <token>"
//   HAOS-GENERATE <token> -> calls agents_generate_file (CSV with the token), then returns the tool result
//   HAOS-READ <token>     -> calls agents_document_read on the attachment of that message, then returns the result
// Anything else (titles, the server's own auxiliary requests) gets a short fixed answer.
// Every request is summarised (tool names, action; never message bodies) in FAKE_MODEL_LOG as JSON lines.
import { createServer } from 'node:http';
import { appendFileSync } from 'node:fs';

const port = Number(process.env.FAKE_MODEL_PORT || 18080);
const model = process.env.FAKE_MODEL_ID || 'haos-fixture';
const logFile = process.env.FAKE_MODEL_LOG || '/tmp/fake-model.jsonl';
const text = (content) => typeof content === 'string' ? content
  : Array.isArray(content) ? content.map(p => p?.text ?? '').join('\n') : JSON.stringify(content ?? '');
const frame = (delta, reason) => `data: ${JSON.stringify({ id: 'haos', object: 'chat.completion.chunk', model,
  choices: [{ index: 0, delta, finish_reason: reason }] })}\n\n`;
let calls = 0;

createServer(async (req, res) => {
  const note = { at: new Date().toISOString(), method: req.method, url: req.url };
  try {
    if (req.method === 'GET') {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ object: 'list', data: [{ id: model, object: 'model', owned_by: 'fixture' }] }));
      note.action = 'models';
      return;
    }
    let raw = '';
    for await (const chunk of req) { raw += chunk; if (raw.length > 8 * 1024 * 1024) throw new Error('request too large'); }
    const body = JSON.parse(raw);
    const send = (delta, reason = 'stop') => {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      res.end(frame(delta, reason) + 'data: [DONE]\n\n');
    };
    const tools = (body.tools ?? []).map(t => t.function?.name).filter(Boolean);
    note.model = body.model; note.tools = tools; note.stream = body.stream === true;
    const messages = body.messages ?? [];
    const last = messages.at(-1);
    const lastUser = text(messages.findLast(m => m.role === 'user')?.content);
    const marker = lastUser.match(/HAOS-(HELLO|GENERATE|READ) ([\w-]+)/);
    note.marker = marker ? marker[1] : null;
    if (last?.role === 'tool' && String(last.tool_call_id || '').startsWith('haos-')) {
      note.action = 'tool-result'; note.toolCallId = last.tool_call_id;
      send({ content: `TOOL RESULT ${last.tool_call_id}: ${text(last.content).slice(0, 6000)}` });
      return;
    }
    if (!marker || !tools.length) { note.action = 'plain'; send({ content: 'Noted (HAOS fixture).' }); return; }
    const [, kind, token] = marker;
    if (kind === 'HELLO') { note.action = 'hello'; send({ content: `HAOS fake model reply: ${token}` }); return; }
    if (kind === 'GENERATE') {
      if (!tools.includes('agents_generate_file')) { note.action = 'generate-missing'; send({ content: 'generate_file is not offered.' }); return; }
      const id = `haos-gen-${++calls}`;
      note.action = 'call-generate_file'; note.toolCallId = id;
      const args = { format: 'csv', name: 'haos-proof.csv', title: 'HAOS proof', text: 'HAOS proof',
        rows: [['marker', 'quantity', 'price', 'total'], [token, '23', '31', '713']] };
      send({ tool_calls: [{ index: 0, id, type: 'function', function: { name: 'agents_generate_file', arguments: JSON.stringify(args) } }] }, 'tool_calls');
      return;
    }
    // READ: the server lists the attachment's source message in the prompt.
    const prompt = messages.map(m => text(m.content)).join('\n');
    const ids = [...prompt.matchAll(/Attachment source message_id: ([\w-]+)/g)].map(m => m[1]);
    if (!tools.includes('agents_document_read') || !ids.length) {
      note.action = 'read-unavailable'; note.attachmentIds = ids.length;
      send({ content: 'document_read or the attachment is not available.' }); return;
    }
    const id = `haos-read-${++calls}`;
    note.action = 'call-document_read'; note.toolCallId = id;
    send({ tool_calls: [{ index: 0, id, type: 'function', function: { name: 'agents_document_read',
      arguments: JSON.stringify({ message_id: ids.at(-1), reference: 'haos-proof-read.csv' }) } }] }, 'tool_calls');
  } catch (error) {
    note.error = String(error?.message ?? error).slice(0, 300);
    if (!res.headersSent) res.writeHead(500);
    res.end();
  } finally {
    try { appendFileSync(logFile, JSON.stringify(note) + '\n'); } catch {}
  }
}).listen(port, '127.0.0.1', () => console.log(`fake model on 127.0.0.1:${port}`));
