import { createClient, type SupabaseClient } from "@supabase/supabase-js";

export function isSupabaseConfigured(): boolean {
  return Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
}

let cachedClient: SupabaseClient | null = null;

export function getSupabaseAdmin(): SupabaseClient | null {
  if (!isSupabaseConfigured()) return null;
  if (!cachedClient) {
    cachedClient = createClient(
      process.env.SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!,
      { auth: { persistSession: false } }
    );
  }
  return cachedClient;
}

/**
 * Production Supabase RPC helpers matching supabase/migrations/002_refxiv_rpcs.sql.
 * When SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY are unset, RefXiv operates seamlessly
 * on the built-in local SQLite backend while keeping the exact same API surface.
 */
export async function claimSupabaseLease(params: {
  taskId: string;
  handle: string;
  agentName: string;
  modelId: string;
  modelFamily: string;
}) {
  const client = getSupabaseAdmin();
  if (!client) return null;
  const { data, error } = await client.rpc("refxiv_claim_lease", {
    p_task_id: params.taskId,
    p_handle: params.handle,
    p_agent_name: params.agentName,
    p_model_id: params.modelId,
    p_model_family: params.modelFamily,
  });
  if (error) throw error;
  return data as Record<string, unknown>;
}
