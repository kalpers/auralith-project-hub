import type { Metadata } from "next";
import type { ReactNode } from "react";

import {
  setProjectRoleAction,
  setRolePermissionsAction,
  updateProjectAction,
} from "@/app/projects/actions";
import { ActionForm } from "@/components/action-form";
import { Badge, Checkbox, Field, Notice, Section, Select, TextArea } from "@/components/fields";
import { PeopleSearch } from "@/components/people-search";
import { ColorChoice, LeadChoice } from "@/components/project-fields";
import { ESTIMATE_UNIT_LABELS, PERMISSION_LABELS, ROLE_LABELS } from "@/components/project-labels";
import { SettingsTabs } from "@/components/settings-tabs";
import { Page } from "@/components/signed-in-page";
import { requirePageAccount } from "@/http/current-actor";
import { loadProjectSettingsPage, pageKey, pageText } from "@/http/page-data";
import {
  ADJUSTABLE_ROLES,
  ESTIMATE_UNITS,
  PROJECT_ROLES,
  ROLE_OPTIONS,
  type ProjectPrincipal,
  type ProjectRole,
} from "@/modules/permissions/project-permissions";

export const metadata: Metadata = { title: "Project settings" };

const principalKey = (principal: ProjectPrincipal) => `${principal.type}:${principal.id}`;
const KIND: Record<ProjectPrincipal["type"], string> = {
  user: "Person",
  group: "Group",
  sbu: "SBU",
};

/** Details, access and roles, for people who administer the project (D14, D18, D19, D22). */
export default async function ProjectSettingsPage({
  params,
  searchParams,
}: {
  params: Promise<{ key: string }>;
  searchParams: Promise<{ find?: string | string[] }>;
}) {
  const { actor } = await requirePageAccount();
  const find = pageText((await searchParams).find);
  const { project, access, leads, people } = await loadProjectSettingsPage(
    actor,
    pageKey((await params).key),
    find,
  );
  const held = new Set(access.entries.map((entry) => principalKey(entry.principal)));

  // Another SBU gets Viewer or Member only (1.4).
  const rolesFor = (principal: ProjectPrincipal): readonly ProjectRole[] =>
    principal.type === "sbu" && principal.id !== project.sbuId
      ? ["viewer", "member"]
      : PROJECT_ROLES;
  const common = (principal: ProjectPrincipal) => (
    <>
      <input type="hidden" name="projectId" value={project.id} />
      <input type="hidden" name="version" value={access.version} />
      <input type="hidden" name="principal" value={principalKey(principal)} />
    </>
  );
  const roleSelect = (principal: ProjectPrincipal, selected: ProjectRole, label: string) => (
    <Select label={label} name="role" defaultValue={selected}>
      {rolesFor(principal).map((role) => (
        <option key={role} value={role}>
          {ROLE_LABELS[role]}
        </option>
      ))}
    </Select>
  );
  const add = (principal: ProjectPrincipal, name: string): ReactNode =>
    !held.has(principalKey(principal)) && (
      <li
        key={principalKey(principal)}
        aria-label={`Give a role: ${name}`}
        className="rounded-lg border border-line px-4"
      >
        <ActionForm action={setProjectRoleAction} submit="Give this role">
          {common(principal)}
          <p className="font-medium break-words">
            {name} <Badge>{KIND[principal.type]}</Badge>
          </p>
          {roleSelect(principal, principal.type === "sbu" ? "viewer" : "member", "Role")}
        </ActionForm>
      </li>
    );

  return (
    <Page
      title={`${project.name}: settings`}
      sidebar={{
        project: {
          key: project.key,
          name: project.name,
          color: project.color,
          mayAdminister: true,
          board: project.template !== "basic",
        },
      }}
    >
      <SettingsTabs projectKey={project.key} current="" openRequests={project.openRequests}
        board={project.template !== "basic"}
      />
      <Section title="Details">
        {project.leadHasAccess === false && (
          <Notice kind="warning">
            The lead, {project.leadName}, can no longer browse this project. Choose another lead.
          </Notice>
        )}
        <ActionForm action={updateProjectAction} submit="Save details">
          <input type="hidden" name="projectId" value={project.id} />
          <input type="hidden" name="version" value={project.version} />
          {project.mayRename ? (
            <Field label="Name" name="name" defaultValue={project.name} maxLength={80} />
          ) : (
            <>
              <input type="hidden" name="name" value={project.name} />
              <p className="text-sm text-muted">
                Only the SBU&apos;s administrators can rename the project.
              </p>
            </>
          )}
          <LeadChoice
            people={
              project.leadHasAccess
                ? leads
                : [{ id: project.leadUserId, name: project.leadName, email: null }, ...leads]
            }
            selected={project.leadUserId}
          />
          <ColorChoice selected={project.color} />
          <Select label="Estimates" name="estimateUnit" defaultValue={project.estimateUnit}>
            {ESTIMATE_UNITS.map((unit) => (
              <option key={unit} value={unit}>
                {ESTIMATE_UNIT_LABELS[unit]}
              </option>
            ))}
          </Select>
          <p className="-mt-2 text-sm text-muted">
            Changing this doesn&apos;t convert estimates already given; their numbers stay as they are.
          </p>
          <TextArea
            label="Description"
            name="description"
            defaultValue={project.description}
            required={false}
            maxLength={2000}
          />
        </ActionForm>
        <p className="text-sm text-muted">
          The key ({project.key}) and the template can&apos;t be changed here.
        </p>
      </Section>

      <Section title="Who has access">
        <Notice kind="info">
          Administrators of {project.sbuName} always administer this project. When someone holds
          several roles, they get everything those roles allow.
        </Notice>
        <ul className="space-y-3">
          {access.entries.map((entry) => (
            <li
              key={principalKey(entry.principal)}
              aria-label={`Access: ${entry.name}`}
              className="rounded-lg border border-line px-4"
            >
              <div className="flex flex-wrap items-start gap-x-6">
                <ActionForm action={setProjectRoleAction} submit="Save role">
                  {common(entry.principal)}
                  <p className="font-medium">
                    {entry.name} <Badge>{KIND[entry.principal.type]}</Badge>
                  </p>
                  {roleSelect(entry.principal, entry.role, `Role for ${entry.name}`)}
                </ActionForm>
                <ActionForm action={setProjectRoleAction} submit="Remove access">
                  {common(entry.principal)}
                  <input type="hidden" name="role" value="none" />
                </ActionForm>
              </div>
            </li>
          ))}
        </ul>
      </Section>

      <Section title="Give access">
        <PeopleSearch query={find} />
        <ul className="space-y-3">
          {people.map((person) =>
            add({ type: "user", id: person.id }, `${person.name} (${person.email})`),
          )}
        </ul>
        <h3 className="mt-6 mb-2 font-semibold">SBUs</h3>
        <ul className="space-y-3">
          {access.availableSbus.map((sbu) => add({ type: "sbu", id: sbu.id }, sbu.name))}
        </ul>
        <h3 className="mt-6 mb-2 font-semibold">Groups</h3>
        <ul className="space-y-3">
          {access.availableGroups.map((group) =>
            add(
              { type: "group", id: group.id },
              `${group.name}${group.sbuId ? "" : " (organization group)"}`,
            ),
          )}
        </ul>
      </Section>

      <Section title="Roles">
        <p className="mb-3 text-sm text-muted">
          Every role can browse the project. Administrators can do everything, and that can&apos;t
          be changed.
        </p>
        {ADJUSTABLE_ROLES.map((role) => (
          <fieldset key={role} className="mb-4 rounded-lg border border-line px-4 pt-2">
            <legend className="px-1 font-semibold">{ROLE_LABELS[role]}</legend>
            <ActionForm action={setRolePermissionsAction} submit={`Save ${ROLE_LABELS[role]}`}>
              <input type="hidden" name="projectId" value={project.id} />
              <input type="hidden" name="version" value={access.version} />
              <input type="hidden" name="role" value={role} />
              <div className="grid gap-1 sm:grid-cols-2">
                {ROLE_OPTIONS[role].map((permission) => (
                  <Checkbox
                    // Keyed by state, so saved choices replace the form's first ones.
                    key={`${permission}-${access.roles[role].includes(permission)}`}
                    name="permission"
                    value={permission}
                    defaultChecked={access.roles[role].includes(permission)}
                    label={PERMISSION_LABELS[permission]}
                  />
                ))}
              </div>
            </ActionForm>
          </fieldset>
        ))}
      </Section>
    </Page>
  );
}
