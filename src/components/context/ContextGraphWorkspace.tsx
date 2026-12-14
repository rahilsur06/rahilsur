"use client";

import dagre from "@dagrejs/dagre";
import {
  Background,
  Controls,
  Handle,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Edge,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { BrandIcon } from "@/components/brand/BrandIcon";
import { usePersona } from "@/components/shell/PersonaContext";
import { formatProviderName } from "@/lib/formatters";

type CloudMapping = {
  cloud: string;
  expression: string;
  table: string;
};

type ImpactedProduct = {
  id: string;
  slug: string;
  name: string;
  domain: string;
  status: string;
  clouds: string[];
};

type ContextNodeDto = {
  id: string;
  type: "MEANING" | "RULE" | "MEMORY";
  key: string;
  title: string;
  definition: string;
  domain: string;
  ownerName: string;
  version: string;
  conflictResolutionNote: string | null;
  linkedCloudMappings: CloudMapping[];
  updatedAt: string;
  impactCount: number;
  impactedProducts: ImpactedProduct[];
};

type GraphNodeKind = "context" | "cloud" | "product";

type GraphNodeData = {
  kind: GraphNodeKind;
  label: string;
  subtitle: string;
  badgeText: string;
  contextType?: "MEANING" | "RULE" | "MEMORY";
  highlighted: boolean;
  dimmed: boolean;
  selected: boolean;
};

const NODE_DIMENSIONS: Record<GraphNodeKind, { width: number; height: number }> =
  {
    context: { width: 256, height: 94 },
    cloud: { width: 210, height: 76 },
    product: { width: 252, height: 86 },
  };

function getBadgeStyle(
  kind: GraphNodeKind,
  contextType?: "MEANING" | "RULE" | "MEMORY"
): string {
  if (kind === "context") {
    if (contextType === "MEANING") return "bg-aqua text-charcoal";
    if (contextType === "RULE") return "bg-purple text-white";
    return "bg-forest text-white";
  }
  if (kind === "cloud") {
    return "bg-charcoal text-white";
  }
  return "border border-grey bg-white text-charcoal";
}

function ContextGraphCustomNode({ data }: NodeProps<Node<GraphNodeData>>) {
  const dims = NODE_DIMENSIONS[data.kind];
  const borderClass = data.selected
    ? "border-2 border-charcoal"
    : data.highlighted
      ? "border-2 border-coral"
      : "border border-grey";

  return (
    <div
      style={{ width: `${dims.width}px`, height: `${dims.height}px` }}
      className={`flex flex-col justify-between rounded-lg bg-white p-3 transition-opacity ${borderClass} ${
        data.dimmed ? "opacity-40" : "opacity-100"
      }`}
    >
      <Handle
        type="target"
        position={Position.Left}
        className="!h-2 !w-2 !border-none !bg-charcoal"
      />

      <div className="flex items-center justify-between gap-2">
        <span
          className={`rounded-md px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider ${getBadgeStyle(
            data.kind,
            data.contextType
          )}`}
        >
          {data.badgeText}
        </span>
        {data.kind === "cloud" ? (
          <BrandIcon name="public" size={14} className="text-charcoal" />
        ) : data.kind === "product" ? (
          <BrandIcon name="inventory_2" size={14} className="text-charcoal" />
        ) : null}
      </div>

      <div>
        <p className="truncate text-xs font-semibold text-charcoal">
          {data.label}
        </p>
        <p className="mt-0.5 truncate text-[11px] text-charcoal tabular-nums">
          {data.subtitle}
        </p>
      </div>

      <Handle
        type="source"
        position={Position.Right}
        className="!h-2 !w-2 !border-none !bg-charcoal"
      />
    </div>
  );
}

const NODE_TYPES = {
  enterpriseNode: ContextGraphCustomNode,
};

function layoutWithDagre(
  rawNodes: Array<Node<GraphNodeData>>,
  rawEdges: Edge[]
): { nodes: Array<Node<GraphNodeData>>; edges: Edge[] } {
  const graph = new dagre.graphlib.Graph();
  graph.setDefaultEdgeLabel(() => ({}));
  graph.setGraph({
    rankdir: "LR",
    nodesep: 24,
    ranksep: 105,
    marginx: 24,
    marginy: 24,
  });

  for (const node of rawNodes) {
    const dims = NODE_DIMENSIONS[node.data.kind];
    graph.setNode(node.id, { width: dims.width, height: dims.height });
  }
  for (const edge of rawEdges) {
    graph.setEdge(edge.source, edge.target);
  }

  dagre.layout(graph);

  const layoutNodes = rawNodes.map((node) => {
    const dims = NODE_DIMENSIONS[node.data.kind];
    const pos = graph.node(node.id);
    return {
      ...node,
      width: dims.width,
      height: dims.height,
      position: {
        x: pos.x - dims.width / 2,
        y: pos.y - dims.height / 2,
      },
    };
  });

  return { nodes: layoutNodes, edges: rawEdges };
}

type ContextFilter = "ALL" | "MEANING" | "RULE" | "MEMORY";

function ContextGraphInner() {
  const { activePersona } = usePersona();
  const { fitView } = useReactFlow();

  const [allNodes, setAllNodes] = useState<ContextNodeDto[]>([]);
  const [filter, setFilter] = useState<ContextFilter>("ALL");
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectedGraphNodeId, setSelectedGraphNodeId] = useState<string | null>(
    null
  );

  const [loading, setLoading] = useState(true);
  const [updateModalOpen, setUpdateModalOpen] = useState(false);
  const [updateTitle, setUpdateTitle] = useState("");
  const [updateDefinition, setUpdateDefinition] = useState("");
  const [updateOwner, setUpdateOwner] = useState("");
  const [updateConflictNote, setUpdateConflictNote] = useState("");
  const [savingUpdate, setSavingUpdate] = useState(false);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);

  const loadContextNodes = useCallback(async () => {
    try {
      const res = await fetch("/api/context");
      const json = await res.json();
      if (!res.ok) return;
      const fetched = (json.nodes ?? []) as ContextNodeDto[];
      setAllNodes(fetched);

      setSelectedNodeId((prev) => {
        if (prev && fetched.some((n) => n.id === prev)) return prev;
        const activeCust = fetched.find((n) => n.key === "metric.active_customer");
        return activeCust?.id ?? fetched[0]?.id ?? null;
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadContextNodes();
  }, [loadContextNodes]);

  const filteredContextNodes = useMemo(() => {
    if (filter === "ALL") return allNodes;
    return allNodes.filter((n) => n.type === filter);
  }, [allNodes, filter]);

  const selectedContext = useMemo(() => {
    return (
      allNodes.find((n) => n.id === selectedNodeId) ??
      filteredContextNodes[0] ??
      null
    );
  }, [allNodes, filteredContextNodes, selectedNodeId]);

  const activeGraphSelection = useMemo(() => {
    if (selectedGraphNodeId) return selectedGraphNodeId;
    return selectedContext ? `ctx:${selectedContext.id}` : null;
  }, [selectedGraphNodeId, selectedContext]);

  const { graphNodes, graphEdges } = useMemo(() => {
    if (filteredContextNodes.length === 0) {
      return { graphNodes: [], graphEdges: [] };
    }

    const rawEdges: Edge[] = [];
    const cloudMap = new Map<string, string>();
    const productMap = new Map<string, ImpactedProduct>();

    for (const ctx of filteredContextNodes) {
      const mappings = Array.isArray(ctx.linkedCloudMappings)
        ? ctx.linkedCloudMappings
        : [];
      for (const mapping of mappings) {
        const cloudKey = mapping.cloud;
        if (!cloudMap.has(cloudKey)) {
          cloudMap.set(cloudKey, formatProviderName(cloudKey));
        }
        rawEdges.push({
          id: `e-ctx-${ctx.id}-cloud-${cloudKey}`,
          source: `ctx:${ctx.id}`,
          target: `cloud:${cloudKey}`,
        });
      }

      for (const prod of ctx.impactedProducts) {
        productMap.set(prod.slug, prod);
        if (mappings.length > 0) {
          for (const mapping of mappings) {
            const cloudDisplay = formatProviderName(mapping.cloud);
            if (prod.clouds.includes(cloudDisplay)) {
              rawEdges.push({
                id: `e-cloud-${mapping.cloud}-prod-${prod.slug}`,
                source: `cloud:${mapping.cloud}`,
                target: `prod:${prod.slug}`,
              });
            }
          }
        } else {
          rawEdges.push({
            id: `e-ctx-${ctx.id}-prod-${prod.slug}`,
            source: `ctx:${ctx.id}`,
            target: `prod:${prod.slug}`,
          });
        }
      }
    }

    // Deduplicate edges cleanly
    const uniqueEdgeMap = new Map<string, Edge>();
    for (const e of rawEdges) {
      uniqueEdgeMap.set(e.id, e);
    }
    const dedupedEdges = Array.from(uniqueEdgeMap.values());

    // Compute connected subgraph for blast-radius highlighting
    const connectedNodeIds = new Set<string>();
    const connectedEdgeIds = new Set<string>();
    if (activeGraphSelection) {
      connectedNodeIds.add(activeGraphSelection);
      // Forward traversal
      let added = true;
      while (added) {
        added = false;
        for (const e of dedupedEdges) {
          if (connectedNodeIds.has(e.source) && !connectedNodeIds.has(e.target)) {
            connectedNodeIds.add(e.target);
            connectedEdgeIds.add(e.id);
            added = true;
          } else if (
            connectedNodeIds.has(e.source) &&
            connectedNodeIds.has(e.target)
          ) {
            connectedEdgeIds.add(e.id);
          }
        }
      }
      // Backward one hop if user clicked a cloud or product node
      for (const e of dedupedEdges) {
        if (e.target === activeGraphSelection) {
          connectedNodeIds.add(e.source);
          connectedEdgeIds.add(e.id);
        }
      }
    }

    const rawNodes: Array<Node<GraphNodeData>> = [
      ...filteredContextNodes.map((ctx) => {
        const gid = `ctx:${ctx.id}`;
        const isSel = activeGraphSelection === gid;
        const isHigh = connectedNodeIds.has(gid);
        return {
          id: gid,
          type: "enterpriseNode",
          position: { x: 0, y: 0 },
          data: {
            kind: "context" as const,
            label: ctx.title,
            subtitle: `v${ctx.version} · ${ctx.impactCount} products`,
            badgeText: ctx.type,
            contextType: ctx.type,
            selected: isSel,
            highlighted: isHigh && !isSel,
            dimmed: Boolean(activeGraphSelection) && !isHigh,
          },
        };
      }),
      ...Array.from(cloudMap.entries()).map(([provider, display]) => {
        const gid = `cloud:${provider}`;
        const isSel = activeGraphSelection === gid;
        const isHigh = connectedNodeIds.has(gid);
        return {
          id: gid,
          type: "enterpriseNode",
          position: { x: 0, y: 0 },
          data: {
            kind: "cloud" as const,
            label: display,
            subtitle: "Zero-Data-Movement Adapter",
            badgeText: "Cloud",
            selected: isSel,
            highlighted: isHigh && !isSel,
            dimmed: Boolean(activeGraphSelection) && !isHigh,
          },
        };
      }),
      ...Array.from(productMap.values()).map((prod) => {
        const gid = `prod:${prod.slug}`;
        const isSel = activeGraphSelection === gid;
        const isHigh = connectedNodeIds.has(gid);
        return {
          id: gid,
          type: "enterpriseNode",
          position: { x: 0, y: 0 },
          data: {
            kind: "product" as const,
            label: prod.name,
            subtitle: prod.slug,
            badgeText: prod.domain,
            selected: isSel,
            highlighted: isHigh && !isSel,
            dimmed: Boolean(activeGraphSelection) && !isHigh,
          },
        };
      }),
    ];

    const styledEdges: Edge[] = dedupedEdges.map((edge) => {
      const isHighlighted = connectedEdgeIds.has(edge.id);
      return {
        ...edge,
        type: "smoothstep",
        style: {
          stroke: isHighlighted ? "var(--ltm-coral)" : "var(--ltm-grey)",
          strokeWidth: isHighlighted ? 2.2 : 1.2,
          opacity: activeGraphSelection && !isHighlighted ? 0.35 : 1,
        },
      };
    });

    const laidOut = layoutWithDagre(rawNodes, styledEdges);
    return { graphNodes: laidOut.nodes, graphEdges: laidOut.edges };
  }, [filteredContextNodes, activeGraphSelection]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void fitView({ padding: 0.14, duration: 220 });
    }, 60);
    return () => clearTimeout(timer);
  }, [filter, graphNodes.length, fitView]);

  const counts = useMemo(
    () => ({
      ALL: allNodes.length,
      MEANING: allNodes.filter((n) => n.type === "MEANING").length,
      RULE: allNodes.filter((n) => n.type === "RULE").length,
      MEMORY: allNodes.filter((n) => n.type === "MEMORY").length,
    }),
    [allNodes]
  );

  const memoryNodes = useMemo(
    () => allNodes.filter((n) => n.type === "MEMORY"),
    [allNodes]
  );

  function openProposeModal() {
    if (!selectedContext) return;
    setUpdateTitle(selectedContext.title);
    setUpdateDefinition(selectedContext.definition);
    setUpdateOwner(selectedContext.ownerName);
    setUpdateConflictNote(selectedContext.conflictResolutionNote ?? "");
    setUpdateModalOpen(true);
  }

  async function submitContextUpdate(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedContext || savingUpdate) return;
    setSavingUpdate(true);
    setStatusBanner(null);

    try {
      const res = await fetch("/api/context", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          key: selectedContext.key,
          title: updateTitle,
          type: selectedContext.type,
          definition: updateDefinition,
          domain: selectedContext.domain,
          ownerName: updateOwner,
          conflictResolutionNote: updateConflictNote || undefined,
          personaId: activePersona.id,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setStatusBanner(json.error ?? "Failed to update context definition.");
        return;
      }
      setStatusBanner(
        `Published ${json.node.title} v${json.node.version} — propagated across ${json.impactedCount} certified products and logged to the Audit Ledger.`
      );
      setUpdateModalOpen(false);
      await loadContextNodes();
    } finally {
      setSavingUpdate(false);
    }
  }

  function handleGraphNodeClick(_: React.MouseEvent, node: Node<GraphNodeData>) {
    setSelectedGraphNodeId(node.id);
    if (node.id.startsWith("ctx:")) {
      const ctxId = node.id.replace("ctx:", "");
      setSelectedNodeId(ctxId);
      return;
    }
    // If user clicked a cloud or product node, also jump inspector to a linked Context node
    if (node.id.startsWith("cloud:")) {
      const provider = node.id.replace("cloud:", "");
      const linked = filteredContextNodes.find((c) =>
        c.linkedCloudMappings.some((m) => m.cloud === provider)
      );
      if (linked) setSelectedNodeId(linked.id);
    } else if (node.id.startsWith("prod:")) {
      const slug = node.id.replace("prod:", "");
      const linked = filteredContextNodes.find((c) =>
        c.impactedProducts.some((p) => p.slug === slug)
      );
      if (linked) setSelectedNodeId(linked.id);
    }
  }

  return (
    <>
      {/* Header & Top Segmented Filter */}
      <section className="col-span-12 rounded-lg border border-grey bg-white p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-3xl">
            <p className="text-xs font-semibold uppercase tracking-wider text-charcoal">
              Portable Enterprise Context Layer
            </p>
            <h1 className="mt-1 text-2xl font-semibold tracking-tight text-charcoal">
              Context Graph: Meaning, Rules & Memory
            </h1>
            <div className="accent-line-coral mt-3" />
            <p className="mt-3 text-sm leading-relaxed text-charcoal">
              Inspect canonical metric definitions, federated compliance rules,
              and agent execution memory mapped across all connected cloud
              platforms. Click any node to trace its cross-cloud blast radius.
            </p>
          </div>

          <button
            type="button"
            disabled={!selectedContext}
            onClick={openProposeModal}
            className="inline-flex items-center gap-2 rounded-md bg-coral px-4 py-2.5 text-sm font-semibold text-charcoal transition-opacity hover:opacity-90 disabled:opacity-60"
          >
            <BrandIcon name="tune" size={16} />
            <span>Propose Context Update</span>
          </button>
        </div>

        <div className="mt-5 flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap gap-2">
            {(
              [
                { id: "ALL", label: "All Context" },
                { id: "MEANING", label: "Meaning" },
                { id: "RULE", label: "Rules" },
                { id: "MEMORY", label: "Memory" },
              ] as Array<{ id: ContextFilter; label: string }>
            ).map((tab) => {
              const isActive = filter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setFilter(tab.id);
                    setSelectedGraphNodeId(null);
                  }}
                  className={`inline-flex items-center gap-2 rounded-md border px-3.5 py-2 text-xs font-semibold transition-colors ${
                    isActive
                      ? "border-charcoal bg-coral text-charcoal"
                      : "border-grey bg-white text-charcoal hover:border-charcoal"
                  }`}
                >
                  <span>{tab.label}</span>
                  <span className="tabular-nums">({counts[tab.id]})</span>
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="rounded-md bg-aqua px-2.5 py-1 font-semibold text-charcoal">
              Meaning
            </span>
            <span className="rounded-md bg-purple px-2.5 py-1 font-semibold text-white">
              Rules
            </span>
            <span className="rounded-md bg-forest px-2.5 py-1 font-semibold text-white">
              Memory
            </span>
          </div>
        </div>
      </section>

      {statusBanner ? (
        <section className="col-span-12 rounded-lg border border-charcoal bg-white p-4">
          <div className="flex items-center gap-2.5 text-sm font-medium text-charcoal">
            <BrandIcon name="check_circle" size={18} />
            <span>{statusBanner}</span>
          </div>
        </section>
      ) : null}

      {/* 8-Column Interactive React Flow Canvas */}
      <section className="col-span-12 rounded-lg border border-grey bg-white p-3 lg:col-span-8">
        <div className="h-[620px] w-full rounded-md border border-grey bg-white">
          {loading ? (
            <div className="flex h-full items-center justify-center text-sm text-charcoal">
              Loading Context Graph topology...
            </div>
          ) : (
            <ReactFlow
              nodes={graphNodes}
              edges={graphEdges}
              nodeTypes={NODE_TYPES}
              onNodeClick={handleGraphNodeClick}
              fitView
              fitViewOptions={{ padding: 0.16 }}
              minZoom={0.25}
              maxZoom={1.5}
              proOptions={{ hideAttribution: true }}
            >
              <Background color="var(--ltm-grey)" gap={20} size={1} />
              <Controls showInteractive={false} />
            </ReactFlow>
          )}
        </div>
      </section>

      {/* 4-Column Right Inspector Panel */}
      <aside className="col-span-12 flex flex-col justify-between rounded-lg border border-grey bg-white p-6 lg:col-span-4">
        {selectedContext ? (
          <div className="space-y-5">
            <div>
              <div className="flex items-center justify-between gap-2">
                <span
                  className={`rounded-md px-2.5 py-1 text-xs font-semibold uppercase tracking-wider ${getBadgeStyle(
                    "context",
                    selectedContext.type
                  )}`}
                >
                  {selectedContext.type}
                </span>
                <span className="rounded-md border border-grey px-2.5 py-1 text-xs font-semibold text-charcoal tabular-nums">
                  v{selectedContext.version}
                </span>
              </div>

              <h2 className="mt-3 text-xl font-semibold text-charcoal">
                {selectedContext.title}
              </h2>
              <p className="mt-1 text-xs text-charcoal">
                {selectedContext.key} · {selectedContext.domain}
              </p>
              <div className="accent-line-coral mt-3" />

              <p className="mt-3 text-sm leading-relaxed text-charcoal">
                {selectedContext.definition}
              </p>
              <p className="mt-2 text-xs text-charcoal">
                Owner: {selectedContext.ownerName}
              </p>
            </div>

            {selectedContext.conflictResolutionNote ? (
              <div className="rounded-md border border-charcoal p-4">
                <p className="text-xs font-semibold uppercase tracking-wider text-charcoal">
                  Resolved Conflict History
                </p>
                <p className="mt-1.5 text-xs leading-relaxed text-charcoal">
                  {selectedContext.conflictResolutionNote}
                </p>
              </div>
            ) : null}

            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-charcoal">
                Portable Multi-Cloud Expressions
              </p>
              <div className="mt-2.5 space-y-2">
                {selectedContext.linkedCloudMappings.length > 0 ? (
                  selectedContext.linkedCloudMappings.map((mapping, idx) => (
                    <div
                      key={`${mapping.cloud}-${idx}`}
                      className="rounded-md border border-grey p-3 text-xs text-charcoal"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-1 font-semibold">
                        <span className="inline-flex items-center gap-1.5">
                          <BrandIcon name="public" size={14} />
                          <span>{formatProviderName(mapping.cloud)}</span>
                        </span>
                        <span className="break-all text-right">
                          {mapping.table}
                        </span>
                      </div>
                      <pre className="mt-1.5 overflow-x-auto whitespace-pre-wrap break-all rounded-md bg-charcoal p-2.5 text-[11px] text-white">
                        <code>{mapping.expression}</code>
                      </pre>
                    </div>
                  ))
                ) : (
                  <p className="text-xs text-charcoal">
                    Applied globally at agent execution time.
                  </p>
                )}
              </div>
            </div>

            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-charcoal">
                Impacted Certified Products ({selectedContext.impactCount})
              </p>
              <div className="mt-2 space-y-2">
                {selectedContext.impactedProducts.length > 0 ? (
                  selectedContext.impactedProducts.map((prod) => (
                    <Link
                      key={prod.id}
                      href={`/marketplace/${prod.slug}`}
                      className="block rounded-md border border-grey p-3 text-xs text-charcoal hover:border-charcoal"
                    >
                      <p className="font-semibold">{prod.name}</p>
                      <p className="mt-0.5">{prod.clouds.join(" · ")}</p>
                    </Link>
                  ))
                ) : (
                  <p className="text-xs text-charcoal">
                    Enforced dynamically during agent builds.
                  </p>
                )}
              </div>
            </div>

            {selectedContext.type !== "MEMORY" && memoryNodes.length > 0 ? (
              <div>
                <p className="text-xs font-semibold uppercase tracking-wider text-charcoal">
                  Agent Execution Memory Log
                </p>
                <div className="mt-2 space-y-2">
                  {memoryNodes.map((mem) => (
                    <button
                      key={mem.id}
                      type="button"
                      onClick={() => {
                        setSelectedNodeId(mem.id);
                        setSelectedGraphNodeId(`ctx:${mem.id}`);
                      }}
                      className="w-full rounded-md border border-grey p-2.5 text-left text-xs text-charcoal hover:border-charcoal"
                    >
                      <p className="font-semibold">{mem.title}</p>
                      <p className="mt-0.5 line-clamp-2">{mem.definition}</p>
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        ) : (
          <p className="text-sm text-charcoal">
            Select a Context Graph node to inspect its definition and cloud
            mappings.
          </p>
        )}
      </aside>

      {/* Propose Context Update Modal */}
      {updateModalOpen && selectedContext ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Propose Context Update"
          className="fixed inset-0 z-50 flex items-center justify-center bg-charcoal/60 p-4"
        >
          <div className="w-full max-w-xl rounded-lg border border-charcoal bg-white p-6">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wider text-charcoal">
                  Context Governance Change
                </p>
                <h2 className="mt-1 text-xl font-semibold text-charcoal">
                  Propose Context Update
                </h2>
                <div className="accent-line-coral mt-2" />
              </div>
              <button
                type="button"
                onClick={() => setUpdateModalOpen(false)}
                aria-label="Close modal"
                className="rounded-md border border-grey p-1.5 text-charcoal hover:border-charcoal"
              >
                <BrandIcon name="close" size={16} />
              </button>
            </div>

            <div className="mt-4 rounded-md border border-charcoal p-3.5 text-xs text-charcoal">
              <p className="font-semibold tabular-nums">
                Blast Radius Impact: {selectedContext.impactCount} Certified
                Products
              </p>
              <p className="mt-1">
                {selectedContext.impactedProducts.length > 0
                  ? `Impacts ${selectedContext.impactedProducts
                      .map((p) => p.name)
                      .join(", ")} across ${Array.from(
                      new Set(
                        selectedContext.impactedProducts.flatMap((p) => p.clouds)
                      )
                    ).join(", ")}.`
                  : "Propagates across future engineering agent builds."}
              </p>
            </div>

            <form onSubmit={submitContextUpdate} className="mt-4 space-y-3">
              <div>
                <label
                  htmlFor="ctx-title"
                  className="block text-xs font-semibold text-charcoal"
                >
                  Context Title
                </label>
                <input
                  id="ctx-title"
                  type="text"
                  required
                  value={updateTitle}
                  onChange={(e) => setUpdateTitle(e.target.value)}
                  className="mt-1 w-full rounded-md border border-grey px-3 py-2 text-sm text-charcoal focus:border-charcoal focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="ctx-definition"
                  className="block text-xs font-semibold text-charcoal"
                >
                  Canonical Definition
                </label>
                <textarea
                  id="ctx-definition"
                  required
                  rows={3}
                  value={updateDefinition}
                  onChange={(e) => setUpdateDefinition(e.target.value)}
                  className="mt-1 w-full rounded-md border border-grey px-3 py-2 text-sm text-charcoal focus:border-charcoal focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="ctx-owner"
                    className="block text-xs font-semibold text-charcoal"
                  >
                    Context Owner
                  </label>
                  <input
                    id="ctx-owner"
                    type="text"
                    required
                    value={updateOwner}
                    onChange={(e) => setUpdateOwner(e.target.value)}
                    className="mt-1 w-full rounded-md border border-grey px-3 py-2 text-sm text-charcoal focus:border-charcoal focus:outline-none"
                  />
                </div>
                <div>
                  <label
                    htmlFor="ctx-note"
                    className="block text-xs font-semibold text-charcoal"
                  >
                    Conflict Resolution Note
                  </label>
                  <input
                    id="ctx-note"
                    type="text"
                    value={updateConflictNote}
                    onChange={(e) => setUpdateConflictNote(e.target.value)}
                    className="mt-1 w-full rounded-md border border-grey px-3 py-2 text-sm text-charcoal focus:border-charcoal focus:outline-none"
                  />
                </div>
              </div>

              <div className="mt-5 flex justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => setUpdateModalOpen(false)}
                  className="rounded-md border border-grey bg-white px-4 py-2 text-xs font-semibold text-charcoal"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingUpdate}
                  className="rounded-md bg-coral px-4 py-2 text-xs font-semibold text-charcoal disabled:opacity-60"
                >
                  {savingUpdate
                    ? "Publishing Update..."
                    : "Publish Version Update"}
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}
    </>
  );
}

export function ContextGraphWorkspace() {
  return (
    <ReactFlowProvider>
      <ContextGraphInner />
    </ReactFlowProvider>
  );
}
