// Test branch only (test/arm64-runtime-20261227): reads the tool list a bot's model is actually given.
// Synthetic integration: scripted loopback model in this container, real API, real bots, real turns.
// Run inside a disposable network-none container as the app user, like test-candidate-document-read.mjs.
// VARIANT=full|lite decides what the generate_file and document_read checks expect (core rev3: Lite has no PDF or XLSX
// reader, so document_read's description must not claim them and reading them must be refused with that explanation).
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import { setTimeout as sleep } from 'node:timers/promises';

const variant = process.env.VARIANT;
assert(['full', 'lite'].includes(variant), 'VARIANT must be full or lite');
const base = 'http://127.0.0.1:8799';
const model = 'tool-list-fixture';
const report = { variant, scope: 'scripted loopback model; no live model, no network', checks: {}, bots: {} };
let stage = 'start';
let phase = null;            // which bot's requests the provider is recording
const seen = new Map();      // phase -> recorded requests that carried tools
let csv = null;              // document_read state for the CSV turn
const find = { steps: [], schemas: {} };   // find_tool / use_tool state for the discovery turn
const problems = [];

async function request(path, method = 'GET', body) {
  return fetch(base + path, { method, redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: { origin: base, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}
async function api(path, method = 'GET', body, status = 200) {
  const res = await request(path, method, body);
  const text = await res.text();
  assert.equal(res.status, status, `${method} ${path} answered ${res.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : {};
}
const contentText = (content) => typeof content === 'string' ? content : JSON.stringify(content ?? '');
const frame = (delta, reason) => `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: reason }] })}\n\n`;

const provider = createServer(async (req, res) => {
  try {
    if (req.method === 'GET') { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ data: [{ id: model }] })); return; }
    let raw = '';
    for await (const chunk of req) { raw += chunk; assert(raw.length < 4 * 1024 * 1024); }
    const body = JSON.parse(raw);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (delta, reason = 'stop') => res.end(frame(delta, reason) + 'data: [DONE]\n\n');
    if (!body.tools?.length) { send({ content: 'Synthetic auxiliary response.' }); return; }
    const system = body.messages.filter(m => m.role === 'system' || m.role === 'developer').map(m => contentText(m.content)).join('\n');
    const tools = body.tools.map(t => t.function?.name).filter(Boolean);
    const describedBy = body.tools.filter(t => /generate_file/.test(JSON.stringify(t.function?.description ?? '')) && t.function?.name !== 'agents_generate_file').map(t => t.function.name);
    const docTool = body.tools.find(t => t.function?.name === 'agents_document_read');
    const documentRead = docTool ? { description: String(docTool.function.description ?? ''),
      reference: String(docTool.function.parameters?.properties?.reference?.description ?? '') } : null;
    if (phase) {
      if (!seen.has(phase)) seen.set(phase, []);
      seen.get(phase).push({ tools, systemChars: system.length, systemMentionsGenerateFile: /generate_file/.test(system),
        systemGenerateFileLines: system.split('\n').filter(l => /generate_file/.test(l)).map(l => l.slice(0, 240)),
        otherToolDescriptionsMentioningGenerateFile: describedBy, documentRead });
    }
    if (phase === 'find') {
      // The default list is short and the rest is found with find_tool and run with use_tool: ask for generate_file
      // and document_read the way a model would, then try to run generate_file through use_tool.
      for (const name of ['agents_find_tool', 'agents_use_tool']) {
        const t = body.tools.find(x => x.function?.name === name);
        if (t && !find.schemas[name]) find.schemas[name] = { description: String(t.function.description ?? '').slice(0, 1200), parameters: t.function.parameters };
      }
      const last = body.messages.findLast(m => m.role === 'tool');
      const step = find.steps.length;
      if (last && find.steps[step - 1] && last.tool_call_id === find.steps[step - 1].id) find.steps[step - 1].result = String(last.content);
      const props = (name) => Object.keys(find.schemas[name]?.parameters?.properties ?? {});
      const stringProp = (name, re) => props(name).find(k => re.test(k)) ?? props(name)[0];
      const plan = [
        () => ({ name: 'agents_find_tool', args: { [stringProp('agents_find_tool', /query|q|search|text|need/i)]: 'generate_file: create and attach a PDF, DOCX, XLSX or CSV file' } }),
        () => ({ name: 'agents_find_tool', args: { [stringProp('agents_find_tool', /query|q|search|text|need/i)]: 'document_read: read an uploaded PDF, spreadsheet or CSV document' } }),
        () => {
          const nameKey = props('agents_use_tool').find(k => /^(name|tool|tool_name|toolName|id)$/i.test(k)) ?? stringProp('agents_use_tool', /name|tool/i);
          const argKey = props('agents_use_tool').find(k => /arg|input|param/i.test(k));
          const args = { format: 'csv', name: 'arm64-probe.csv', title: 'arm64 probe', text: 'arm64 probe', rows: [['a', 'b'], ['1', '2']] };
          return { name: 'agents_use_tool', args: { [nameKey]: 'generate_file', ...(argKey ? { [argKey]: args } : args) } };
        },
      ];
      if (step < plan.length && body.tools.some(t => t.function?.name === 'agents_find_tool')) {
        const next = plan[step]();
        const id = `arm64-find-${step + 1}`;
        find.steps.push({ id, tool: next.name, args: next.args });
        send({ tool_calls: [{ index: 0, id, type: 'function', function: { name: next.name, arguments: JSON.stringify(next.args) } }] }, 'tool_calls');
        return;
      }
      send({ content: 'Discovery finished.' }); return;
    }
    if (['csv', 'pdf', 'xlsx'].includes(phase) && csv) {
      // A failed turn makes the server send the Chief bot an incident report in another conversation; that request is
      // not this turn's (it neither carries this turn's call nor offers document_read), so answer it and move on.
      const result = body.messages.findLast(m => m.role === 'tool' && m.tool_call_id === csv.callId);
      const own = result || (tools.includes('agents_document_read') && !body.messages.some(m => m.role === 'tool'));
      if (!own) { csv.unrelated = (csv.unrelated ?? 0) + 1; send({ content: 'Noted.' }); return; }
      if (result) {
        const output = String(result.content);
        csv.toolResult = output.slice(0, 1200);
        csv.parserResponse = output.includes(csv.marker) && csv.values.every(v => output.includes(v));
        send({ content: csv.parserResponse ? output : 'document_read did not return the file contents.' }); return;
      }
      const prompt = body.messages.map(m => contentText(m.content)).join('\n');
      const ids = [...prompt.matchAll(/Attachment source message_id: ([\w-]+)/g)].map(m => m[1]);
      const tool = tools.find(name => name === 'agents_document_read');
      assert(tool, 'document_read absent from the model catalog');
      assert.equal(ids.length, 1, 'expected one attachment source message');
      csv.messageId = ids[0];
      csv.calls++;
      send({ tool_calls: [{ index: 0, id: csv.callId, type: 'function', function: {
        name: tool, arguments: JSON.stringify({ message_id: ids[0], reference: csv.refName }) } }] }, 'tool_calls');
      return;
    }
    send({ content: `Tool list recorded (${tools.length} tools).` });
  } catch (error) {
    problems.push(`provider: ${String(error?.message ?? error).slice(0, 300)}`);
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }
});

// A minimal XLSX (one sheet, inline strings and numbers) written here, so Lite, which has no openpyxl, can be sent one.
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function zip(entries) {
  const locals = [], centrals = []; let offset = 0;
  for (const [name, text] of entries) {
    const data = Buffer.from(text), packed = deflateRawSync(data), fileName = Buffer.from(name), crc = crc32(data);
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(packed.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(fileName.length, 26);
    const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc, 16); central.writeUInt32LE(packed.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(fileName.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, fileName, packed); centrals.push(central, fileName);
    offset += local.length + fileName.length + packed.length;
  }
  const dir = Buffer.concat(centrals), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}
function xlsx(row) {
  const cell = (value, i) => { const ref = `${String.fromCharCode(65 + i)}1`;
    return typeof value === 'number' ? `<c r="${ref}"><v>${value}</v></c>` : `<c r="${ref}" t="inlineStr"><is><t>${value}</t></is></c>`; };
  return zip([
    ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>'],
    ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
    ['xl/workbook.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>'],
    ['xl/_rels/workbook.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>'],
    ['xl/worksheets/sheet1.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1">${row.map(cell).join('')}</row></sheetData></worksheet>`],
  ]);
}
if (process.env.XLSX_SELF_TEST) { process.stdout.write(xlsx([process.env.XLSX_SELF_TEST, 13, 19, 247])); process.exit(0); }

async function waitTerminal(threadId, afterCount, timeout = 90000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    // Under QEMU TCG a read of the message list can fail at the connection level ("fetch failed", a reset
    // keep-alive socket) while the server keeps running; that read is repeated (counted in the report) until the
    // deadline. Changes (POST/PATCH) are never repeated.
    let messages;
    try { ({ messages } = await api(`/api/threads/${threadId}/messages?limit=200`)); }
    catch (error) {
      if (!(error instanceof TypeError) && error?.name !== 'TimeoutError') throw error;
      report.pollRetries = (report.pollRetries ?? 0) + 1;
      (report.pollErrors ??= []).push(String(error?.cause?.code ?? error?.cause?.message ?? error?.message).slice(0, 120));
      await sleep(1000);
      continue;
    }
    const terminal = messages.slice(afterCount).find(m => m.turnTerminal);
    if (terminal) return { terminal, messages };
    await sleep(300);
  }
  throw new Error('turn did not finish');
}

async function makeBot(name, settings) {
  const { bot } = await api('/api/bots', 'POST', { name, modelSelection: { instanceId: 'openaiCompat', model }, requireAvailableModel: true }, 201);
  const { bot: configured } = await api(`/api/bots/${bot.id}`, 'PATCH', settings);
  assert(configured.threadId, 'bot has no thread');
  return configured;
}

async function turn(label, bot, text) {
  phase = label;
  const before = (await api(`/api/threads/${bot.threadId}/messages?limit=200`)).messages.length;
  await api(`/api/bots/${bot.id}/messages`, 'POST', { threadId: bot.threadId, text }, 202);
  const { terminal, messages } = await waitTerminal(bot.threadId, before);
  phase = null;
  return { terminal, messages };
}

try {
  assert.equal(process.env.HOME, '/data');
  assert.notEqual(process.getuid(), 0);
  stage = 'health';
  let healthy = false;
  for (let n = 0; n < 240 && !healthy; n++) { try { healthy = (await fetch(base + '/api/health')).ok; } catch {} if (!healthy) await sleep(250); }
  assert(healthy, 'server did not become healthy');
  await new Promise((resolve, reject) => { provider.once('error', reject); provider.listen(0, '127.0.0.1', resolve); });
  stage = 'configure-loopback-provider';
  await api('/api/config', 'PATCH', { openaiCompat: { key: 'synthetic-tool-list', url: `http://127.0.0.1:${provider.address().port}/v1`, model },
    features: { agentsToolBridge: false, llmThreadTitles: false } });
  await api('/api/instances/openaiCompat/refresh-models', 'POST', {});

  // 1. A bot with the default tool scope (no computer, no browser, no MCP servers): what an ordinary bot is offered.
  stage = 'default-scope-bot';
  const plain = await makeBot('arm64 default tools', { computer: 'off', browser: false, mcpServers: [] });
  report.bots.default = { toolScope: plain.toolScope ?? null };
  const first = await turn('default', plain, 'List nothing, just answer briefly.');
  report.bots.default.turnSucceeded = first.terminal.turnSucceeded === true;

  // 2. A bot that explicitly allows generate_file, attach_file and document_read: Lite must still not offer generate_file.
  stage = 'explicit-scope-bot';
  const explicit = await makeBot('arm64 explicit file tools', { computer: 'off', browser: false, mcpServers: [],
    toolScope: { allow: ['mcp:agents:generate_file', 'mcp:agents:attach_file', 'mcp:agents:document_read'] } });
  const second = await turn('explicit', explicit, 'Answer briefly.');
  report.bots.explicit = { toolScope: explicit.toolScope, turnSucceeded: second.terminal.turnSucceeded === true };

  // 3. Discovery: find_tool for generate_file and document_read, then use_tool generate_file (default scope).
  stage = 'find-tool';
  const finder = await makeBot('arm64 find_tool', { computer: 'off', browser: false, mcpServers: [] });
  const found = await turn('find', finder, 'Find the tools you would need for files.');
  report.discovery = { turnSucceeded: found.terminal.turnSucceeded === true, schemas: find.schemas,
    steps: find.steps.map(s => ({ tool: s.tool, args: s.args, result: s.result })),
    toolRows: found.messages.filter(m => m.tool).map(m => ({ name: m.tool.name, ok: m.tool.ok, output: String(m.tool.output ?? '').slice(0, 1500) })) };

  // 4. document_read on an uploaded CSV through the real upload, tool call and parser.
  stage = 'document-read-csv';
  const reader = await makeBot('arm64 document_read', { computer: 'off', browser: false, mcpServers: [], toolScope: { allow: ['mcp:agents:document_read'] } });
  const marker = `ARM64-CSV-${randomUUID()}`;
  const csvText = `marker,quantity,price,total\n${marker},23,31,713\n`;
  const upload = await fetch(`${base}/api/files?name=proof.csv`, { method: 'POST', headers: { origin: base, 'content-type': 'text/csv' },
    body: Buffer.from(csvText), signal: AbortSignal.timeout(15000) });
  assert.equal(upload.status, 201, 'CSV upload failed');
  const saved = await upload.json();
  csv = { marker, values: ['23', '31', '713'], callId: 'arm64-read-csv', calls: 0, reference: saved.path, refName: 'proof.csv' };
  const third = await turn('csv', reader, `Read this newly uploaded document using document_read.\n\n<attached-file path="${saved.path}" name="proof.csv" />`);
  const toolRow = third.messages.find(m => m.tool?.name === 'agents_document_read');
  report.documentReadCsv = { calls: csv.calls, toolOk: toolRow?.tool?.ok ?? null, parserResponse: csv.parserResponse === true,
    turnSucceeded: third.terminal.turnSucceeded === true, answerHasValues: [marker, ...csv.values].every(v => String(third.terminal.text ?? '').includes(v)),
    toolFailure: toolRow?.tool?.ok === false ? String(toolRow.tool.output).slice(0, 400) : undefined };

  // 5. document_read on a PDF: the full image must read it; on Lite (no document tool layer) the outcome is recorded only.
  stage = 'document-read-pdf';
  {
    const pdfMarker = `ARM64-PDF-${randomUUID()}`;
    const stream = `BT /F1 12 Tf 50 750 Td (${pdfMarker} quantity 17 price 29 total 493) Tj ET`;
    const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`];
    let doc = '%PDF-1.4\n'; const offsets = [];
    for (const [i, object] of objects.entries()) { offsets.push(doc.length); doc += `${i + 1} 0 obj\n${object}\nendobj\n`; }
    const start = doc.length;
    doc += `xref\n0 6\n0000000000 65535 f \n${offsets.map(n => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
    const pdfUpload = await fetch(`${base}/api/files?name=proof.pdf`, { method: 'POST', headers: { origin: base, 'content-type': 'application/pdf' },
      body: Buffer.from(doc), signal: AbortSignal.timeout(15000) });
    assert.equal(pdfUpload.status, 201, 'PDF upload failed');
    const pdfSaved = await pdfUpload.json();
    const pdfReader = await makeBot('arm64 document_read pdf', { computer: 'off', browser: false, mcpServers: [], toolScope: { allow: ['mcp:agents:document_read'] } });
    csv = { marker: pdfMarker, values: ['17', '29', '493'], callId: 'arm64-read-pdf', calls: 0, reference: pdfSaved.path, refName: pdfSaved.path };
    const fourth = await turn('pdf', pdfReader, `Read this newly uploaded document using document_read.\n\n<attached-file path="${pdfSaved.path}" name="proof.pdf" />`);
    const pdfRow = fourth.messages.find(m => m.tool?.name === 'agents_document_read');
    report.documentReadPdf = { unrelatedRequests: csv.unrelated ?? 0, calls: csv.calls, toolOk: pdfRow?.tool?.ok ?? null, parserResponse: csv.parserResponse === true,
      turnSucceeded: fourth.terminal.turnSucceeded === true, toolResult: csv.toolResult,
      toolFailure: pdfRow?.tool?.ok === false ? String(pdfRow.tool.output).slice(0, 400) : undefined };
  }

  // 6. document_read on an XLSX: the full image must read it; Lite must refuse it with the "no XLSX reader" explanation.
  stage = 'document-read-xlsx';
  {
    const xlsxMarker = `ARM64-XLSX-${randomUUID()}`;
    const xlsxUpload = await fetch(`${base}/api/files?name=proof.xlsx`, { method: 'POST',
      headers: { origin: base, 'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
      body: xlsx([xlsxMarker, 13, 19, 247]), signal: AbortSignal.timeout(15000) });
    assert.equal(xlsxUpload.status, 201, 'XLSX upload failed');
    const xlsxSaved = await xlsxUpload.json();
    const xlsxReader = await makeBot('arm64 document_read xlsx', { computer: 'off', browser: false, mcpServers: [], toolScope: { allow: ['mcp:agents:document_read'] } });
    csv = { marker: xlsxMarker, values: ['13', '19', '247'], callId: 'arm64-read-xlsx', calls: 0, reference: xlsxSaved.path, refName: 'proof.xlsx' };
    const fifth = await turn('xlsx', xlsxReader, `Read this newly uploaded document using document_read.\n\n<attached-file path="${xlsxSaved.path}" name="proof.xlsx" />`);
    const xlsxRow = fifth.messages.find(m => m.tool?.name === 'agents_document_read');
    report.documentReadXlsx = { unrelatedRequests: csv.unrelated ?? 0, calls: csv.calls, toolOk: xlsxRow?.tool?.ok ?? null, parserResponse: csv.parserResponse === true,
      turnSucceeded: fifth.terminal.turnSucceeded === true, toolResult: csv.toolResult,
      toolFailure: xlsxRow?.tool?.ok === false ? String(xlsxRow.tool.output).slice(0, 600) : undefined };
  }

  // Results.
  const firstOf = (label) => (seen.get(label) ?? [])[0];
  const def = firstOf('default'), exp = firstOf('explicit');
  assert(def, 'no tool-carrying request reached the model for the default bot');
  assert(exp, 'no tool-carrying request reached the model for the explicit bot');
  report.toolList = { default: def.tools, explicit: exp.tools };
  report.systemPrompt = { default: { chars: def.systemChars, mentionsGenerateFile: def.systemMentionsGenerateFile, lines: def.systemGenerateFileLines },
    explicit: { chars: exp.systemChars, mentionsGenerateFile: exp.systemMentionsGenerateFile, lines: exp.systemGenerateFileLines } };
  report.otherToolDescriptionsMentioningGenerateFile = [...new Set([...def.otherToolDescriptionsMentioningGenerateFile, ...exp.otherToolDescriptionsMentioningGenerateFile])];
  const allRequests = [...seen.values()].flat();
  // document_read's description as the model receives it: from the explicit bot's request and from find_tool.
  const docDescriptions = [...new Set(allRequests.filter(r => r.documentRead).map(r => JSON.stringify(r.documentRead)))].map(s => JSON.parse(s));
  let findDocumentRead = null;
  try {
    const envelope = JSON.parse(String(find.steps[1]?.result ?? ''));
    const inner = typeof envelope.result === 'string' ? JSON.parse(envelope.result) : envelope.result;
    const match = (inner?.matches ?? []).find(m => m.name === 'document_read');
    if (match) findDocumentRead = { description: String(match.description ?? ''), reference: String(match.inputSchema?.properties?.reference?.description ?? '') };
  } catch {}
  report.documentReadDescription = { catalog: docDescriptions, findTool: findDocumentRead };
  const anyGenerate = allRequests.some(r => r.tools.includes('agents_generate_file'));
  const anyPromptGenerate = allRequests.some(r => r.systemMentionsGenerateFile);
  const c = report.checks;
  c.defaultTurnSucceeded = report.bots.default.turnSucceeded;
  c.explicitTurnSucceeded = report.bots.explicit.turnSucceeded;
  c.documentReadListedWhenAllowed = exp.tools.includes('agents_document_read');
  const [findGenerate, findDocument, useGenerate] = find.steps;
  const mentions = (text, word) => String(text ?? '').includes(word);
  c.findToolRan = Boolean(findGenerate?.result && findDocument?.result);
  c.findToolFindsDocumentRead = mentions(findDocument?.result, 'document_read');
  // The tool result the model received (the stored rows name the inner tool, so read the envelope the model was sent).
  let useEnvelope = null;
  try { useEnvelope = JSON.parse(String(useGenerate?.result ?? '')); } catch {}
  let useInner = null;
  try { useInner = typeof useEnvelope?.result === 'string' ? JSON.parse(useEnvelope.result) : useEnvelope?.result; } catch {}
  report.discovery.useGenerateFile = { ok: useEnvelope?.ok ?? null, attached: useInner?.attached ?? null, name: useInner?.name ?? null,
    bytes: useInner?.bytes ?? null, result: String(useGenerate?.result ?? '').slice(0, 1500) };
  c.attachFileListed = exp.tools.includes('agents_attach_file');
  c.documentReadCsvWorks = report.documentReadCsv.calls === 1 && report.documentReadCsv.toolOk === true && report.documentReadCsv.parserResponse && report.documentReadCsv.turnSucceeded;
  const docDescription = docDescriptions[0] ?? null;
  c.documentReadDescriptionSameEverywhere = docDescriptions.length === 1 && findDocumentRead !== null &&
    findDocumentRead.description === docDescription.description && findDocumentRead.reference === docDescription.reference;
  const claimed = String(docDescription?.description ?? '').split(' This server cannot')[0];
  const xlsxResult = String(report.documentReadXlsx.toolResult ?? '');
  const pdfResult = String(report.documentReadPdf.toolResult ?? '');
  c.documentReadDescriptionClaimsCsv = /\bCSV\b/.test(claimed);
  if (variant === 'lite') {
    c.generateFileAbsentEverywhere = !anyGenerate;
    c.findToolDoesNotFindGenerateFile = !mentions(findGenerate?.result, 'generate_file');
    c.useToolCannotRunGenerateFile = Boolean(useGenerate?.result) && useEnvelope?.ok === false;
    c.systemPromptNeverMentionsGenerateFile = !anyPromptGenerate;
    // core rev3: no PDF or XLSX reader on Lite, and the description says so instead of offering them.
    c.documentReadDescriptionClaimsNoPdfOrXlsx = !/PDF|XLSX/.test(claimed);
    c.documentReadDescriptionSaysPdfXlsxUnreadable = /This server cannot read PDF or XLSX attachments/.test(String(docDescription?.description ?? ''));
    c.documentReadReferenceHasNoPdfXlsxNotes = !/PDF:|XLSX:/.test(String(docDescription?.reference ?? ''));
    c.documentReadCsvMatchesDescription = c.documentReadCsvWorks && c.documentReadDescriptionClaimsCsv;
    c.documentReadXlsxRefusedAsDescribed = report.documentReadXlsx.toolOk === false && report.documentReadXlsx.parserResponse === false &&
      /XLSX reader unavailable: this server has no Python with openpyxl/.test(xlsxResult) && /It reads CSV, TSV, TXT, MD or JSON attachments/.test(xlsxResult);
    c.documentReadPdfRefusedAsDescribed = report.documentReadPdf.toolOk === false &&
      /PDF reader unavailable: this server has no pdftotext/.test(pdfResult) && /It reads CSV, TSV, TXT, MD or JSON attachments/.test(pdfResult);
  } else {
    c.generateFileListedWhenAllowed = exp.tools.includes('agents_generate_file');
    c.documentReadPdfWorks = report.documentReadPdf.toolOk === true && report.documentReadPdf.parserResponse;
    c.documentReadXlsxWorks = report.documentReadXlsx.toolOk === true && report.documentReadXlsx.parserResponse;
    // With every reader the description is the catalog's own (as in rev2): PDF and XLSX listed, nothing unreadable.
    c.documentReadDescriptionClaimsPdfAndXlsx = /\bPDF\b/.test(claimed) && /\bXLSX\b/.test(claimed) && !/cannot read/.test(String(docDescription?.description ?? ''));
    c.findToolFindsGenerateFile = mentions(findGenerate?.result, 'generate_file');
    c.useToolRunsGenerateFile = useEnvelope?.ok === true && useInner?.attached === true && useInner?.bytes > 0;
  }
  report.providerProblems = problems;
  c.noProviderProblems = problems.length === 0;
  report.result = Object.values(c).every(v => v === true) ? 'PASS' : 'FAIL';
  if (report.result !== 'PASS') process.exitCode = 1;
} catch (error) {
  report.result = 'FAIL';
  report.error = { stage, message: String(error?.message ?? error).slice(0, 600),
    cause: error?.cause ? String(error.cause.code ?? error.cause.message ?? error.cause).slice(0, 200) : null };
  report.providerProblems = problems;
  report.recorded = Object.fromEntries([...seen.entries()].map(([k, v]) => [k, v.map(r => r.tools)]));
  process.exitCode = 1;
} finally {
  provider.closeAllConnections?.();
  if (provider.listening) await new Promise(resolve => provider.close(resolve));
  console.log(JSON.stringify(report, null, 2));
}
