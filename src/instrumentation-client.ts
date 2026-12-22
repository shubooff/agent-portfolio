import { initBotId } from "botid/client/core";

// The client half of BotID. Next.js runs this file in the browser before the page is interactive,
// and `initBotId` makes the requests listed below carry BotID's challenge headers.
//
// Every route that calls `checkBotId()` must be in this list, or the check reports every visitor as
// a bot. `tests/unit/botid-registration.test.ts` holds the two in step.

initBotId({
  protect: [
    { path: "/api/contact", method: "POST" },
    { path: "/api/agent", method: "POST" },
  ],
});
