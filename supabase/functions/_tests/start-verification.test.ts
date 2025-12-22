import { assertEquals } from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { createStartVerificationHandler } from "../_shared/routers/start-verification.ts";

Deno.test("start-verification returns error payload when required fields missing", async () => {
  const handler = createStartVerificationHandler();
  const request = new Request("http://localhost", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });

  const response = await handler(request);
  const payload = await response.json();

  assertEquals(response.status, 500);
  assertEquals(payload.error, "Missing required parameters: repo, commitSha, or taskDescription");
});

Deno.test("start-verification keeps success contract", async () => {
  Deno.env.set("SUPABASE_URL", "https://example.supabase.co");
  Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "service-role-key");

  const handler = createStartVerificationHandler({
    createVerificationJob: async () =>
      ({
        id: "job-123",
      }) as any,
    getWorkspaceSecrets: async () => ({ GITHUB_TOKEN: "token" }),
    determineGitProvider: () => ({ type: "github", token: "token", baseUrl: "https://api.github.com" }),
  });

  const request = new Request("http://localhost", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      repo: "org/repo",
      commitSha: "abc123",
      taskDescription: "Do the thing",
      workspaceId: "workspace-1",
    }),
  });

  const response = await handler(request);
  const payload = await response.json();

  assertEquals(response.status, 202);
  assertEquals(payload, {
    jobId: "job-123",
    status: "pending",
    message: "Verification started in background",
  });

  Deno.env.delete("SUPABASE_URL");
  Deno.env.delete("SUPABASE_SERVICE_ROLE_KEY");
});
