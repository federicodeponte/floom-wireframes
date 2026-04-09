# Writing Apps for Floom Docker

This guide covers how to write Python apps that run on Floom Docker: the `run()` function, multi-action apps, input/output types, secrets, dependencies, and feedback loops.

## The Basics

A Floom app is a Python module (`app.py`) paired with a JSON manifest that declares its name, inputs, outputs, and dependencies. Floom builds a Docker image from your code, and each run executes your function in an isolated container.

Your function receives inputs as keyword arguments and returns a dict.

### Minimal Example (v1.0 manifest)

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
  "inputs": [{"name": "name", "type": "text", "label": "Your name", "required": true}],
  "outputs": [{"name": "greeting", "type": "text", "label": "Greeting"}],
  "python_dependencies": [],
  "secrets_needed": [],
  "manifest_version": "1.0"
}
```

With a v1.0 manifest, Floom calls the `run()` function. The returned dict keys must match the output `name` fields in the manifest.

## Multi-Action Apps (v2.0 manifest)

A v2.0 manifest declares multiple actions. Each action maps to a top-level function in your code.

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

Action names must be valid Python identifiers (letters, digits, underscores; cannot start with a digit).

## Input Types

| Type | Python type | Notes |
|------|------------|-------|
| `text` | `str` | Single-line text |
| `textarea` | `str` | Multi-line text |
| `url` | `str` | URL string |
| `number` | `int`/`float` | Auto-coerced from string |
| `enum` | `str` | Requires `options` array in the spec |
| `boolean` | `bool` | Checkbox in UI |
| `date` | `str` | ISO date string |
| `file` | `str` | Base64-encoded content |

Each input spec has required fields (`name`, `type`, `label`) and optional fields: `required` (bool), `default` (any), `placeholder` (string), `description` (string). Enum inputs also require `options` (string array).

## Output Types

All 9 supported output types, with what the UI renders and which download button appears:

| Type | Return value | UI rendering | Download |
|------|-------------|-------------|----------|
| `text` | `str` | Plain text block | .txt |
| `json` | `dict` or `list` | Syntax-highlighted JSON | .json |
| `markdown` | `str` | Rendered Markdown with formatting | .md |
| `html` | `str` | Rendered HTML in sandboxed iframe | .html |
| `table` | `list[dict]` | Data table with columns from keys | .csv |
| `image` | `str` (base64 or URL) | Inline image | .png/.jpg |
| `pdf` | `str` (base64) | Embedded PDF viewer | .pdf |
| `number` | `int`/`float` | Large formatted number | -- |
| `file` | `str` (base64) | Download link | original |

Your function returns a dict where each key matches an output `name` from the manifest:

```python
def run(url: str) -> dict:
    return {
        "summary": "Article about AI...",       # output type: text or markdown
        "word_count": 1523,                     # output type: number
        "data": [{"col": "val"}, {"col": "v2"}] # output type: table
    }
```

## Using Secrets

Declare secrets in the manifest under `secrets_needed`. Store them via the API or UI. At runtime, they are injected as environment variables:

```python
import os

def run(query: str) -> dict:
    api_key = os.environ["OPENAI_API_KEY"]
    # use api_key ...
```

Secrets can be global (available to all apps) or per-app. If an app tries to access a missing secret, the run fails with error type `missing_secret` and a hint to add it in Settings.

## Dependencies

List pip packages in `python_dependencies`. They are installed at Docker image build time:

```json
"python_dependencies": ["httpx>=0.27", "pydantic>=2.0", "google-genai>=1.0"]
```

The base image is `python:3.12-slim`. Standard library modules are always available.

## Multi-File Apps

For apps with multiple modules, deploy as a zip with `app.py` at the root:

```
myapp/
  app.py          # required
  helpers.py      # imported by app.py
  templates/
    prompt.txt
```

```bash
cd myapp && zip -r ../myapp.zip . && cd ..
curl -X POST http://localhost:3000/api/apps \
  -b "floom_session=$SESSION" \
  -F "code=@myapp.zip" \
  -F 'manifest={...}'
```

If the zip contains a single top-level folder, Floom flattens it. If your entry point is `main.py`, Floom renames it to `app.py`. Import sibling modules normally (`from helpers import clean_text`).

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

The UI shows a "Refine" button after a successful run. Floom re-runs the action with two extra inputs: `_previous_output` (JSON string of previous outputs) and `_feedback` (user's text).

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

The API equivalent:

```bash
curl -X POST http://localhost:3000/api/apps/$APP_ID/run \
  -H "Content-Type: application/json" \
  -b "floom_session=$SESSION" \
  -d '{
    "action": "generate",
    "inputs": {"topic": "AI"},
    "parent_run_id": "run_abc123",
    "feedback": "Make it shorter and more conversational"
  }'
```

## Logging

Anything your code prints to stdout is captured as streaming logs visible in the UI during execution:

```python
def run(url: str) -> dict:
    print("Fetching URL...")
    data = fetch(url)
    print(f"Got {len(data)} bytes, processing...")
    result = process(data)
    print("Done.")
    return {"result": result}
```

The container runs with `PYTHONUNBUFFERED=1`, so print statements appear in real time.

## Error Handling

Exceptions in your code are caught and surfaced to the user:

| Exception | Error type | User sees |
|-----------|-----------|-----------|
| `SyntaxError` | `syntax_error` | Traceback with line number |
| `KeyError` on `os.environ[...]` | `missing_secret` | "Missing secret: X" with hint to add it |
| `MemoryError` | `oom` | "Out of memory" with hint to increase RUNNER_MEMORY |
| Any other exception | `runtime_error` | Exception message + traceback |
| Timeout (container exceeds RUNNER_TIMEOUT) | `timeout` | "Run timed out" |

You do not need to catch exceptions for error reporting. Just let them propagate.

## Complete Example: API Wrapper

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
