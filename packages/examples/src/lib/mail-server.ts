import { createTransport } from "nodemailer";
import { bookerEmail } from "./bookable-service";

// The one setting for sending email, MAIL_URL, and the one place that talks to a mail server:
//
//   smtps://user:password@smtp.example.org:465?from=bookings@example.org
//   smtp://user:password@smtp.example.org:587?from=bookings@example.org
//
// A hosted service such as Resend is set up the same way, since it takes mail over SMTP too. The value
// holds a password, so nothing here ever logs it, or an error text that could repeat it.

export interface Mail {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly calendarFile: { readonly method: "PUBLISH" | "CANCEL"; readonly content: string } | null;
  /** The same for every copy of one message, so that many mail programs show a second copy as the first. */
  readonly messageId: string;
}

/**
 * "refused": the server said no, so nothing went out. "unreachable": nobody could be asked, about this
 * or any other message. "unclear": the connection broke while sending, so it may have gone out.
 */
export type SendOutcome = "sent" | "refused" | "unreachable" | "unclear";

export interface MailServer {
  /** The address messages come from. */
  readonly from: string;
  send(mail: Mail): Promise<SendOutcome>;
}

const TIMEOUT_MS = 15_000;
const LOCAL_HOSTS = ["localhost", "127.0.0.1", "::1"];

const errorField = (err: unknown, field: "code" | "responseCode"): unknown =>
  typeof err === "object" && err !== null ? Object.fromEntries(Object.entries(err))[field] : undefined;

/** Why, without the server's own words: they can repeat the login. */
const logged = (what: string, err: unknown) =>
  console.warn(`Mail server: ${what} (${[errorField(err, "code"), errorField(err, "responseCode")].filter((v) => v !== undefined).join(" ") || "no reason given"}).`);

/** The user and password, both empty for a server without a login, or null when they are not written as a URL needs it. */
function loginIn(url: URL): { user: string; pass: string } | null {
  try {
    return { user: decodeURIComponent(url.username), pass: decodeURIComponent(url.password) };
  } catch {
    return null;
  }
}

/** The mail server, or null when none is set. A value that cannot work is said so in the log and counts as none. */
export function mailServerFrom(raw: string | undefined): MailServer | null {
  const value = raw?.trim();
  if (!value) return null;
  const url = URL.canParse(value) ? new URL(value) : null;
  const address = bookerEmail(url?.searchParams.get("from"));
  const from = address.ok ? address.value : null;
  const auth = url && loginIn(url);
  if (!url || !["smtp:", "smtps:"].includes(url.protocol) || !url.hostname || !from || !auth) {
    console.warn(
      "MAIL_URL has to look like smtps://user:password@host:465?from=bookings@example.org, with special characters in the password percent-encoded. No messages go out."
    );
    return null;
  }
  const secure = url.protocol === "smtps:";
  // A URL writes an IPv6 address in brackets, a connection wants it without.
  const host = url.hostname.startsWith("[") ? url.hostname.slice(1, -1) : url.hostname;
  const transport = createTransport({
    host,
    port: url.port ? Number(url.port) : secure ? 465 : 587,
    secure,
    // The guest's address and our password cross the network, so without encryption only to this machine.
    requireTLS: !secure && !LOCAL_HOSTS.includes(host),
    ...(auth.user && { auth }),
    connectionTimeout: TIMEOUT_MS,
    greetingTimeout: TIMEOUT_MS,
    socketTimeout: TIMEOUT_MS,
    disableFileAccess: true,
    disableUrlAccess: true,
  });
  return {
    from,
    async send({ to, subject, text, calendarFile, messageId }) {
      // Asked on a connection of its own first. An error there certainly sent nothing, while one below,
      // without an answer from the server, does not say how far it got.
      const reachable = await transport.verify().then(
        () => true,
        (err: unknown) => {
          logged("could not be used", err);
          return false;
        }
      );
      if (!reachable) return "unreachable";
      return transport
        .sendMail({
          // As an object, so that nothing in it is read as a list of addresses.
          to: { name: "", address: to },
          from: { name: "", address: from },
          subject,
          text,
          messageId,
          ...(calendarFile && { icalEvent: { method: calendarFile.method, filename: "booking.ics", content: calendarFile.content } }),
          // Answers from holiday responders help nobody here.
          headers: { "Auto-Submitted": "auto-generated" },
        })
        .then(
          (): SendOutcome => "sent",
          (err: unknown): SendOutcome => {
            const outcome = typeof errorField(err, "responseCode") === "number" ? "refused" : "unclear";
            logged(outcome === "refused" ? "refused a message" : "stopped answering while a message was sent", err);
            return outcome;
          }
        );
    },
  };
}
