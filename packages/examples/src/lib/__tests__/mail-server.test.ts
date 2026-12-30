import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { createServer, type Socket } from "node:net";
import { mailServerFrom, type Mail } from "../mail-server";

// The setting, and sending over a real connection to a mail server on this computer that misbehaves.

const warn = spyOn(console, "warn");
beforeEach(() => void warn.mockClear().mockImplementation(() => {}));
afterEach(() => void warn.mockReset());

type Reply = "accept" | "refuse_recipient" | "refuse_message" | "hang_up" | "hang_up_before";

/** Speaks just enough SMTP, and keeps what it was told. */
async function postOffice(reply: Reply) {
  const got = { recipients: [] as string[], messages: [] as string[] };
  const talk = (socket: Socket) => {
    const state = { buffer: "", message: null as string[] | null };
    const say = (line: string) => socket.write(`${line}\r\n`);
    socket.on("error", () => {});
    say("220 here");
    const hear = (line: string) => {
      if (state.message) {
        if (line !== ".") return void state.message.push(line);
        got.messages.push(state.message.join("\n"));
        state.message = null;
        if (reply === "hang_up") return void socket.destroy();
        return say(reply === "refuse_message" ? "554 password hunter2 is wrong" : "250 ok");
      }
      const verb = line.slice(0, 4).toUpperCase();
      if (verb === "EHLO") return say("250 here");
      if (verb === "STAR") return say("502 no encryption here");
      if (verb === "MAIL" && reply === "hang_up_before") return void socket.destroy();
      if (verb === "RCPT") {
        got.recipients.push(line);
        return say(reply === "refuse_recipient" ? "550 nobody here" : "250 ok");
      }
      if (verb === "DATA") {
        state.message = [];
        return say("354 go on");
      }
      if (verb === "QUIT") return void socket.end("221 bye\r\n");
      say("250 ok");
    };
    socket.on("data", (chunk) => {
      const lines = (state.buffer + chunk.toString()).split("\r\n");
      state.buffer = lines.pop() ?? "";
      lines.forEach(hear);
    });
  };
  const server = createServer(talk);
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  return { ...got, port: address.port, url: `smtp://127.0.0.1:${address.port}?from=bookings@tap.test`, close: () => server.close() };
}

const mail: Mail = {
  to: "anna@example.com",
  subject: "Booked: Café, Table 1\r\nBcc: victim@example.com",
  text: "Your booking is confirmed.\n",
  calendarFile: { method: "PUBLISH", content: "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n" },
  messageId: "<booked.ref_1@tap.test>",
};

test("a message arrives once, for one person, with the calendar file", async () => {
  const office = await postOffice("accept");
  expect(await mailServerFrom(office.url)?.send(mail)).toBe("sent");
  office.close();
  expect(office.recipients).toEqual(["RCPT TO:<anna@example.com>"]);
  const [message = ""] = office.messages;
  expect(message).toContain("Message-ID: <booked.ref_1@tap.test>");
  expect(message).toContain("method=PUBLISH");
  expect(message).toContain("filename=booking.ics");
  // A line break in a name does not become a header.
  expect(message.split("\n").some((l) => l.startsWith("Bcc:"))).toBe(false);
});

test("an address that is written like several still reaches nobody else", async () => {
  const office = await postOffice("accept");
  await mailServerFrom(office.url)?.send({ ...mail, to: "anna@example.com,victim@example.com" });
  office.close();
  expect(office.recipients.filter((r) => r.includes("<victim@example.com>"))).toEqual([]);
});

test.each([
  ["refuse_recipient", "refused"],
  ["refuse_message", "refused"],
  ["hang_up", "unclear"],
  ["hang_up_before", "unclear"],
] as const)("a server that does %s: %s, and the log does not repeat its words", async (reply, outcome) => {
  const office = await postOffice(reply);
  expect(await mailServerFrom(office.url)?.send(mail)).toBe(outcome);
  office.close();
  const logged = JSON.stringify(warn.mock.calls);
  expect(logged).not.toContain("hunter2");
  expect(logged).not.toContain("anna");
});

test("nobody listening: nothing went out", async () => {
  const office = await postOffice("accept");
  office.close();
  expect(await mailServerFrom(office.url)?.send(mail)).toBe("unreachable");
});

test("a server elsewhere without encryption gets neither the password nor the message", async () => {
  const office = await postOffice("accept");
  // Another name for this computer, which the setting cannot know is this computer.
  const elsewhere = `smtp://u:hunter2@[::ffff:127.0.0.1]:${office.port}?from=bookings@tap.test`;
  expect(await mailServerFrom(elsewhere)?.send(mail)).toBe("unreachable");
  office.close();
  expect(office.messages).toEqual([]);
});

test("blank or wrong means no messages, and the log never repeats it", () => {
  for (const raw of [undefined, "", "  "]) expect(mailServerFrom(raw)).toBeNull();
  expect(warn).not.toHaveBeenCalled();
  const wrong = [
    "hunter2",
    "https://u:hunter2@mail.test?from=a@b.cd",
    "smtps://u:hunter2@mail.test",
    "smtps://u:hunter2@mail.test?from=nobody",
    "smtps://u:hunter2@mail.test?from=a+b@c.de",
    "smtps://u:hunter2%@mail.test?from=a@b.cd",
  ];
  for (const raw of wrong) expect(mailServerFrom(raw)).toBeNull();
  expect(warn).toHaveBeenCalledTimes(wrong.length);
  expect(JSON.stringify(warn.mock.calls)).not.toContain("hunter2");
  expect(mailServerFrom("smtps://u:50%25@mail.test?from=a%2Bb@c.de")?.from).toBe("a+b@c.de");
});
