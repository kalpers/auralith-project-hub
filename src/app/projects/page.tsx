import type { Metadata } from "next";
import Link from "next/link";

import { Empty, List, Section } from "@/components/fields";
import { ProjectAvatar } from "@/components/project-avatar";
import { Page } from "@/components/signed-in-page";
import { requirePageAccount } from "@/http/current-actor";
import { loadProjectsPage } from "@/http/page-data";

export const metadata: Metadata = { title: "Projects" };

/** The projects the reader can browse, by SBU (Phase 4 D21). */
export default async function ProjectsPage() {
  const { actor } = await requirePageAccount();
  const { projects, sbus } = await loadProjectsPage(actor);
  const bySbu = new Map<string, { name: string; projects: typeof projects }>();
  for (const project of projects) {
    const entry = bySbu.get(project.sbuId) ?? { name: project.sbuName, projects: [] };
    entry.projects.push(project);
    bySbu.set(project.sbuId, entry);
  }
  const creatable = sbus.filter((sbu) => sbu.mayCreateProject);

  return (
    <Page title="Projects" width="wide">
      {projects.length === 0 && <Empty>No projects you can open yet.</Empty>}
      {[...bySbu.entries()].map(([sbuId, sbu]) => (
        <section key={sbuId} className="mb-8">
          <h2 className="mb-3 text-lg font-semibold">
            <Link href={`/sbus/${sbuId}`} className="hover:underline">
              {sbu.name}
            </Link>
          </h2>
          <List label={`Projects in ${sbu.name}`}>
            {sbu.projects.map((project) => (
              <li key={project.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <ProjectAvatar projectKey={project.key} color={project.color} />
                <div className="min-w-0">
                  <Link href={`/projects/${project.key}`} className="text-link font-medium">
                    {project.name}
                  </Link>
                  <p className="text-sm text-muted">
                    {project.key} · Lead: {project.leadName}
                  </p>
                </div>
              </li>
            ))}
          </List>
        </section>
      ))}
      {creatable.length > 0 && (
        <Section title="Create a project">
          <p className="mb-2 text-sm">Projects are created from their SBU&apos;s page:</p>
          <ul className="text-link list-inside list-disc text-sm">
            {creatable.map((sbu) => (
              <li key={sbu.id}>
                <Link href={`/sbus/${sbu.id}`}>{sbu.name}</Link>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </Page>
  );
}
