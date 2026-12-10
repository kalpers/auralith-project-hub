export type ActionState =
  | { status: "idle" }
  | { status: "failed"; message: string; code?: string }
  | {
      status: "done";
      message: string;
      /** Shown once. */
      link?: string;
      /** Shown once. */
      codes?: string[];
      /** Shown once. */
      setup?: { image: string; secret: string };
    };

export type FormAction = (previous: ActionState, form: FormData) => Promise<ActionState>;
