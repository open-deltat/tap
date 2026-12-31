import { callerIp } from "./caller";
import { demoBudget } from "./demo-limits";

/**
 * Takes `count` from the budget of whoever sent this page request. Apart from demo-limits because
 * server.ts reads that before Next starts, and next/headers can't be loaded until it has.
 */
export async function spendDemo(count: number): Promise<void> {
  demoBudget(await callerIp(), count);
}
