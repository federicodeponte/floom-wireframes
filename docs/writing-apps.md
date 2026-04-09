# Writing Apps for Floom Docker

This guide covers how to write apps that run on Floom Docker, in either Python or Node.js / TypeScript. It covers the action function contract, manifests, input and output types, secrets, OAuth tokens, knowledge, feedback loops, smart file inputs, and dependencies.

## The Basics

A Floom app is a code module (`app.py`, `app.ts`, `app.js`, or `index.*`) paired with a JSON manifest that declares its name, inputs, outputs, runtime, and dependencies. Floom builds a Docker image from your code, and each run executes your action function in an isolated container.

The function contract depends on the runtime:

- **Python**: the action function receives inputs as keyword arguments and returns a dict.
- **Node.js**: the action function receives a single object argument (the inputs) and returns an object. `async` is supported.

### Minimal Python Example (v1.0 manifest)

**app.py:**
```python
def run(name: str) -> dict:
    return {"greeting": f"Hello, {name}!"}
```

**manifest:**
```json
{
  "name": "Hello World",
  "description": "Simple greeter",
  "runtime": "python",
  "inputs": [{"name": "name", "type": "text", "label": "Your name", "required": true}],
  "outputs": [{"name": "greeting", "type": "text", "label": "Greeting"}],
  "python_dependencies": [],
  "secrets_needed": [],
  "manifest_version": "1.0"
}
```

`runtime` defaults to `"python"` when omitted. With a v1.0 manifest, Floom calls the `run()` function. The returned dict keys must match the output `name` fields in the manifest.

### Minimal Node.js Example (v1.0 manifest)

**app.ts:**
```ts
export async function run({ name }: { name: string }) {
  return { greeting: `Hello, ${name}!` };
}
```

**manifest:**
```json
{
  "name": "Hello World",
  "description": "Simple greeter",
  "runtime": "node",
  "inputs": [{"name": "name", "type": "text", "label": "Your name", "required": true}],
  "outputs": [{"name": "greeting", "type": "text", "label": "Greeting"}],
  "node_dependencies": {},
  "secrets_needed": [],
  "manifest_version": "1.0"
}
```

## Multi-Action Apps (v2.0 manifest)

A v2.0 manifest declares multiple actions. Each action maps to a top-level function in your code.

### Python

**app.py:**
```python
import os

def generate(url: str, keywords: str) -> dict:
    api_key = os.environ["GEMINI_API_KEY"]
    # ... generate articles from the URL and keywords
    return {"articles": [{"title": "...", "body": "..."}]}

def refresh(article_id: str) -> dict:
    # ... refresh an existing article
    return {"article": {"id": article_id, "status": "updated"}}
```

**manifest:** (abbreviated for clarity)
```json
{
  "name": "Blog Generator",
  "description": "AI blog generation pipeline",
  "runtime": "python",
  "actions": {
    "generate": {
      "label": "Generate Articles",
      "inputs": [
        {"name": "url", "type": "url", "label": "Website URL", "required": true},
        {"name": "keywords", "type": "textarea", "label": "Keywords", "required": true}
      ],
      "outputs": [{"name": "articles", "type": "json", "label": "Generated Articles"}]
    },
    "refresh": {
      "label": "Refresh Article",
      "inputs": [{"name": "article_id", "type": "text", "label": "Article ID", "required": true}],
      "outputs": [{"name": "article", "type": "json", "label": "Updated Article"}]
    }
  },
  "python_dependencies": ["google-genai>=1.0"],
  "secrets_needed": ["GEMINI_API_KEY"],
  "manifest_version": "2.0"
}
```

### Node.js / TypeScript

**app.ts:**
```ts
interface GenerateInputs { url: string; keywords: string; }
interface RefreshInputs { article_id: string; }

export async function generate({ url, keywords }: GenerateInputs) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error('Missing GEMINI_API_KEY');
  // ... generate articles
  return { articles: [{ title: '...', body: '...' }] };
}

export async function refresh({ article_id }: RefreshInputs) {
  // ... refresh existing article
  return { article: { id: article_id, status: 'updated' } };
}
```

Action names must be valid identifiers (letters, digits, underscores; cannot start with a digit). They must match named exports on the user module. Default exports of an object with action-named properties also work.

## Node.js Runtime Details

### Entry point resolution

Floom tries these candidates in order for Node.js apps: `app.ts`, `app.mjs`, `app.js`, `index.ts`, `index.mjs`, `index.js`. TypeScript is loaded directly via Node's `--experimental-strip-types` (no build step inside the container).

### Dependencies

Declare Node dependencies in the manifest as an object:

```json
"node_dependencies": {
  "zod": "^3.23.0",
  "openai": "^4.67.0"
}
```

If your zip contains a `package.json`, Floom leaves it alone and runs `npm install --omit=dev` at build time. If it does not, Floom generates one from `node_dependencies`.

### Function signature

Unlike Python, the Node entrypoint passes inputs as a **single object argument**, not spread kwargs:

```ts
// Correct
export async function generate(inputs: { topic: string; tone: string }) { ... }
export async function generate({ topic, tone }: { topic: string; tone: string }) { ... }

// Wrong (Python style)
export async function generate(topic: string, tone: string) { ... }
```

Return a plain object. Non-object return values (strings, numbers, arrays) are automatically wrapped as `{ result: value }` so the manifest output mapping still works.

## Input Types

| Type | Python type | Node.js type | Notes |
|------|------------|-------------|-------|
| `text` | `str` | `string` | Single-line text |
| `textarea` | `str` | `string` | Multi-line text |
| `url` | `str` | `string` | URL string |
| `number` | `int` / `float` | `number` | Auto-coerced from string |
| `enum` | `str` | `string` | Requires `options` array in the spec |
| `boolean` | `bool` | `boolean` | Checkbox in UI |
| `date` | `str` | `string` | ISO date string |
| `file` | `str` / `dict` / parsed | varies | See Smart File Inputs below |

Each input spec has required fields (`name`, `type`, `label`) and optional fields: `required` (bool), `default` (any), `placeholder` (string), `description` (string). Enum inputs also require `options` (string array). File inputs may include `accept` (MIME/extension filter) and `parse_to` (see below).

## Smart File Inputs

By default, a file input passes through to your code as `{filename, base64}`. Most apps would rather receive parsed data. Set `parse_to` on a file input to have Floom extract text or structured data before the run starts:

```json
{"name": "data", "type": "file", "label": "CSV to process", "parse_to": "json", "required": true}
```

`parse_to: "json"` converts uploaded files into structured objects:

| Uploaded file | Your code receives |
|---------------|--------------------|
| `.csv` | `list[dict]` / array of row objects, keyed by header row |
| `.json` | parsed JSON (object or array) |
| `.html` | `{"text": "..."}` with tags stripped |
| `.pdf` | `{"text": "..."}` extracted via pdf-parse |
| `.txt` / `.md` | `{"text": "..."}` raw text |

`parse_to: "text"` flattens everything to a plain string:

| Uploaded file | Your code receives |
|---------------|--------------------|
| `.html` | stripped plain text |
| `.pdf` | extracted text |
| everything else | raw UTF-8 |

Example Python action handling a parsed CSV:

```python
def analyze(data: list) -> dict:
    # data is already a list of dicts from the CSV
    total = sum(float(row["amount"]) for row in data)
    return {"row_count": len(data), "total": total}
```

Example Node.js action handling parsed JSON:

```ts
export async function analyze({ data }: { data: Array<Record<string, string>> }) {
  const total = data.reduce((sum, row) => sum + Number(row.amount), 0);
  return { row_count: data.length, total };
}
```

## Output Types

All 9 supported output types, with what the UI renders and which download button appears:

| Type | Return value | UI rendering | Download |
|------|-------------|-------------|----------|
| `text` | `str` | Plain text block | .txt |
| `json` | `dict` or `list` | Syntax-highlighted JSON | .json |
| `markdown` | `str` | Rendered Markdown with formatting | .md |
| `html` | `str` | Rendered HTML in sandboxed iframe | .html |
| `table` | `list[dict]` | Data table with columns from keys | .csv |
| `image` | `str` (base64 or URL) | Inline image | .png / .jpg |
| `pdf` | `str` (base64) | Embedded PDF viewer | .pdf |
| `number` | `int` / `float` | Large formatted number | -- |
| `file` | `str` (base64) | Download link | original |

Your function returns a dict / object where each key matches an output `name` from the manifest.

## Secrets

Declare secrets in the manifest under `secrets_needed`. Store them via the API or the Settings page. Secrets are scoped to the active workspace. At runtime they are injected as environment variables.

Python:

```python
import os

def run(query: str) -> dict:
    api_key = os.environ["OPENAI_API_KEY"]
    # use api_key ...
```

Node.js:

```ts
export async function run({ query }: { query: string }) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new Error('Missing OPENAI_API_KEY');
  // use apiKey ...
}
```

Secrets can be global (available to all apps in the workspace) or per-app. If an app tries to access a missing secret, Floom detects it and the run fails with error type `missing_secret` and a hint to add it in Settings.

## OAuth Tokens

When a workspace has OAuth connections (configured by the admin, authorized by the user on the Connections page), Floom automatically injects the access tokens as environment variables named `<PROVIDER>_ACCESS_TOKEN` for every run in that workspace:

- `GOOGLE_ACCESS_TOKEN`
- `SLACK_ACCESS_TOKEN`
- `GITHUB_ACCESS_TOKEN`
- `MICROSOFT_ACCESS_TOKEN`
- `NOTION_ACCESS_TOKEN`

Expired tokens are skipped automatically. Explicit per-app secrets with the same name always win over injected OAuth tokens.

Python example using the Google token:

```python
import os, json
from urllib.request import urlopen, Request

def run(query: str) -> dict:
    token = os.environ["GOOGLE_ACCESS_TOKEN"]
    req = Request(
        "https://www.googleapis.com/drive/v3/files",
        headers={"Authorization": f"Bearer {token}"},
    )
    return {"files": json.loads(urlopen(req).read())}
```

Node.js example posting to Slack:

```ts
export async function notify({ channel, text }: { channel: string; text: string }) {
  const token = process.env.SLACK_ACCESS_TOKEN;
  if (!token) throw new Error('Connect Slack on the Connections page first');
  const res = await fetch('https://slack.com/api/chat.postMessage', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ channel, text }),
  });
  return { ok: (await res.json()).ok };
}
```

You do not declare OAuth tokens in `secrets_needed`. They are injected whenever a connection exists for the workspace.

## Knowledge (Workspace Documents)

Workspace documents (uploaded on the Documents page) can be auto-injected into app runs as a `_knowledge` input. Enable it at the top of the manifest:

```json
{
  "name": "Brand-Aware Writer",
  "description": "Writes copy using uploaded brand guidelines",
  "knowledge_enabled": true,
  "actions": { ... },
  "manifest_version": "2.0"
}
```

When `knowledge_enabled` is true and the workspace has at least one document, Floom passes `_knowledge` as an extra input alongside your declared ones. Its shape is a dict keyed by filename:

```python
def generate(topic: str, _knowledge: dict = None) -> dict:
    context = ""
    if _knowledge:
        for filename, text in _knowledge.items():
            context += f"\n\n=== {filename} ===\n{text}"
    prompt = f"Write about {topic}. Context:\n{context}"
    # ... call LLM with prompt
    return {"content": "..."}
```

```ts
interface Inputs { topic: string; _knowledge?: Record<string, string>; }

export async function generate({ topic, _knowledge }: Inputs) {
  let context = '';
  if (_knowledge) {
    for (const [filename, text] of Object.entries(_knowledge)) {
      context += `\n\n=== ${filename} ===\n${text}`;
    }
  }
  const prompt = `Write about ${topic}. Context:\n${context}`;
  // ... call LLM with prompt
  return { content: '...' };
}
```

If the workspace has no documents, `_knowledge` is omitted (your default parameter / optional field kicks in).

## Dependencies

### Python

List pip packages in `python_dependencies`. They are installed at Docker image build time:

```json
"python_dependencies": ["httpx>=0.27", "pydantic>=2.0", "google-genai>=1.0"]
```

The base image is `python:3.12-slim`. Standard library modules are always available.

### Node.js

List packages in `node_dependencies` as a `package: version` object:

```json
"node_dependencies": {
  "zod": "^3.23.0",
  "openai": "^4.67.0"
}
```

The base image is `node:22-slim`. Dependencies install via `npm install --omit=dev`. If your zip already contains a `package.json`, Floom uses it as-is.

## Multi-File Apps

For apps with multiple modules, deploy as a zip with the entry point at the root:

```
myapp/
  app.py          # or app.ts / app.js / index.ts / ...
  helpers.py
  templates/
    prompt.txt
```

```bash
cd myapp && zip -r ../myapp.zip . && cd ..
curl -X POST https://docker.floom.dev/api/apps \
  -b "floom_session=$SESSION" \
  -F "code=@myapp.zip" \
  -F 'manifest={...}'
```

If the zip contains a single top-level folder, Floom flattens it. For Python apps, if your entry point is `main.py`, Floom renames it to `app.py`. Import sibling modules normally (`from helpers import clean_text` in Python, `import { cleanText } from './helpers.js'` in Node).

## Feedback Loops

Feedback loops let users iteratively refine outputs. Enable feedback on an action by setting `"feedback": true` in the manifest:

```json
"actions": {
  "generate": {
    "label": "Generate",
    "feedback": true,
    "inputs": [...],
    "outputs": [...]
  }
}
```

The UI shows a **Refine** button after a successful run. Floom re-runs the action with two extra inputs injected automatically:

- `_previous_output` -- JSON string of the previous run's outputs
- `_feedback` -- the user's free-text refinement request

Python:

```python
import json

def generate(topic: str, _previous_output: str = "", _feedback: str = "") -> dict:
    if _previous_output and _feedback:
        previous = json.loads(_previous_output)
        # Refine based on feedback
        return {"content": refine(previous["content"], _feedback)}

    # First run: generate from scratch
    return {"content": generate_content(topic)}
```

Node.js:

```ts
interface Inputs {
  topic: string;
  _previous_output?: string;
  _feedback?: string;
}

export async function generate({ topic, _previous_output, _feedback }: Inputs) {
  if (_previous_output && _feedback) {
    const previous = JSON.parse(_previous_output);
    return { content: refine(previous.content, _feedback) };
  }
  return { content: generateContent(topic) };
}
```

The API equivalent (hits the same endpoint as a regular run, just with extra fields):

```bash
curl -X POST https://docker.floom.dev/api/apps/$APP_ID/run \
  -H "Content-Type: application/json" \
  -b "floom_session=$SESSION" \
  -d '{
    "action": "generate",
    "inputs": {"topic": "AI"},
    "parent_run_id": "run_abc123",
    "feedback": "Make it shorter and more conversational"
  }'
```

The parent run must have `status = "success"`.

## Logging

Anything your code prints to stdout is captured as streaming logs visible in the UI during execution.

Python (container runs with `PYTHONUNBUFFERED=1`, so print statements appear in real time):

```python
def run(url: str) -> dict:
    print("Fetching URL...")
    data = fetch(url)
    print(f"Got {len(data)} bytes, processing...")
    result = process(data)
    print("Done.")
    return {"result": result}
```

Node.js (use `console.log`):

```ts
export async function run({ url }: { url: string }) {
  console.log('Fetching URL...');
  const data = await fetch(url).then((r) => r.text());
  console.log(`Got ${data.length} bytes, processing...`);
  const result = process(data);
  console.log('Done.');
  return { result };
}
```

Logs stream over SSE at `GET /api/stream/:id/runs/:runId/stream` while the run is in progress.

## Error Handling

Exceptions in your code are caught and surfaced to the user:

| Exception | Error type | User sees |
|-----------|-----------|-----------|
| Python `SyntaxError` / JS `SyntaxError` | `syntax_error` | Traceback with line number |
| Python `KeyError` on `os.environ[...]` / JS `TypeError` touching `process.env` | `missing_secret` | "Missing secret: X" with hint to add it |
| Python `MemoryError` | `oom` | "Out of memory" with hint to increase `RUNNER_MEMORY` |
| Any other exception | `runtime_error` | Exception message + stack |
| Timeout (container exceeds `RUNNER_TIMEOUT`) | `timeout` | "Run timed out" |

You do not need to catch exceptions for error reporting. Just let them propagate.

## Complete Example: Python API Wrapper

```python
import os, json
from urllib.request import urlopen, Request

def run(query: str, max_results: int = 5) -> dict:
    api_key = os.environ["SEARCH_API_KEY"]
    print(f"Searching for: {query}")
    req = Request(
        f"https://api.example.com/search?q={query}&limit={max_results}",
        headers={"Authorization": f"Bearer {api_key}"},
    )
    data = json.loads(urlopen(req).read())
    results = [{"title": r["title"], "url": r["url"]} for r in data["results"]]
    print(f"Found {len(results)} results")
    return {"results": results, "count": len(results)}
```

```json
{
  "name": "Search API",
  "description": "Search via external API",
  "runtime": "python",
  "inputs": [
    {"name": "query", "type": "text", "label": "Search query", "required": true},
    {"name": "max_results", "type": "number", "label": "Max results", "default": 5}
  ],
  "outputs": [
    {"name": "results", "type": "table", "label": "Results"},
    {"name": "count", "type": "number", "label": "Result count"}
  ],
  "secrets_needed": ["SEARCH_API_KEY"],
  "manifest_version": "1.0"
}
```

## Complete Example: Node.js Report Generator with Knowledge and Feedback

```ts
interface Inputs {
  topic: string;
  tone: 'formal' | 'casual';
  _knowledge?: Record<string, string>;
  _previous_output?: string;
  _feedback?: string;
}

export async function generate({ topic, tone, _knowledge, _previous_output, _feedback }: Inputs) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new Error('Missing OPENAI_API_KEY');

  // Build brand context from uploaded documents.
  let brandContext = '';
  if (_knowledge) {
    for (const [name, text] of Object.entries(_knowledge)) {
      brandContext += `\n\n--- ${name} ---\n${text.slice(0, 4000)}`;
    }
  }

  // Refine mode: user gave feedback on a previous result.
  if (_previous_output && _feedback) {
    const previous = JSON.parse(_previous_output) as { report: string };
    console.log(`Refining: ${_feedback}`);
    const refined = await callLLM(apiKey, `Refine this report. Feedback: ${_feedback}\n\nReport:\n${previous.report}`);
    return { report: refined };
  }

  // First run.
  console.log(`Generating ${tone} report on: ${topic}`);
  const prompt = `Write a ${tone} report about "${topic}".\n\nBrand guidelines:${brandContext}`;
  const report = await callLLM(apiKey, prompt);
  return { report };
}

async function callLLM(apiKey: string, prompt: string): Promise<string> {
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: 'gpt-4o-mini',
      messages: [{ role: 'user', content: prompt }],
    }),
  });
  const data = (await res.json()) as { choices: Array<{ message: { content: string } }> };
  return data.choices[0].message.content;
}
```

```json
{
  "name": "Brand-Aware Report Generator",
  "description": "Writes reports using uploaded brand guidelines, with feedback refinement",
  "runtime": "node",
  "knowledge_enabled": true,
  "actions": {
    "generate": {
      "label": "Generate Report",
      "feedback": true,
      "inputs": [
        {"name": "topic", "type": "text", "label": "Topic", "required": true},
        {"name": "tone", "type": "enum", "label": "Tone", "options": ["formal", "casual"], "default": "formal"}
      ],
      "outputs": [
        {"name": "report", "type": "markdown", "label": "Report"}
      ]
    }
  },
  "node_dependencies": {},
  "secrets_needed": ["OPENAI_API_KEY"],
  "manifest_version": "2.0"
}
```

Upload one or more brand docs to the workspace, connect the app, and it will use the docs as context automatically on every run.

## Floom SDK Compatibility Shim

Apps originally written for Floom Cloud using the `floom` package run unchanged on Floom Docker. At build time, the platform injects a `floom.py` shim into every Python app's code directory, so imports like this work without any modifications:

```python
from floom import app, context, save_artifact

@app.action
def run(query: str) -> dict:
    api_key = context.get_secret("OPENAI_API_KEY")
    # ... use api_key ...
    save_artifact("report", report_bytes)
    return {"summary": "..."}
```

The shim maps each call to Floom Docker primitives:

| Floom Cloud pattern | Floom Docker equivalent |
|---------------------|------------------------|
| `@app.action` | No-op decorator, returns the function unchanged. The function is discovered by name via `getattr`. |
| `context.get_secret("X")` | `os.environ.get("X", "")`. Secrets are injected as env vars. |
| `save_artifact(name, bytes)` | Bytes are base64-encoded and merged into the return dict. |
| `save_dataframe(df, name)` | Calls `df.to_csv(index=False)` and stores as an artifact. |
| `save_file(path, name)` | Reads the file from disk and stores as an artifact. |

You do not need to change any code or install any extra packages. The shim is injected automatically.

## Subdirectory Imports (Monorepos)

If your GitHub repo contains multiple apps, put each in a subdirectory with its own `floom.json`:

```
my-monorepo/
  app-one/
    floom.json
    app.py
  app-two/
    floom.json
    app.ts
```

Import each individually by specifying the `path` parameter:

```bash
# Import app-one
curl -X POST https://docker.floom.dev/api/apps/import/github \
  -H "Content-Type: application/json" \
  -b "floom_session=$SESSION" \
  -d '{"repo": "user/my-monorepo", "path": "app-one"}'

# Import app-two
curl -X POST https://docker.floom.dev/api/apps/import/github \
  -H "Content-Type: application/json" \
  -b "floom_session=$SESSION" \
  -d '{"repo": "user/my-monorepo", "path": "app-two"}'
```

The `floom.json` in each subdirectory acts as both the manifest and the deploy marker. Floom downloads only the specified subdirectory's contents, detects the manifest, and runs the normal deploy flow.
