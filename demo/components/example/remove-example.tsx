"use client";

import { useRouter } from "next/navigation";
import { removeExample } from "@open-deltat/examples/actions/example";
import { AskFirst } from "@/components/dashboard/ask-first";

export function RemoveExample() {
  const router = useRouter();
  return (
    <AskFirst
      label="Remove example"
      question="Remove the example with everything in it? Your own calendars stay as they are."
      yes="Yes, remove it"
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
