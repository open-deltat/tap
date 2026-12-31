"use client";

import { useRouter } from "next/navigation";
import { removeExample } from "@open-deltat/examples/actions/example";
import { AskFirst } from "@/components/dashboard/ask-first";

export function RemoveExample() {
  const router = useRouter();
  return (
    <AskFirst
      label="Remove the examples"
      question="Remove both example businesses with everything in them? Your own calendars stay as they are."
      yes="Yes, remove them"
      run={async () => {
        const result = await removeExample();
        if (result.ok) {
          router.push("/dashboard");
          router.refresh();
        }
        return result;
      }}
    />
  );
}
