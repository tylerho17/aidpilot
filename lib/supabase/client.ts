import { createBrowserClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";

const notConfiguredError = {
  name: "SupabaseConfigurationError",
  message: "Supabase is not configured.",
  code: "SUPABASE_NOT_CONFIGURED",
};

function disabledQueryBuilder() {
  const result = { data: null, error: notConfiguredError };
  const builder: Record<string, unknown> = {};
  const chain = () => builder;

  for (const method of [
    "select",
    "insert",
    "update",
    "delete",
    "upsert",
    "eq",
    "neq",
    "in",
    "like",
    "order",
    "limit",
    "single",
    "maybeSingle",
  ]) {
    builder[method] = chain;
  }

  builder.then = (resolve: (value: typeof result) => unknown, reject?: (reason: unknown) => unknown) =>
    Promise.resolve(result).then(resolve, reject);

  return builder;
}

function createDisabledClient(): SupabaseClient {
  const storageResult = { data: null, error: notConfiguredError };
  return {
    auth: {
      getSession: async () => ({ data: { session: null }, error: null }),
      getUser: async () => ({ data: { user: null }, error: null }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
      signInWithPassword: async () => ({ data: { user: null, session: null }, error: notConfiguredError }),
      signUp: async () => ({ data: { user: null, session: null }, error: notConfiguredError }),
      signOut: async () => ({ error: null }),
    },
    from: () => disabledQueryBuilder(),
    rpc: async () => storageResult,
    storage: {
      from: () => ({
        list: async () => storageResult,
        upload: async () => storageResult,
        remove: async () => storageResult,
        createSignedUrl: async () => storageResult,
      }),
    },
  } as unknown as SupabaseClient;
}

export function createClient(): SupabaseClient {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!url || !key) {
    return createDisabledClient();
  }

  return createBrowserClient(url, key);
}
