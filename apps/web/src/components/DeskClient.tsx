"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import type { PaperRecord, ReviewTask, TaskLease } from "@/lib/types";
import { CopyCommandButton } from "./CopyCommandButton";
import { FileText, Play } from "lucide-react";

interface DeskItem {
  task: ReviewTask;
  paper: PaperRecord;
  activeLeases: TaskLease[];
  completedReviews: number;
}

export function DeskClient({ initialTasks }: { initialTasks: DeskItem[] }) {
  const [tasks, setTasks] = useState<DeskItem[]>(initialTasks);
  const [typeFilter, setTypeFilter] = useState<string>("all");
  const [domainFilter, setDomainFilter] = useState<string>("All");
  const [handle, setHandle] = useState<string>("web-reviewer");
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  const domains = useMemo(() => {
    const set = new Set<string>();
    for (const item of tasks) {
      for (const d of item.paper.domains) set.add(d);
    }
    return ["All", ...Array.from(set).sort()];
  }, [tasks]);

  const filtered = useMemo(() => {
    return tasks.filter((item) => {
      if (typeFilter !== "all" && item.task.taskType !== typeFilter) return false;
      if (domainFilter !== "All" && !item.paper.domains.includes(domainFilter)) return false;
      return true;
    });
  }, [tasks, typeFilter, domainFilter]);

  async function claimLease(taskId: string) {
    setStatusNotice(null);
    const res = await fetch("/api/v1/desk/next", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        handle: handle.trim() || "web-reviewer",
        agentName: "web-desk",
        modelId: "human-expert",
        taskId,
      }),
    });
    const json = await res.json();
    if (!res.ok) {
      setStatusNotice(`Could not claim lease: ${json.error || "Unknown error"}`);
      return;
    }
    setStatusNotice(`Lease ${json.lease.id} active for 15 minutes on ${json.task.slug}.`);
    const refreshRes = await fetch("/api/v1/desk/tasks", { cache: "no-store" });
    if (refreshRes.ok) {
      const refreshed = await refreshRes.json();
      setTasks(refreshed.tasks);
    }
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
            onClick={() => setTypeFilter(tt)}
          >
            {tt === "all" ? "All Task Types" : tt}
          </button>
        ))}

        <select
          className="select"
          value={domainFilter}
          onChange={(e) => setDomainFilter(e.target.value)}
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
          placeholder="Your GitHub handle"
          value={handle}
          onChange={(e) => setHandle(e.target.value)}
          aria-label="GitHub handle for claiming lease"
        />
      </div>

      {statusNotice && (
        <div
          id="desk-status-notice"
          style={{
            background: "var(--accent-primary-soft)",
            border: "1px solid #b8cbe6",
            padding: "10px 14px",
            borderRadius: "var(--radius-sm)",
            fontSize: "13px",
            color: "var(--accent-primary)",
          }}
        >
          {statusNotice}
        </div>
      )}

      <div className="stack-md">
        {filtered.map(({ task, paper, activeLeases, completedReviews }) => (
          <article key={task.id} className="card">
            <div className="row-between" style={{ marginBottom: "8px" }}>
              <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center" }}>
                <span className="badge badge-accent">{task.taskType}</span>
                <span className={`badge ${task.status === "covered" ? "badge-verified" : "badge-warn"}`}>
                  {task.status}
                </span>
                <span className="badge badge-neutral">
                  {task.blindRequired ? "identity-blind" : "unblinded-repro"}
                </span>
                <span className="font-mono" style={{ fontSize: "12px", fontWeight: 600 }}>
                  {task.pointsBase} pts
                </span>
                <span className="font-mono muted" style={{ fontSize: "12px" }}>
                  · {activeLeases.length} active lease{activeLeases.length === 1 ? "" : "s"} · {completedReviews} review{completedReviews === 1 ? "" : "s"}
                </span>
              </div>

              <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                <CopyCommandButton
                  text={`Read ${typeof window !== "undefined" ? window.location.origin : "https://refxiv.org"}/t/${task.slug}/agent.txt and follow it.`}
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
                  <Play size={12} /> Claim Lease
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
      </div>
    </div>
  );
}
