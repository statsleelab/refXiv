/** The parts of a successful POST /api/v1/papers response that the submit form reads. */
export type SubmitResponse = {
  alreadyExisted?: boolean;
  canonicalId?: string;
  url?: string;
  paper?: { title?: string | null } | null;
  citationsAudited?: number;
  tasksGenerated?: number;
  fullText?: { available?: boolean } | null;
};

export type SubmitOutcome =
  | { kind: "existing"; url: string; title: string | null; message: string }
  | { kind: "created"; url: string; message: string };

/**
 * What the submit form tells the submitter. A paper RefXiv already has comes back with
 * alreadyExisted: true (HTTP 200) and nothing new is fetched or opened, so it must not read like a
 * fresh ingest.
 */
export function describeSubmitResult(data: SubmitResponse): SubmitOutcome {
  const url = data.url || `/paper/${data.canonicalId ?? ""}`;
  if (data.alreadyExisted) {
    const title = data.paper?.title?.trim() || null;
    return {
      kind: "existing",
      url,
      title,
      message:
        "This paper is already on RefXiv, so nothing new was added. Its existing page keeps the references, tasks and reviews it already has.",
    };
  }
  return {
    kind: "created",
    url,
    message: `Done: ${data.citationsAudited ?? 0} references checked, ${data.tasksGenerated ?? 0} tasks opened, full text ${
      data.fullText?.available ? "available" : "NOT available (reviews cannot count yet)"
    }. Opening the paper page…`,
  };
}
