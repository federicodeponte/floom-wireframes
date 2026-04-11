import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ReactFlow,
  ReactFlowProvider,
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  Handle,
  Position,
  addEdge,
  applyNodeChanges,
  applyEdgeChanges,
  type Node,
  type Edge,
  type Connection,
  type NodeChange,
  type EdgeChange,
  type NodeProps,
  type OnConnect,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { api } from "@/lib/api";
import { generateAppIcon } from "@/lib/app-icon";
import { Circle, Trash2 } from "lucide-react";

// ---------------------------------------------------------------------------
// Engine -- an interactive visual graph of the workspace's apps.
//
// Apps are draggable nodes. Drag from one node's handle to another to create
// a "pipe" (a user-drawn connection that's persisted in the DB). Click a node
// to open its detail page. Positions and connections survive reloads.
//
// Important: connections here are VISUAL metadata, not runtime wiring.
// Workflows remain the execution engine -- this page is the map the founder
// keeps in their head, made tangible. Federico was explicit: "don't confuse
// the pipeline term, this is how the apps fit together, not the workflow
// runner."
// ---------------------------------------------------------------------------

type GraphNodeData = {
  appId: string;
  name: string;
  iconUrl: string | null;
  status: string;
  lastRun: { status: string; started_at: string } | null;
};

type GraphNode = Node<GraphNodeData, "app">;
type GraphEdge = Edge;

// ---------- 1. Custom app node component ----------
// React Flow v12 requires a concrete union type for the data generic, so we
// keep this intentionally small: just what the node needs to render.
function AppNode({ data, selected }: NodeProps<GraphNode>) {
  const dotColor = lastRunColor(data.lastRun?.status, data.status);
  return (
    <div
      className={`group rounded-xl border bg-card text-card-foreground shadow-sm px-3 py-2.5 w-[180px] transition-all cursor-pointer hover:ring-2 hover:ring-foreground/10 ${
        selected ? "ring-2 ring-foreground/30" : "border-border"
      }`}
    >
      <Handle
        type="target"
        position={Position.Left}
        className="!w-2 !h-2 !bg-muted-foreground/60 !border-0"
      />
      <div className="flex items-center gap-2 min-w-0">
        <img
          src={generateAppIcon(data.name, data.iconUrl)}
          alt=""
          className="size-8 rounded-md shrink-0 pointer-events-none select-none"
          draggable={false}
        />
        <div className="flex-1 min-w-0">
          <div className="text-[13px] font-medium truncate leading-tight">
            {data.name}
          </div>
          <div className="flex items-center gap-1 mt-0.5">
            <Circle
              className="size-2 shrink-0"
              style={{ fill: dotColor, color: dotColor }}
            />
            <span className="text-[10px] text-muted-foreground truncate">
              {lastRunLabel(data.lastRun)}
            </span>
          </div>
        </div>
      </div>
      <Handle
        type="source"
        position={Position.Right}
        className="!w-2 !h-2 !bg-muted-foreground/60 !border-0"
      />
    </div>
  );
}

function lastRunColor(runStatus: string | undefined, appStatus: string): string {
  if (runStatus === "success") return "#22c55e";
  if (runStatus === "error" || runStatus === "timeout") return "#ef4444";
  if (runStatus === "running" || runStatus === "pending") return "#eab308";
  if (appStatus === "failed") return "#ef4444";
  if (appStatus === "deploying") return "#eab308";
  return "#94a3b8"; // neutral gray for "never run"
}

function lastRunLabel(lastRun: GraphNodeData["lastRun"]): string {
  if (!lastRun) return "never run";
  const diff = Date.now() - new Date(lastRun.started_at).getTime();
  const min = Math.floor(diff / 60000);
  if (min < 1) return `${lastRun.status} just now`;
  if (min < 60) return `${lastRun.status} ${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${lastRun.status} ${hr}h ago`;
  const d = Math.floor(hr / 24);
  return `${lastRun.status} ${d}d ago`;
}

// ---------- 2. Default grid layout for first-time users ----------
// No dagre because we do not have directionality yet (no edges on first load).
// A simple responsive grid lays everything out so the canvas doesn't pile
// all apps at (0,0). Users can drag from here.
function layoutGrid(appIds: string[]): Map<string, { x: number; y: number }> {
  const map = new Map<string, { x: number; y: number }>();
  const cols = Math.max(1, Math.ceil(Math.sqrt(appIds.length)));
  const dx = 260;
  const dy = 140;
  appIds.forEach((id, i) => {
    const col = i % cols;
    const row = Math.floor(i / cols);
    map.set(id, { x: col * dx, y: row * dy });
  });
  return map;
}

// ---------- 3. The page ----------
const nodeTypes = { app: AppNode };

function EngineInner() {
  const [nodes, setNodes] = useState<GraphNode[]>([]);
  const [edges, setEdges] = useState<GraphEdge[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [isNarrow, setIsNarrow] = useState(
    typeof window !== "undefined" ? window.innerWidth < 640 : false,
  );

  // Track which positions have already been persisted during this session so
  // we don't hammer the API with the exact same (x,y) on every tiny drag.
  const lastPersisted = useRef<Map<string, { x: number; y: number }>>(new Map());

  // ---------- Mobile breakpoint probe ----------
  useEffect(() => {
    const onResize = () => setIsNarrow(window.innerWidth < 640);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // Edges fetched from the API are held here until the nodes state has
  // committed. React Flow v12 fires a spurious `onEdgesChange` with
  // `type: "remove"` when edges reference nodes that don't exist in its
  // internal store yet. If we set nodes and edges in the same render, the
  // edge removes happen before the nodes hydrate, which wipes the edges
  // state back to []. Splitting into two renders avoids that race.
  const [pendingEdges, setPendingEdges] = useState<GraphEdge[] | null>(null);

  // ---------- Fetch graph ----------
  useEffect(() => {
    let alive = true;
    api
      .getEngineGraph()
      .then((graph) => {
        if (!alive) return;

        // Build position map: DB positions take priority, otherwise grid.
        const gridMissing = graph.nodes
          .filter((n) => !n.position)
          .map((n) => n.id);
        const grid = layoutGrid(gridMissing);

        const freshPersisted = new Map<string, { x: number; y: number }>();
        const mappedNodes: GraphNode[] = graph.nodes.map((n) => {
          const pos = n.position ?? grid.get(n.id) ?? { x: 0, y: 0 };
          if (n.position) freshPersisted.set(n.id, { x: n.position.x, y: n.position.y });
          return {
            id: n.id,
            type: "app",
            position: pos,
            data: {
              appId: n.id,
              name: n.name,
              iconUrl: n.icon_url,
              status: n.status,
              lastRun: n.last_run,
            },
          };
        });
        lastPersisted.current = freshPersisted;

        // Queue up position saves for anything freshly grid-layouted so the
        // next reload keeps the same arrangement instead of re-randomizing.
        for (const [appId, pos] of grid.entries()) {
          api.saveEngineNodePosition(appId, pos.x, pos.y).catch(() => {
            // Non-fatal: if the save fails we'll grid-layout again next time.
          });
          lastPersisted.current.set(appId, pos);
        }

        const mappedEdges: GraphEdge[] = graph.edges.map((e) => ({
          id: e.id,
          source: e.source_app_id,
          target: e.target_app_id,
          label: e.label ?? undefined,
          type: "default",
          animated: false,
        }));

        setNodes(mappedNodes);
        setPendingEdges(mappedEdges);
        setLoading(false);
      })
      .catch((e: Error) => {
        if (!alive) return;
        setErr(e.message);
        setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  // Commit the pending edges on the render AFTER the nodes have landed. By
  // the time this effect runs, React Flow has hydrated its internal store
  // with the node IDs, so the edges no longer look like references to
  // missing nodes and survive intact.
  useEffect(() => {
    if (pendingEdges === null) return;
    if (nodes.length === 0) return;
    setEdges(pendingEdges);
    setPendingEdges(null);
  }, [pendingEdges, nodes]);

  // ---------- Node drag handling ----------
  const onNodesChange = useCallback((changes: NodeChange<GraphNode>[]) => {
    setNodes((curr) => applyNodeChanges(changes, curr));

    // Persist only at the end of a drag (type === "position", dragging === false).
    for (const change of changes) {
      if (change.type !== "position") continue;
      if (change.dragging !== false) continue;
      if (!change.position) continue;
      const last = lastPersisted.current.get(change.id);
      const { x, y } = change.position;
      if (last && Math.abs(last.x - x) < 0.5 && Math.abs(last.y - y) < 0.5) {
        continue;
      }
      lastPersisted.current.set(change.id, { x, y });
      api.saveEngineNodePosition(change.id, x, y).catch(() => {
        // Silent: the UI has the new position in state. Worst case, reload
        // snaps back. We could add a toast later.
      });
    }
  }, []);

  const onEdgesChange = useCallback((changes: EdgeChange<GraphEdge>[]) => {
    setEdges((curr) => applyEdgeChanges(changes, curr));
  }, []);

  // ---------- Edge creation (drag from handle to handle) ----------
  const onConnect = useCallback<OnConnect>(
    async (connection: Connection) => {
      if (!connection.source || !connection.target) return;
      if (connection.source === connection.target) return;

      // Optimistic: render the edge immediately with a temp id, then swap
      // for the real one once the server responds.
      const tempId = `tmp_${connection.source}_${connection.target}_${Date.now()}`;
      setEdges((curr) =>
        addEdge(
          {
            ...connection,
            id: tempId,
            type: "default",
            animated: false,
          },
          curr,
        ),
      );

      try {
        const created = await api.createEngineConnection(
          connection.source,
          connection.target,
        );
        setEdges((curr) =>
          curr.map((e) =>
            e.id === tempId
              ? {
                  ...e,
                  id: created.id,
                  label: created.label ?? undefined,
                }
              : e,
          ),
        );
      } catch {
        // Rollback the optimistic edge on failure.
        setEdges((curr) => curr.filter((e) => e.id !== tempId));
      }
    },
    [],
  );

  // ---------- Node click = open app detail ----------
  const onNodeClick = useCallback(
    (_evt: React.MouseEvent, node: GraphNode) => {
      window.location.hash = `#/apps/${node.data.appId}`;
    },
    [],
  );

  // ---------- Delete selected edge ----------
  const deleteEdge = useCallback(
    async (edgeId: string) => {
      // Tmp ids (optimistic, not yet saved) just disappear from state.
      if (edgeId.startsWith("tmp_")) {
        setEdges((curr) => curr.filter((e) => e.id !== edgeId));
        setSelectedEdgeId(null);
        return;
      }
      const prev = edges;
      setEdges((curr) => curr.filter((e) => e.id !== edgeId));
      setSelectedEdgeId(null);
      try {
        await api.deleteEngineConnection(edgeId);
      } catch {
        // Rollback
        setEdges(prev);
      }
    },
    [edges],
  );

  // Listen for Delete/Backspace to drop the selected edge.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.key === "Delete" || e.key === "Backspace") && selectedEdgeId) {
        const target = e.target as HTMLElement | null;
        // Ignore when the user is typing in an input.
        if (target && ["INPUT", "TEXTAREA"].includes(target.tagName)) return;
        e.preventDefault();
        void deleteEdge(selectedEdgeId);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selectedEdgeId, deleteEdge]);

  const appCount = nodes.length;

  // ---------- Render ----------
  if (loading) {
    return (
      <div className="text-sm text-muted-foreground">Loading engine view...</div>
    );
  }

  if (err) {
    return (
      <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive">
        Failed to load engine: {err}
      </div>
    );
  }

  if (isNarrow) {
    return (
      <div className="space-y-4">
        <EngineHeader appCount={appCount} />
        <div className="rounded-xl border border-dashed border-border bg-card/50 p-6 text-center">
          <p className="text-sm font-medium">View on desktop for the full graph experience</p>
          <p className="text-xs text-muted-foreground mt-2">
            The Engine is a draggable visual canvas. It works best on a wider screen.
          </p>
        </div>
      </div>
    );
  }

  if (appCount === 0) {
    return (
      <div className="space-y-4">
        <EngineHeader appCount={0} />
        <div className="rounded-xl border border-dashed border-border bg-card/50 p-6 text-center">
          <p className="text-sm font-medium">You have no apps yet</p>
          <p className="text-xs text-muted-foreground mt-2">
            Create one to see your engine.{" "}
            <a href="#/marketplace" className="underline underline-offset-2 hover:text-foreground">
              Go to Marketplace
            </a>
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <EngineHeader appCount={appCount} />
      <div
        className="relative rounded-xl border border-border bg-card overflow-hidden"
        style={{ height: "calc(100vh - 220px)", minHeight: 480 }}
      >
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onConnect={onConnect}
          onNodeClick={onNodeClick}
          onEdgeClick={(_e, edge) => setSelectedEdgeId(edge.id)}
          onPaneClick={() => setSelectedEdgeId(null)}
          fitView
          fitViewOptions={{ padding: 0.2, maxZoom: 1.2 }}
          proOptions={{ hideAttribution: true }}
          minZoom={0.2}
          maxZoom={2}
        >
          <Background variant={BackgroundVariant.Dots} gap={18} size={1} />
          <MiniMap pannable zoomable />
          <Controls showInteractive={false} />
        </ReactFlow>
        {selectedEdgeId && (
          <button
            type="button"
            className="absolute top-3 right-3 z-10 inline-flex items-center gap-1.5 rounded-md border border-border bg-background px-2.5 py-1.5 text-xs font-medium shadow-sm hover:bg-muted transition-colors"
            onClick={() => void deleteEdge(selectedEdgeId)}
          >
            <Trash2 className="size-3.5" />
            Delete pipe
          </button>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        Drag apps to arrange them. Drag from the right edge of one app to the left edge of another to create a pipe. Click an app to open it. Select a pipe and press Delete to remove it.
      </p>
    </div>
  );
}

function EngineHeader({ appCount }: { appCount: number }) {
  return (
    <div>
      <h1 className="text-2xl font-semibold tracking-tight">Company Engine</h1>
      <p className="text-sm text-muted-foreground mt-1">
        How your apps fit together. {appCount} app{appCount === 1 ? "" : "s"} in this workspace.
      </p>
    </div>
  );
}

export function Engine() {
  return (
    <ReactFlowProvider>
      <EngineInner />
    </ReactFlowProvider>
  );
}
