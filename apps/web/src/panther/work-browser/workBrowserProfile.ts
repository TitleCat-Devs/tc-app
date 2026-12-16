import * as Schema from "effect/Schema";
import { useLayoutEffect, useState, useSyncExternalStore } from "react";

import { useLocalStorage, writeLocalStorageValue } from "../../hooks/useLocalStorage";
import { randomUUID } from "../../lib/utils";
import { useCachedEmployee } from "../connections/connections";
import { supportsWorkBrowser } from "../panel/pantherSurface";
import { titlecatSessionId } from "../titlecat/titlecatAdmin";
import { onTitlecatSessionReset } from "../titlecat/titlecatSession";

const PROFILE_KEY = "panther:work-browser-profiles";
const Profiles = Schema.Record(Schema.String, Schema.String);
const EMPTY_PROFILES: typeof Profiles.Type = {};

export function useWorkBrowserProfile() {
  const login = useSyncExternalStore(onTitlecatSessionReset, titlecatSessionId);
  const employee = useCachedEmployee()?.trim().toLowerCase();
  const [profiles] = useLocalStorage(PROFILE_KEY, EMPTY_PROFILES, Profiles);
  const [verified, setVerified] = useState<{
    readonly login: string;
    readonly employee: string;
  }>();
  const supported = supportsWorkBrowser();
  if (
    supported &&
    login &&
    employee &&
    (verified?.login !== login || verified.employee !== employee)
  )
    setVerified({ login, employee });

  const owner = employee || (verified?.login === login ? verified?.employee : undefined);
  const saved = owner && Object.hasOwn(profiles, owner) ? profiles[owner] : undefined;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- binds the legacy Electron partition after the current employee is verified
  useLayoutEffect(() => {
    if (!supported || !login || !owner || saved || titlecatSessionId() !== login) return;
    writeLocalStorageValue(
      PROFILE_KEY,
      (current) => {
        if (Object.hasOwn(current, owner) && current[owner]) return current;
        // The current login is the only legacy partition known to belong to this employee.
        const profile = Object.values(current).includes(login) ? randomUUID() : login;
        return { ...current, [owner]: profile };
      },
      EMPTY_PROFILES,
      Profiles,
    );
  }, [login, owner, saved, supported]);

  if (!supported || !login || !owner) return null;
  const profile = saved || (Object.values(profiles).includes(login) ? undefined : login);
  return profile ? { login, profile } : null;
}
