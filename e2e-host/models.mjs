// Made-up model servers, so that a turn costs nothing: one talks like OpenAI's chat completions (9901),
// one like Anthropic's messages (9902, for Claude Code) and one like OpenAI's responses (9904, for
// Codex). What they answer depends on the last thing the user said. 9903 tells the keys they got.
import http from "node:http";
import { setTimeout as sleep } from "node:timers/promises";

const body = async (req) => {
  let text = "";
  for await (const c of req) text += c;
  return text ? JSON.parse(text) : {};
};
const seen = [];
/** The last conversation each server got, whole. */
const last = {};
const flat = (c) => (typeof c === "string" ? c : (c ?? []).map((p) => p.text ?? (p.type === "tool_result" ? `RESULT ${flat(p.content)}` : "")).join(" "));
const words = (n) => Array.from({ length: n }, (_, i) => `word${i} `);

/** Two PNGs: a small one, and one of noise over what the server takes. */
const PICTURES =
  "import os,zlib,struct;c=lambda t,d:struct.pack('>I',len(d))+t+d+struct.pack('>I',zlib.crc32(t+d));p=lambda n,w:open(n,'wb').write(b'\\x89PNG\\r\\n\\x1a\\n'+c(b'IHDR',struct.pack('>IIBBBBB',w,w,8,2,0,0,0))+c(b'IDAT',zlib.compress(b''.join(b'\\0'+os.urandom(w*3) for _ in range(w)),1))+c(b'IEND',b''));p('small.png',20);p('big.png',2200)";

/** A page with a form, a module, a request that fails and something in the console, and its server. */
const SITE = `mkdir -p site && cat > site/index.html <<'E'
<!doctype html><meta charset="utf-8"><title>Shop</title><body style="margin:0;font:16px Arial;background:#e8f0ff">
<h1>Shop 🦝 日本</h1><label>Name <input id="name"></label> <button id="go" onclick="out.textContent = 'Hello ' + document.getElementById('name').value; console.log('greeted'); fetch('/api/none')">Greet</button><p id="out" role="status"></p>
<script type="module" src="./app.js"></script>
E
echo "document.body.append(Object.assign(document.createElement('p'), { textContent: 'module loaded' }))" > site/app.js
(cd site && nohup python3 -m http.server 8130 --bind 127.0.0.1 >/dev/null 2>&1 &) ; sleep 1; curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:8130/`;

/** Using the browser: a step for each answer it has had. */
function browse(claude, results) {
  const browser = (name, input = {}) => ({ tool: [claude ? `mcp__nyxs-browser__${name}` : `Browser${name.replace(/(^|_)(.)/g, (_, _u, c) => c.toUpperCase())}`, input] });
  const steps = [
    { tool: ["Bash", { command: SITE, description: "start the site" }] },
    browser("navigate", { url: "localhost:8130" }),
    browser("batch", { actions: [{ tool: "fill", input: { selector: "#name", value: "Ana" } }, { tool: "click", input: { selector: "#go" } }] }),
    browser("console_logs"),
    browser("network"),
    browser("screenshot"),
    browser("navigate", { url: "site/index.html" }),
  ];
  const shot = /!\[what it shows\]\((\S+?)\)/.exec(results.map((m) => flat(m.content)).join("\n"))?.[1];
  return steps[results.length] ?? { text: [`It works: ![the shop](${shot})`] };
}

/** What to do for a conversation: text, or a tool call. */
function plan(messages) {
  const last = messages.at(-1);
  const isResult = (m) => m.role === "tool" || (Array.isArray(m.content) && m.content.some((p) => p.type === "tool_result"));
  const clean = (m) => flat(m.content).replace(/<(system-reminder|git-snapshot)>[\s\S]*?<\/\1>/g, "").trim();
  const said = clean(messages.filter((m) => m.role === "user" && !isResult(m) && clean(m)).at(-1) ?? { content: "" });
  const asked = messages.findLastIndex((m) => m.role === "user" && !isResult(m) && clean(m));
  const result = messages.slice(asked).some(isResult);
  if (!plan.tools && /title/i.test(JSON.stringify(messages))) return { text: ["A title"] };
  if (said.includes("WRITE") && !result) return { tool: plan.claude ? ["Write", { file_path: "hello.txt", content: "hello from the cloud\n" }] : ["Bash", { command: "echo hello from the cloud > hello.txt", description: "write it" }] };
  if (said.includes("ENV") && !result) return { tool: ["Bash", { command: "env | sort; git config user.email", description: "print the environment" }] };
  if (said.includes("SLEEP") && !result) return { tool: ["Bash", { command: "python3 -c 'import time;time.sleep(60)'", description: "wait" }] };
  // A picture a tool brought comes in a message of its own, as if the user had sent it.
  const browsing = messages.findLastIndex((m) => m.role === "user" && !isResult(m) && clean(m).includes("BROWSE"));
  if (browsing >= 0) return browse(plan.claude, messages.slice(browsing).filter(isResult));
  if (said.includes("PICTURE")) {
    if (!result) return { tool: ["Bash", { command: `python3 -c "${PICTURES}"`, description: "draw" }] };
    return { text: ["Small ![small](small.png) ", "big ![big](big.png) ", "none ![none](none.png)"], pace: 300 };
  }
  if (said.includes("LONG")) return { text: words(400), pace: 25 };
  return { text: ["All ", "done ", "here."], pace: 30 };
}

http
  .createServer(async (req, res) => {
    const b = await body(req);
    if (!req.url.includes("chat/completions")) return res.writeHead(404).end();
    plan.claude = false;
    seen.push(["openai", req.headers.authorization]);
    plan.tools = b.tools?.length;
    if (plan.tools) last.openai = { messages: b.messages, tools: b.tools.map((t) => t.function.name) };
    const p = plan(b.messages);
    const tools = (b.tools ?? []).map((t) => t.function.name);
    if (!b.stream) {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ id: "x", object: "chat.completion", created: 1, model: b.model, choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: (p.text ?? ["ok"]).join("") } }], usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 } }));
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    const send = (delta, finish = null) => res.write(`data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", created: 1, model: b.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
    if (p.tool && tools.includes(p.tool[0])) {
      send({ role: "assistant", tool_calls: [{ index: 0, id: `call_${Date.now()}`, type: "function", function: { name: p.tool[0], arguments: JSON.stringify(p.tool[1]) } }] });
      send({}, "tool_calls");
    } else {
      for (const t of p.text ?? ["No such tool."]) {
        send({ content: t });
        await sleep(p.pace ?? 10);
      }
      send({}, "stop");
    }
    res.write(`data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", created: 1, model: b.model, choices: [], usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 } })}\n\n`);
    res.end("data: [DONE]\n\n");
  })
  .listen(9901);

http
  .createServer(async (req, res) => {
    const b = await body(req);
    if (!req.url.startsWith("/v1/messages")) {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end("{}");
    }
    if (req.url.includes("count_tokens")) {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ input_tokens: 10 }));
    }
    plan.claude = true;
    seen.push(["anthropic", req.headers.authorization ?? req.headers["x-api-key"]]);
    plan.tools = b.tools?.length;
    const p = plan(b.messages);
    const tools = (b.tools ?? []).map((t) => t.name);
    if (plan.tools) last.anthropic = { system: b.system, messages: b.messages, tools };
    const use = p.tool && tools.includes(p.tool[0]) ? p.tool : null;
    if (use?.[0] === "Write") use[1].file_path = `${/Primary working directory: (\S+)/.exec(JSON.stringify(b.system) + JSON.stringify(b.messages))?.[1]?.replace(/\\n.*/, "") ?? "."}/hello.txt`;
    const usage = { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
    const content = use ? { type: "tool_use", id: `toolu_${Date.now()}`, name: use[0], input: use[1] } : { type: "text", text: (p.text ?? ["No such tool."]).join("") };
    if (!b.stream) {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ id: "msg_1", type: "message", role: "assistant", model: b.model, content: [content], stop_reason: "end_turn", stop_sequence: null, usage }));
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    send("message_start", { message: { id: `msg_${Date.now()}`, type: "message", role: "assistant", model: b.model, content: [], stop_reason: null, stop_sequence: null, usage: { ...usage, output_tokens: 1 } } });
    if (use) {
      send("content_block_start", { index: 0, content_block: { ...content, input: {} } });
      send("content_block_delta", { index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(use[1]) } });
    } else {
      send("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
      for (const t of p.text ?? ["No such tool."]) {
        send("content_block_delta", { index: 0, delta: { type: "text_delta", text: t } });
        await sleep(p.pace ?? 10);
      }
    }
    send("content_block_stop", { index: 0 });
    send("message_delta", { delta: { stop_reason: use ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 20 } });
    send("message_stop", {});
    res.end();
  })
  .listen(9902);

// OpenAI's responses, for Codex.
http
  .createServer(async (req, res) => {
    const b = await body(req);
    if (!req.url.includes("/responses")) {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ data: [], models: [] }));
    }
    plan.claude = false;
    seen.push(["responses", req.headers.authorization]);
    const input = (b.input ?? []).map((i) =>
      i.type === "function_call_output" ? { role: "tool", content: String(i.output) } : { role: i.role ?? "assistant", content: i.content },
    );
    plan.tools = b.tools?.length;
    last.responses = { instructions: b.instructions, input: b.input };
    const p = plan(input);
    res.writeHead(200, { "content-type": "text/event-stream" });
    const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    const id = `resp_${Date.now()}`;
    send("response.created", { response: { id } });
    const tool = (b.tools ?? []).find((t) => ["exec_command", "shell_command", "shell"].includes(t.name))?.name;
    if (p.tool && tool) {
      const cmd = p.tool[1].command;
      const args = tool === "exec_command" ? { cmd } : tool === "shell" ? { command: ["bash", "-lc", cmd] } : { command: cmd };
      send("response.output_item.done", { output_index: 0, item: { type: "function_call", id: "fc_1", call_id: `call_${Date.now()}`, name: tool, arguments: JSON.stringify(args) } });
    } else {
      const text = (p.text ?? ["No such tool."]).join("");
      send("response.output_item.added", { output_index: 0, item: { type: "message", id: "msg_1", role: "assistant", content: [] } });
      for (const t of p.text ?? [text]) send("response.output_text.delta", { item_id: "msg_1", output_index: 0, content_index: 0, delta: t });
      send("response.output_item.done", { output_index: 0, item: { type: "message", id: "msg_1", role: "assistant", content: [{ type: "output_text", text }] } });
    }
    send("response.completed", { response: { id, usage: { input_tokens: 100, output_tokens: 20, total_tokens: 120 } } });
    res.end();
  })
  .listen(9904);

http.createServer((req, res) => res.end(JSON.stringify(req.url === "/last" ? last : seen))).listen(9903);
