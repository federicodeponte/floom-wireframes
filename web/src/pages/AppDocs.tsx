import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { ArrowLeft, Copy, Check } from "lucide-react";

type ActionDoc = {
  label: string;
  description: string | null;
  rest_api: {
    method: string;
    url: string;
    headers: Record<string, string>;
    body: Record<string, unknown>;
    curl: string;
  };
  webhook: { url: string; curl: string } | null;
  mcp: { tool_name: string; params: Record<string, unknown> };
  inputs: Array<{
    name: string;
    type: string;
    label: string;
    required?: boolean;
    description?: string;
  }>;
  outputs: Array<{
    name: string;
    type: string;
    label: string;
    description?: string;
  }>;
};

type AppDocsData = {
  name: string;
  description: string;
  base_url: string;
  app_id: string;
  published_slug: string | null;
  actions: Record<string, ActionDoc>;
  webhook: { enabled: boolean; trigger_url?: string; curl?: string };
  mcp_config: {
    claude_desktop: Record<string, unknown>;
    claude_code: Record<string, unknown>;
  };
  auth: Record<string, string>;
};

function CodeBlock({
  children,
  language,
}: {
  children: string;
  language?: string;
}) {
  const [copied, setCopied] = useState(false);
  function handleCopy() {
    navigator.clipboard.writeText(children).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  }
  return (
    <div className="relative group">
      <pre
        className="rounded-lg bg-zinc-950 text-zinc-100 p-4 text-xs font-mono overflow-x-auto whitespace-pre-wrap break-all leading-relaxed"
        data-language={language}
      >
        {children}
      </pre>
      <button
        type="button"
        onClick={handleCopy}
        className="absolute top-2 right-2 inline-flex items-center gap-1 rounded-md bg-zinc-800 border border-zinc-700 px-2 py-1 text-xs text-zinc-300 hover:text-white transition-colors opacity-0 group-hover:opacity-100"
      >
        {copied ? (
          <>
            <Check className="size-3" /> Copied
          </>
        ) : (
          <>
            <Copy className="size-3" /> Copy
          </>
        )}
      </button>
    </div>
  );
}

function SectionHeading({ children }: { children: React.ReactNode }) {
  return (
    <h2 className="text-lg font-semibold tracking-tight mt-8 mb-4 pb-2 border-b border-border">
      {children}
    </h2>
  );
}

function SubHeading({ children }: { children: React.ReactNode }) {
  return (
    <h3 className="text-sm font-semibold tracking-tight mt-5 mb-2">
      {children}
    </h3>
  );
}

export function AppDocs({ appId }: { appId: string }) {
  const [docs, setDocs] = useState<AppDocsData | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    api
      .getAppDocs(appId)
      .then((data) => setDocs(data as unknown as AppDocsData))
      .catch((e: Error) => setErr(e.message));
  }, [appId]);

  if (err) {
    return (
      <div className="text-sm text-destructive p-4">Error: {err}</div>
    );
  }
  if (!docs) {
    return <div className="text-sm text-muted-foreground p-4">Loading...</div>;
  }

  return <DocsRenderer docs={docs} backHref={`#/apps/${appId}`} />;
}

export function DocsRenderer({
  docs,
  backHref,
  isPublic,
}: {
  docs: AppDocsData;
  backHref: string;
  isPublic?: boolean;
}) {
  const actionEntries = Object.entries(docs.actions);

  return (
    <div className="max-w-3xl mx-auto">
      {/* Header */}
      <a
        href={backHref}
        className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground mb-4"
      >
        <ArrowLeft className="size-3" />
        Back
      </a>
      <h1 className="text-2xl font-semibold tracking-tight mb-1">
        {docs.name}
      </h1>
      <p className="text-sm text-muted-foreground mb-2">
        {docs.description}
      </p>
      <div className="flex flex-wrap gap-3 text-xs text-muted-foreground font-mono mb-6">
        <span>App ID: {docs.app_id}</span>
        <span>Base URL: {docs.base_url}</span>
      </div>

      {/* Per-action docs */}
      {actionEntries.map(([actionName, action]) => (
        <div key={actionName}>
          <SectionHeading>
            {action.label}{" "}
            <span className="text-sm font-mono font-normal text-muted-foreground">
              ({actionName})
            </span>
          </SectionHeading>
          {action.description && (
            <p className="text-sm text-muted-foreground mb-4">
              {action.description}
            </p>
          )}

          {/* REST API */}
          <SubHeading>REST API</SubHeading>
          <div className="mb-1 text-xs text-muted-foreground">
            <span className="font-mono font-semibold text-emerald-600">
              POST
            </span>{" "}
            <span className="font-mono">{action.rest_api.url}</span>
          </div>
          <CodeBlock language="bash">{action.rest_api.curl}</CodeBlock>

          <details className="mt-2 mb-4">
            <summary className="text-xs text-muted-foreground cursor-pointer hover:text-foreground">
              Request body (JSON)
            </summary>
            <div className="mt-1">
              <CodeBlock language="json">
                {JSON.stringify(action.rest_api.body, null, 2)}
              </CodeBlock>
            </div>
          </details>

          {/* Webhook */}
          {action.webhook && (
            <>
              <SubHeading>Webhook</SubHeading>
              <div className="mb-1 text-xs text-muted-foreground">
                <span className="font-mono font-semibold text-emerald-600">
                  POST
                </span>{" "}
                <span className="font-mono">{action.webhook.url}</span>
              </div>
              <CodeBlock language="bash">{action.webhook.curl}</CodeBlock>
              <p className="text-xs text-muted-foreground mt-1">
                Add <code className="font-mono">?wait=30</code> for synchronous
                polling (max 30s).
              </p>
            </>
          )}

          {/* MCP */}
          <SubHeading>MCP Tool</SubHeading>
          <CodeBlock language="json">
            {JSON.stringify(action.mcp, null, 2)}
          </CodeBlock>

          {/* Inputs reference */}
          {action.inputs.length > 0 && (
            <>
              <SubHeading>Inputs</SubHeading>
              <div className="rounded-lg border border-border overflow-hidden">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="bg-muted/50">
                      <th className="text-left px-3 py-2 font-medium">Name</th>
                      <th className="text-left px-3 py-2 font-medium">Type</th>
                      <th className="text-left px-3 py-2 font-medium">
                        Required
                      </th>
                      <th className="text-left px-3 py-2 font-medium">
                        Description
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {action.inputs.map((inp) => (
                      <tr
                        key={inp.name}
                        className="border-t border-border"
                      >
                        <td className="px-3 py-2 font-mono">{inp.name}</td>
                        <td className="px-3 py-2 font-mono text-muted-foreground">
                          {inp.type}
                        </td>
                        <td className="px-3 py-2">
                          {inp.required !== false ? "Yes" : "No"}
                        </td>
                        <td className="px-3 py-2 text-muted-foreground">
                          {inp.description || inp.label}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}

          {/* Outputs reference */}
          {action.outputs.length > 0 && (
            <>
              <SubHeading>Outputs</SubHeading>
              <div className="rounded-lg border border-border overflow-hidden">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="bg-muted/50">
                      <th className="text-left px-3 py-2 font-medium">Name</th>
                      <th className="text-left px-3 py-2 font-medium">Type</th>
                      <th className="text-left px-3 py-2 font-medium">
                        Description
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {action.outputs.map((out) => (
                      <tr
                        key={out.name}
                        className="border-t border-border"
                      >
                        <td className="px-3 py-2 font-mono">{out.name}</td>
                        <td className="px-3 py-2 font-mono text-muted-foreground">
                          {out.type}
                        </td>
                        <td className="px-3 py-2 text-muted-foreground">
                          {out.description || out.label}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      ))}

      {/* MCP Configuration */}
      <SectionHeading>MCP Configuration</SectionHeading>
      <p className="text-sm text-muted-foreground mb-3">
        Add to your Claude Desktop or Claude Code configuration:
      </p>
      <SubHeading>Claude Desktop</SubHeading>
      <CodeBlock language="json">
        {JSON.stringify(docs.mcp_config.claude_desktop, null, 2)}
      </CodeBlock>
      <SubHeading>Claude Code</SubHeading>
      <CodeBlock language="json">
        {JSON.stringify(docs.mcp_config.claude_code, null, 2)}
      </CodeBlock>

      {/* Auth */}
      <SectionHeading>Authentication</SectionHeading>
      <div className="space-y-2 mb-10">
        {Object.entries(docs.auth).map(([key, value]) => (
          <div
            key={key}
            className="rounded-lg border border-border px-4 py-3"
          >
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-0.5">
              {key}
            </p>
            <p className="text-sm">{value}</p>
          </div>
        ))}
      </div>
    </div>
  );
}
