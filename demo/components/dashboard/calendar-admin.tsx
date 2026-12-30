"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { deleteCalendar, renameCalendar } from "@open-deltat/examples/actions/my-bookables";
import { AskFirst } from "./ask-first";

export function RenameField({ id, initialName }: { id: string; initialName: string }) {
  const router = useRouter();
  const [name, setName] = useState(initialName);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const save = () => {
    if (name.trim() === initialName) return;
    setError(null);
    start(async () => {
      const result = await renameCalendar(id, name);
      if (!result.ok) setError(result.error);
      else router.refresh();
    });
  };

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-2">
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={save}
          maxLength={60}
          className="w-full rounded-md border bg-transparent px-3 py-1.5 text-lg font-semibold"
          aria-label="Calendar name"
        />
        {pending ? <span className="text-xs text-muted-foreground">saving…</span> : null}
      </div>
      {error ? <span className="text-xs text-destructive">{error}</span> : null}
    </div>
  );
}

export function DeleteCalendarButton({ id, name, mailOn, broughtOver }: { id: string; name: string; mailOn: boolean; /** It has bookings from an old calendar. */ broughtOver: boolean }) {
  const router = useRouter();
  const told = `Guests who booked with an email get a message. So do people you entered yourself, if they got a confirmation. ${broughtOver ? "Those copied from your old calendar don’t. " : ""}Call the others first.`;
  return (
    <AskFirst
      label="Delete calendar"
      question={`Delete “${name}” and all its bookings? ${mailOn ? told : "No message goes out, so tell your guests yourself."}`}
      yes="Yes, delete it"
      run={async () => {
        const result = await deleteCalendar(id);
        if (result.ok) router.push("/dashboard");
        return result;
      }}
    />
  );
}
