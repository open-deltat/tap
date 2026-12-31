import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer } from "ws";
import type { NameHub } from "@open-deltat/examples/lib/name-hub";
import { MAX_ANSWER_BYTES, VERSION, type FromSite } from "@open-deltat/examples/lib/name-wire";

const NOT_GIVEN: FromSite = { v: VERSION, type: "refused", why: "not_given" };

/**
 * Where people's own servers call in to have their booking page shown on this site (name-hub.ts). Without
 * a hub names are not given out, and whoever calls is told so: with no answer they would take us for down.
 */
export function nameDoor(hub: NameHub | null, addressOf: (req: IncomingMessage) => string): (req: IncomingMessage, socket: Duplex, head: Buffer) => void {
  const lines = new WebSocketServer({ noServer: true, maxPayload: MAX_ANSWER_BYTES });
  return (req, socket, head) => {
    // Every browser says which site a page is from, and an owner's server says nothing. Let in, any page
    // could take names with the addresses of its visitors, past the limit for each address.
    if (req.headers.origin !== undefined) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return;
    }
    lines.handleUpgrade(req, socket, head, (ws) => {
      ws.on("error", () => ws.terminate());
      if (!hub) {
        ws.send(JSON.stringify(NOT_GIVEN));
        ws.close();
        return;
      }
      const line = hub.accept(ws, addressOf(req));
      ws.on("message", (data) => line.said(String(data)));
      ws.on("close", () => line.gone());
    });
  };
}
