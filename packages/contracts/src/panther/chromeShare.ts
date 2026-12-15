import * as Schema from "effect/Schema";

import { ThreadId } from "../baseSchemas.ts";

export const PANTHER_CHROME_SHARE_SOCKET_PATH = "/api/panther/chrome-share";
export const PANTHER_CHROME_SHARE_TICKET_PATH = `${PANTHER_CHROME_SHARE_SOCKET_PATH}/ticket`;

export const PantherChromeShareRequest = Schema.Struct({ threadId: Schema.optionalKey(ThreadId) });
