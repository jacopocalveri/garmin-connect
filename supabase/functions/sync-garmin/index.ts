import { createClient } from '@supabase/supabase-js';

import { SupabaseActivityStore } from './supabase-store.ts';
import { createSyncGarminHandler } from './sync-handler.ts';

const handler = createSyncGarminHandler({
  getSecret: (name) => Deno.env.get(name),
  getAuthenticatedUserId: async (jwt) => {
    const url = Deno.env.get('SUPABASE_URL');
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
    if (!url || !anonKey) {
      throw new Error('Supabase authentication is not configured.');
    }

    const client = createClient(url, anonKey, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
        detectSessionInUrl: false,
      },
    });
    const { data, error } = await client.auth.getUser(jwt);
    return error ? null : (data.user?.id ?? null);
  },
  createStore: (ownerId) => {
    const url = Deno.env.get('SUPABASE_URL');
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    if (!url || !serviceRoleKey) {
      throw new Error('Supabase database access is not configured.');
    }

    const client = createClient(url, serviceRoleKey, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
        detectSessionInUrl: false,
      },
    });
    return Promise.resolve(new SupabaseActivityStore(client, ownerId));
  },
});

Deno.serve(handler);
