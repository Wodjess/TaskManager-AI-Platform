import { assertEquals } from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { createFullProjectDocumentationHandler } from "../_shared/routers/full-project-documentation.ts";

Deno.test("full-project-documentation returns 400 when no auth", async () => {
  Deno.env.set("SUPABASE_URL", "https://example.supabase.co");
  Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "service-role-key");

  const handler = createFullProjectDocumentationHandler();
  const request = new Request("http://localhost", { method: "POST" });

  const response = await handler(request);
  const payload = await response.json();

  assertEquals(response.status, 400);
  assertEquals(
    payload.error,
    "No Git provider configured for this workspace. Please configure GITLAB_TOKEN+GITLAB_URL or GITHUB_TOKEN in workspace secrets.",
  );

  Deno.env.delete("SUPABASE_URL");
  Deno.env.delete("SUPABASE_SERVICE_ROLE_KEY");
});

Deno.test("full-project-documentation keeps success contract", async () => {
  Deno.env.set("SUPABASE_URL", "https://example.supabase.co");
  Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "service-role-key");

  const handler = createFullProjectDocumentationHandler({
    createSupabaseClient: () =>
      ({
        from: () => ({
          insert: () => ({
            select: () => ({
              single: () => Promise.resolve({ data: { id: "doc-job-1" }, error: null }),
            }),
          }),
        }),
      }) as any,
    getWorkspaceContextFromToken: async () =>
      ({
        workspaceId: "workspace-1",
        gitProvider: { type: "github", token: "token", baseUrl: "https://api.github.com" },
      }) as any,
  });

  const request = new Request("http://localhost", {
    method: "POST",
    headers: { Authorization: "Bearer test-token" },
  });

  const response = await handler(request);
  const payload = await response.json();

  assertEquals(response.status, 200);
  assertEquals(payload, {
    success: true,
    job_id: "doc-job-1",
    message: "Полное сканирование проекта запущено. Это может занять несколько часов.",
  });

  Deno.env.delete("SUPABASE_URL");
  Deno.env.delete("SUPABASE_SERVICE_ROLE_KEY");
});
