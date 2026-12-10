import type { Metadata } from "next";
import Link from "next/link";

import { createProjectAction } from "@/app/projects/actions";
import {
  addSbuMemberAction,
  createGroupAction,
  removeSbuMemberAction,
  renameSbuAction,
  renewSbuInvitationAction,
  setSbuRoleAction,
} from "@/app/sbus/actions";
import { ActionForm } from "@/components/action-form";
import { DeliveryChoice } from "@/components/delivery-choice";
import { Badge, Empty, Field, List, Notice, Section, Select, TextArea } from "@/components/fields";
import { ProjectAvatar } from "@/components/project-avatar";
import { ColorChoice, LeadChoice } from "@/components/project-fields";
import { ProjectKeyFields } from "@/components/project-key-fields";
import { ESTIMATE_UNIT_LABELS, TEMPLATE_LABELS } from "@/components/project-labels";
import { Page } from "@/components/signed-in-page";
import { isEmailEnabled } from "@/config/runtime";
import { requirePageAccount } from "@/http/current-actor";
import { loadSbuPage, pageId } from "@/http/page-data";
import { ESTIMATE_UNITS, PROJECT_COLORS, PROJECT_TEMPLATES } from "@/modules/permissions/project-permissions";

export const metadata: Metadata = { title: "SBU" };

const backLink = (
  <Link href="/sbus" className="text-link mb-2 inline-block text-sm">
    All SBUs
  </Link>
);

/**
 * An SBU (Phase 4): the projects the reader can browse, and for its admins and organization admins
 * the members, groups, invitations and settings their permissions allow.
 */
export default async function SbuPage({ params }: { params: Promise<{ sbuId: string }> }) {
  const { actor, account } = await requirePageAccount();
  const { sbu, members, groups, projects } = await loadSbuPage(
    actor,
    pageId((await params).sbuId),
  );
  const may = new Set<string>(sbu.permissions);
  const id = <input type="hidden" name="sbuId" value={sbu.id} />;
  const activeMembers = (members ?? []).filter((member) => member.status === "active");

  return (
    <Page
      title={sbu.name}
      before={backLink}
      sidebar={account.permissions.includes("sbus.manage") ? "admin" : undefined}
    >
      {may.has("sbu.view-audit") && (
        <p>
          <Link href={`/sbus/${sbu.id}/audit`} className="text-link">
            Audit log of this SBU
          </Link>
        </p>
      )}
      <Section title="Projects">
        {projects.length === 0 ? (
          <Empty>No projects you can open in this SBU.</Empty>
        ) : (
          <List label="Projects">
            {projects.map((project) => (
              <li key={project.id} className="flex items-center gap-3 px-4 py-2.5">
                <ProjectAvatar projectKey={project.key} color={project.color} size={28} />
                <Link href={`/projects/${project.key}`} className="text-link font-medium">
                  {project.name}
                </Link>
                <span className="text-sm text-muted">{project.key}</span>
              </li>
            ))}
          </List>
        )}
      </Section>

      {may.has("sbu.create-project") && (
        <Section title="Create a project">
          <p className="text-sm text-muted">
            This SBU&apos;s members become Members of the project, and its administrators always
            administer it. You can change who has access afterwards.
          </p>
          <ActionForm action={createProjectAction} submit="Create project">
            {id}
            <ProjectKeyFields />
            <Select label="Template" name="template" defaultValue="scrum">
              {PROJECT_TEMPLATES.map((template) => (
                <option key={template} value={template}>
                  {TEMPLATE_LABELS[template].name}: {TEMPLATE_LABELS[template].hint}
                </option>
              ))}
            </Select>
            <Select label="Estimates" name="estimateUnit" defaultValue="points">
              {ESTIMATE_UNITS.map((unit) => (
                <option key={unit} value={unit}>
                  {ESTIMATE_UNIT_LABELS[unit]}
                </option>
              ))}
            </Select>
            <LeadChoice
              people={activeMembers.map((member) => ({
                id: member.userId,
                name: member.name,
                email: member.email,
              }))}
              selected={account.id}
            />
            <ColorChoice selected={PROJECT_COLORS[projects.length % PROJECT_COLORS.length]} />
            <TextArea
              label="Description"
              name="description"
              required={false}
              maxLength={2000}
            />
          </ActionForm>
        </Section>
      )}

      {members && (
        <Section title="Members">
          {members.length === 0 && <Empty>No members yet.</Empty>}
          <ul className="space-y-3">
            {members.map((member) => {
              const person = (
                <>
                  {id}
                  <input type="hidden" name="userId" value={member.userId} />
                </>
              );
              return (
                <li
                  key={member.userId}
                  aria-label={member.name}
                  className="rounded-lg border border-line p-4"
                >
                  <p className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{member.name}</span>
                    <span className="break-all text-sm text-muted">{member.email}</span>
                    {member.role === "admin" && <Badge kind="accent">SBU administrator</Badge>}
                    {member.status !== "active" && <Badge>{member.status}</Badge>}
                  </p>
                  {may.has("sbu.manage-members") && (
                    <div className="flex flex-wrap items-start gap-x-4">
                      {member.status === "invited" && (
                        <ActionForm action={renewSbuInvitationAction} submit="Make a new invitation">
                          {person}
                          <DeliveryChoice emailEnabled={isEmailEnabled()} />
                        </ActionForm>
                      )}
                      {(member.status === "active" || member.role === "admin") && (
                        <ActionForm
                          action={setSbuRoleAction}
                          submit={
                            member.role === "admin"
                              ? "Remove SBU administrator"
                              : "Make SBU administrator"
                          }
                        >
                          {person}
                          <input
                            type="hidden"
                            name="role"
                            value={member.role === "admin" ? "member" : "admin"}
                          />
                        </ActionForm>
                      )}
                      {may.has("sbu.review-access") ? (
                        <p className="my-4">
                          <Link
                            href={`/sbus/${sbu.id}/people/${member.userId}`}
                            className="text-link text-sm"
                          >
                            Review access or remove
                          </Link>
                        </p>
                      ) : (
                        <ActionForm
                          action={removeSbuMemberAction}
                          submit="Remove from SBU"
                          hideWhenDone
                        >
                          {person}
                        </ActionForm>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          {may.has("sbu.manage-members") && (
            <>
              <h3 className="mt-6 font-semibold">Add or invite someone</h3>
              <Notice kind="info">
                Someone who already has an account is added at once. Anyone else is invited and
                joins when they accept.
              </Notice>
              <ActionForm action={addSbuMemberAction} submit="Add or invite">
                {id}
                <Field label="Name" name="name" maxLength={100} />
                <Field label="Email" name="email" type="email" maxLength={254} />
                <DeliveryChoice emailEnabled={isEmailEnabled()} />
              </ActionForm>
            </>
          )}
        </Section>
      )}

      {groups && (
        <Section title="Groups">
          {groups.length === 0 ? (
            <Empty>No groups in this SBU yet.</Empty>
          ) : (
            <List label="Groups">
              {groups.map((group) => (
                <li key={group.id} className="px-4 py-2.5">
                  <Link href={`/groups/${group.id}`} className="text-link font-medium">
                    {group.name}
                  </Link>{" "}
                  <span className="text-sm text-muted">
                    {group.memberCount} {group.memberCount === 1 ? "member" : "members"}
                  </span>
                </li>
              ))}
            </List>
          )}
          <ActionForm action={createGroupAction} submit="Create group">
            {id}
            <Field label="Group name" name="name" maxLength={100} />
          </ActionForm>
        </Section>
      )}

      {may.has("sbu.manage-settings") && (
        <Section title="Settings">
          <ActionForm action={renameSbuAction} submit="Rename SBU">
            {id}
            <input type="hidden" name="version" value={sbu.version} />
            <Field label="SBU name" name="name" defaultValue={sbu.name} maxLength={100} />
          </ActionForm>
        </Section>
      )}
    </Page>
  );
}
