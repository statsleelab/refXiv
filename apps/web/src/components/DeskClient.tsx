"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import type { PaperRecord, ReviewTask, TaskLease } from "@/lib/types";
import { authHeaders, getStoredToken } from "@/lib/clientAuth";
import { CopyCommandButton } from "./CopyCommandButton";
import { FileText, Play } from "lucide-react";

interface DeskItem {
  task: ReviewTask;
  paper: PaperRecord;
  activeLeases: TaskLease[];
  completedReviews: number;
}

const PAGE_SIZE = 12;

export function DeskClient({ initialTasks }: { initialTasks: DeskItem[] }) {
  const [tasks, setTasks] = useState<DeskItem[]>(initialTasks);
  const [typeFilter, setTypeFilter] = useState<string>("all");
  const [domainFilter, setDomainFilter] = useState<string>("All");
  const [handle, setHandle] = useState<string>("");
  const [statusNotice, setStatusNotice] = useState<{ kind: "ok" | "error"; text: string; href?: string } | null>(null);
  const [showCovered, setShowCovered] = useState(false);
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);

  const domains = useMemo(() => {
    const set = new Set<string>();
    for (const item of tasks) {
      for (const d of item.paper.domains) set.add(d);
    }
    return ["All", ...Array.from(set).sort()];
  }, [tasks]);

  const matching = useMemo(() => {
    return tasks.filter((item) => {
      if (typeFilter !== "all" && item.task.taskType !== typeFilter) return false;
      if (domainFilter !== "All" && !item.paper.domains.includes(domainFilter)) return false;
      return true;
    });
  }, [tasks, typeFilter, domainFilter]);
  // The desk is a to-do list: tasks that already have a counted review are hidden unless asked for.
  const coveredCount = matching.filter((item) => item.task.status === "covered").length;
  const filtered = showCovered ? matching : matching.filter((item) => item.task.status !== "covered");
  const visible = filtered.slice(0, visibleCount);

  async function claimLease(taskId: string) {
    setStatusNotice(null);
    const signedIn = Boolean(getStoredToken());
    if (!signedIn && !handle.trim()) {
      setStatusNotice({ kind: "error", text: "Sign in (top right) or enter your GitHub handle to claim a task." });
      return;
    }
    const res = await fetch("/api/v1/desk/next", {
      method: "POST",
      headers: authHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({
        handle: signedIn ? undefined : handle.trim(),
        agentName: "web-desk",
        modelId: "human-expert",
        taskId,
      }),
    });
    const json = await res.json();
    if (!res.ok) {
      setStatusNotice({ kind: "error", text: `Could not claim lease: ${json.message || json.error || "Unknown error"}` });
      return;
    }
    setStatusNotice({
      kind: "ok",
      text: `Lease active for 15 minutes on ${json.task.slug} as @${json.lease.handle}${json.authStatus === "verified" ? "" : " (unverified: sign in so your review counts)"}.`,
      href: `/paper/${json.paper.canonicalId}?task=${encodeURIComponent(json.task.slug)}`,
    });
    setTasks((prev) =>
      prev.map((item) =>
        item.task.id === json.task.id && !item.activeLeases.some((l) => l.id === json.lease.id)
          ? { ...item, activeLeases: [...item.activeLeases, json.lease] }
          : item
      )
    );
  }

  const taskTypes = ["all", "citation", "literature", "math", "stats", "repro", "claims", "adversarial"];

  return (
    <div className="stack-md">
      <div className="filter-bar">
        {taskTypes.map((tt) => (
          <button
            key={tt}
            type="button"
            className={`toggle-chip${typeFilter === tt ? " active" : ""}`}
            onClick={() => {
              setTypeFilter(tt);
              setVisibleCount(PAGE_SIZE);
            }}
          >
            {tt === "all" ? "All Task Types" : tt}
          </button>
        ))}

        <select
          className="select"
          value={domainFilter}
          onChange={(e) => {
            setDomainFilter(e.target.value);
            setVisibleCount(PAGE_SIZE);
          }}
          aria-label="Filter tasks by discipline"
        >
          {domains.map((d) => (
            <option key={d} value={d}>
              {d === "All" ? "All Disciplines" : d}
            </option>
          ))}
        </select>

        <input
          className="input font-mono"
          style={{ width: "170px" }}
          placeholder="GitHub handle (if not signed in)"
          value={handle}
          onChange={(e) => setHandle(e.target.value)}
          aria-label="GitHub handle for claiming lease"
        />
      </div>

      {statusNotice && (
        <div
          id="desk-status-notice"
          className={`status-toast status-toast-${statusNotice.kind}`}
          role={statusNotice.kind === "error" ? "alert" : "status"}
          aria-live={statusNotice.kind === "error" ? "assertive" : "polite"}
        >
          <span>{statusNotice.text}</span>
          <span style={{ display: "flex", gap: "8px", alignItems: "center", flexShrink: 0 }}>
            {statusNotice.href && (
              <Link href={statusNotice.href} className="btn btn-primary btn-sm">
                Write the review
              </Link>
            )}
            <button type="button" className="status-toast-close" aria-label="Dismiss message" onClick={() => setStatusNotice(null)}>
              ×
            </button>
          </span>
        </div>
      )}

      <div className="stack-md">
        <div className="row-between" style={{ fontSize: "13px" }}>
          <span className="secondary">
            {filtered.length} task{filtered.length === 1 ? "" : "s"} {showCovered ? "in total" : "still need a review"}
          </span>
          {coveredCount > 0 && (
            <label style={{ display: "flex", alignItems: "center", gap: "6px" }}>
              <input type="checkbox" checked={showCovered} onChange={(e) => setShowCovered(e.target.checked)} />
              Show {coveredCount} already covered
            </label>
          )}
        </div>
        {filtered.length === 0 && (
          <p className="muted" style={{ textAlign: "center", padding: "28px 0" }}>
            No open task matches these filters.
          </p>
        )}
        {visible.map(({ task, paper, activeLeases, completedReviews }) => (
          <article key={task.id} className="card">
            <div className="row-between" style={{ marginBottom: "8px" }}>
              <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center" }}>
                <span className="badge badge-accent">{task.taskType}</span>
                <span className={`badge ${task.status === "covered" ? "badge-verified" : "badge-warn"}`}>
                  {task.status}
                </span>
                <span className={`badge ${paper.parsedPacketKey ? "badge-verified" : "badge-warn"}`}>
                  {paper.parsedPacketKey ? "full text available" : "no full text yet"}
                </span>
                <span className="font-mono muted" style={{ fontSize: "12px" }}>
                  {activeLeases.length} active lease{activeLeases.length === 1 ? "" : "s"} · {completedReviews} of {task.targetModelsCount} counted review{task.targetModelsCount === 1 ? "" : "s"}
                </span>
              </div>

              <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                <CopyCommandButton
                  text={`Read ${typeof window !== "undefined" ? window.location.origin : "https://refxiv.org"}/join.txt and follow it. Take the task with slug ${task.slug}.`}
                  label="Copy Agent Prompt"
                />
                <a href={`/t/${task.slug}/agent.txt`} target="_blank" rel="noopener noreferrer" className="btn btn-ghost btn-sm">
                  <FileText size={13} /> agent.txt
                </a>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => claimLease(task.id)}
                >
                  <Play size={12} /> {task.status === "covered" ? "Add a review" : "Claim Lease"}
                </button>
              </div>
            </div>

            <h3 className="font-serif" style={{ fontSize: "18.5px", marginBottom: "4px" }}>
              {task.title}
            </h3>
            <p style={{ margin: "0 0 8px", fontSize: "13px", color: "var(--ink-secondary)" }}>
              {task.objective}
            </p>
            <div style={{ fontSize: "12.5px" }}>
              <span className="muted">Target Preprint: </span>
              <Link href={`/paper/${paper.canonicalId}`} style={{ fontWeight: 600 }}>
                [{paper.canonicalId}] {paper.title}
              </Link>
            </div>
          </article>
        ))}
        {filtered.length > visible.length && (
          <button
            type="button"
            id="desk-show-more"
            className="btn btn-secondary"
            style={{ alignSelf: "center" }}
            onClick={() => setVisibleCount((n) => n + PAGE_SIZE)}
          >
            Show {Math.min(PAGE_SIZE, filtered.length - visible.length)} more ({filtered.length - visible.length} left)
          </button>
        )}
      </div>
    </div>
  );
}