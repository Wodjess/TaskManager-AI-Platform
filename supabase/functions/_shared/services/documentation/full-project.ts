import { fetchBranches, fetchRepos, type GitProvider } from "../git/index.ts";

const SUPPORTED_EXTENSIONS = [".cs", ".py", ".js", ".jsx", ".ts", ".tsx", ".sh"];

export async function processFullProjectDocumentation({
  jobId,
  gitProvider,
  supabase,
  workspaceId,
}: {
  jobId: string;
  gitProvider: GitProvider;
  supabase: any;
  workspaceId: string | null;
}): Promise<void> {
  try {
    console.log(`Fetching all projects from ${gitProvider.type}...`);

    const allProjects = await fetchRepos(gitProvider);
    console.log(`Found ${allProjects.length} projects`);

    const allFiles: Array<{
      repo_name: string;
      branch_name: string;
      file_path: string;
    }> = [];

    for (const project of allProjects) {
      try {
        const branches = await fetchBranches(gitProvider, project.full_name || project.name);
        const defaultBranch = branches.find((b) => b.name === project.default_branch) || branches[0];
        const branchName = defaultBranch?.name || "main";

        let tree: any[] = [];

        if (gitProvider.type === "gitlab") {
          const treeResponse = await fetch(
            `${gitProvider.baseUrl}/api/v4/projects/${encodeURIComponent(project.full_name || project.name)}/repository/tree?ref=${branchName}&recursive=true&per_page=1000`,
            {
              headers: {
                "PRIVATE-TOKEN": gitProvider.token,
                "Content-Type": "application/json",
              },
            },
          );

          if (!treeResponse.ok) {
            console.log(`Skipping project ${project.name}: ${treeResponse.status}`);
            continue;
          }

          tree = await treeResponse.json();
        } else {
          const treeResponse = await fetch(
            `${gitProvider.baseUrl}/repos/${project.full_name}/git/trees/${branchName}?recursive=1`,
            {
              headers: {
                Authorization: `token ${gitProvider.token}`,
                Accept: "application/vnd.github.v3+json",
              },
            },
          );

          if (!treeResponse.ok) {
            console.log(`Skipping project ${project.name}: ${treeResponse.status}`);
            continue;
          }

          const treeData = await treeResponse.json();
          tree = (treeData.tree || []).map((item: any) => ({
            path: item.path,
            type: item.type === "blob" ? "blob" : "tree",
          }));
        }

        const supportedFiles = tree.filter((item: any) => {
          if (item.type !== "blob") return false;
          return SUPPORTED_EXTENSIONS.some((ext) => item.path.endsWith(ext));
        });

        console.log(`Project ${project.name}: ${supportedFiles.length} supported files`);

        for (const file of supportedFiles) {
          allFiles.push({
            repo_name: project.name,
            branch_name: branchName,
            file_path: file.path,
          });
        }
      } catch (error) {
        console.error(`Error processing project ${project.name}:`, error);
      }
    }

    console.log(`Total files to process: ${allFiles.length}`);

    await supabase
      .from("documentation_updates")
      .update({
        status: "processing",
        total_files: allFiles.length,
        details: [{ status: "found", message: `Найдено ${allFiles.length} файлов для обработки` }],
      })
      .eq("id", jobId);

    const batchSize = 100;
    for (let i = 0; i < allFiles.length; i += batchSize) {
      const batch = allFiles.slice(i, i + batchSize).map((file) => ({
        job_id: jobId,
        repo_name: file.repo_name,
        branch_name: file.branch_name,
        file_path: file.file_path,
        status: "pending",
        workspace_id: workspaceId,
      }));

      const { error } = await supabase.from("documentation_queue").insert(batch);

      if (error) {
        console.error("Error inserting queue batch:", error);
      }
    }

    console.log(`Added ${allFiles.length} files to documentation queue`);
  } catch (error) {
    console.error("Error in processFullProjectDocumentation:", error);

    await supabase
      .from("documentation_updates")
      .update({
        status: "error",
        details: [{ status: "error", message: error instanceof Error ? error.message : "Unknown error" }],
      })
      .eq("id", jobId);
  }
}
