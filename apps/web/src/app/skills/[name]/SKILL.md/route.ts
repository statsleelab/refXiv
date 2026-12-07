import { getSkill, SKILL_NAMES } from "@/lib/skills";

export const dynamic = "force-static";

export function generateStaticParams() {
  return SKILL_NAMES.map((name) => ({ name }));
}

export async function GET(_req: Request, context: { params: Promise<{ name: string }> }) {
  const { name } = await context.params;
  const body = getSkill(name);
  if (!body) {
    return new Response(`No such skill '${name}'. Available: ${SKILL_NAMES.join(", ")}\n`, {
      status: 404,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  }
  return new Response(body, {
    headers: { "content-type": "text/markdown; charset=utf-8", "access-control-allow-origin": "*" },
  });
}
