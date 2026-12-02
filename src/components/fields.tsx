import type { ComponentProps, ReactNode } from "react";

export function Field({ label, ...input }: { label: string } & ComponentProps<"input">) {
  return (
    <label className="block w-full max-w-sm">
      {label}
      <input required {...input} className="mt-1 block w-full border p-2" />
    </label>
  );
}

export function Button(props: ComponentProps<"button">) {
  return <button type="submit" {...props} className="border px-4 py-2 disabled:opacity-50" />;
}

export function Page({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="mx-auto max-w-2xl p-8">
      <h1 className="mb-4 text-2xl font-semibold">{title}</h1>
      {children}
    </main>
  );
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-8">
      <h2 className="mb-2 text-lg font-semibold">{title}</h2>
      {children}
    </section>
  );
}
