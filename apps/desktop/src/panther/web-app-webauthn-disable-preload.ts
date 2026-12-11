import { contextBridge } from "electron";

/**
 * Runs before site scripts on macOS builds without Apple's browser-passkeys entitlement so
 * Google/SSO skips Electron's headless WebAuthn hang and routes straight to password/phone auth.
 */
function disableUnsupportedPasskeys() {
  try {
    if (!Reflect.deleteProperty(window, "PublicKeyCredential")) {
      Object.defineProperty(window, "PublicKeyCredential", {
        value: undefined,
        configurable: true,
        writable: true,
      });
    }
  } catch {
    // Keep going to wrap CredentialsContainer even if the global cannot be redefined.
  }

  if (typeof CredentialsContainer !== "undefined") {
    const container = CredentialsContainer.prototype;
    const nativeCreate = container.create;
    const nativeGet = container.get;
    const notSupported = () =>
      Promise.reject(
        new DOMException("Passkeys are not supported in this build.", "NotSupportedError"),
      );
    Object.defineProperty(container, "create", {
      configurable: true,
      writable: true,
      value: function create(this: CredentialsContainer, options?: CredentialCreationOptions) {
        return options?.publicKey ? notSupported() : Reflect.apply(nativeCreate, this, [options]);
      },
    });
    Object.defineProperty(container, "get", {
      configurable: true,
      writable: true,
      value: function get(this: CredentialsContainer, options?: CredentialRequestOptions) {
        return options?.publicKey ? notSupported() : Reflect.apply(nativeGet, this, [options]);
      },
    });
  }
}

contextBridge.executeInMainWorld({
  func: disableUnsupportedPasskeys,
  args: [],
});
