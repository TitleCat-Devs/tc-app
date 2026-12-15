/* global chrome */

const pageDomains = new Set([
  "Accessibility",
  "DOM",
  "Emulation",
  "Input",
  "Log",
  "Page",
  "Runtime",
]);
const networkCommands = new Set(["Network.enable", "Network.disable", "Network.setCacheDisabled"]);
const networkEvents = new Set([
  "Network.requestWillBeSent",
  "Network.responseReceived",
  "Network.dataReceived",
  "Network.loadingFinished",
  "Network.loadingFailed",
  "Network.requestServedFromCache",
]);
const suppressedCommands = new Set(["Page.bringToFront", "Emulation.setFocusEmulationEnabled"]);
const restrictedCommands = new Set([
  "DOM.setFileInputFiles",
  "Page.setDownloadBehavior",
  "Page.navigateToHistoryEntry",
]);
const childTypes = new Set(["iframe", "worker"]);
const authHeaders = /^(?:authorization|proxy-authorization|cookie|set-cookie)$/i;

export function browserPageUrl(value) {
  if (typeof value !== "string" || !URL.canParse(value)) return null;
  const url = new URL(value);
  return url.href === "about:blank" ||
    (/^https?:$/.test(url.protocol) && !url.username && !url.password)
    ? url
    : null;
}

function safeNetworkPayload(payload) {
  if (!payload) return payload;
  const safe = { ...payload };
  delete safe.headersText;
  delete safe.requestHeaders;
  delete safe.requestHeadersText;
  delete safe.postData;
  delete safe.postDataEntries;
  if (safe.headers) {
    safe.headers = Object.fromEntries(
      Object.entries(safe.headers).filter(([name]) => !authHeaders.test(name)),
    );
  }
  return safe;
}

function networkEventParams(params) {
  if (!params) return params;
  return {
    ...params,
    ...(params.hasExtraInfo === undefined ? {} : { hasExtraInfo: false }),
    ...(params.redirectHasExtraInfo === undefined ? {} : { redirectHasExtraInfo: false }),
    ...(params.request ? { request: safeNetworkPayload(params.request) } : {}),
    ...(params.response ? { response: safeNetworkPayload(params.response) } : {}),
    ...(params.redirectResponse
      ? { redirectResponse: safeNetworkPayload(params.redirectResponse) }
      : {}),
  };
}

export function shareDebugger(debuggee, targetId) {
  const children = new Map();
  const knownSession = (sessionId) => sessionId === undefined || children.has(sessionId);
  const isDirectChild = (id, parentId) =>
    children.has(id) && children.get(id).parentId === parentId;

  function removeChild(id) {
    children.delete(id);
    for (const [nestedId, child] of children) {
      if (child.parentId === id) removeChild(nestedId);
    }
  }

  async function send({ method, params, sessionId }) {
    if (!knownSession(sessionId)) throw new Error("This frame is no longer available.");
    if (suppressedCommands.has(method)) return {};
    const domain = method.split(".", 1)[0];
    if (method === "Target.setAutoAttach") {
      params = {
        ...params,
        flatten: true,
        filter: [...Array.from(childTypes, (type) => ({ type })), { exclude: true }],
      };
    } else if (method === "Target.getTargetInfo") {
      const currentTarget = sessionId === undefined ? targetId : children.get(sessionId).targetId;
      if (params?.targetId !== undefined && params.targetId !== currentTarget) {
        throw new Error("Only the shared tab or its child frames can be read.");
      }
    } else if (method === "Target.detachFromTarget") {
      if (!isDirectChild(params?.sessionId, sessionId) || params?.targetId !== undefined) {
        throw new Error("This frame is no longer available.");
      }
    } else if (
      (!pageDomains.has(domain) && !networkCommands.has(method)) ||
      restrictedCommands.has(method) ||
      (method === "Page.navigate" && !browserPageUrl(params?.url))
    ) {
      throw new Error("This command is unavailable for a shared Chrome tab.");
    }
    return chrome.debugger.sendCommand(
      sessionId === undefined ? debuggee : { ...debuggee, sessionId },
      method,
      params,
    );
  }

  function event({ sessionId }, method, params) {
    if (!knownSession(sessionId)) return;
    const domain = method.split(".", 1)[0];
    if (method === "Target.attachedToTarget") {
      const id = params?.sessionId;
      const info = params?.targetInfo;
      if (typeof id !== "string" || !childTypes.has(info?.type) || children.has(id)) return;
      children.set(id, { parentId: sessionId, targetId: info.targetId });
    } else if (method === "Target.detachedFromTarget") {
      if (!isDirectChild(params?.sessionId, sessionId)) return;
      removeChild(params.sessionId);
    } else if (networkEvents.has(method)) {
      params = networkEventParams(params);
    } else if (!pageDomains.has(domain)) {
      return;
    }
    return { type: "event", method, params, sessionId };
  }

  return { send, event };
}
