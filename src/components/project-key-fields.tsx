"use client";

import { useState } from "react";

import { suggestKey } from "@/modules/permissions/project-permissions";

import { Field } from "./fields";

/** Name and key for a new project. The key follows the name until someone edits it (1.2, D10). */
export function ProjectKeyFields() {
  const [name, setName] = useState("");
  const [key, setKey] = useState("");
  const [edited, setEdited] = useState(false);

  return (
    <>
      <Field
        label="Name"
        name="name"
        maxLength={80}
        value={name}
        onChange={(event) => {
          setName(event.target.value);
          if (!edited) setKey(suggestKey(event.target.value));
        }}
      />
      <Field
        label="Key"
        name="key"
        hint="2 to 10 letters, such as WEB. Item keys start with it, as in WEB-12."
        minLength={2}
        maxLength={10}
        pattern="[A-Za-z]{2,10}"
        value={key}
        onChange={(event) => {
          setEdited(true);
          setKey(event.target.value.toUpperCase());
        }}
      />
    </>
  );
}
