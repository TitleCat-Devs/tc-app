import * as Schema from "effect/Schema";

import { workspaceRequest } from "../titlecat/workspaceApi";
import { isMailSender } from "./compose";
import { readMailAccount } from "./mailStore";
import { mailboxSignal } from "./mailSync";

const GmailSender = Schema.Struct({
  sendAsEmail: Schema.String,
  isPrimary: Schema.optionalKey(Schema.Boolean),
  isDefault: Schema.optionalKey(Schema.Boolean),
  verificationStatus: Schema.optionalKey(Schema.String),
  signature: Schema.optionalKey(Schema.String),
});
const Senders = Schema.Struct({ sendAs: Schema.Array(GmailSender) });

// Share only concurrent reads. Reopening the dialog after editing Gmail must fetch the new signature.
const reading = new WeakMap<AbortSignal, Promise<typeof Senders.Type>>();

export async function getGmailSenders(account: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const mailbox = mailboxSignal();
  let request = reading.get(mailbox);
  if (!request) {
    request = workspaceRequest(
      {
        service: "gmail",
        path: "/gmail/v1/users/me/settings/sendAs",
        query: { fields: "sendAs(sendAsEmail,isPrimary,isDefault,verificationStatus,signature)" },
        signal: mailbox,
      },
      Senders,
    ).finally(() => reading.delete(mailbox));
    reading.set(mailbox, request);
  }
  const { sendAs } = await request;
  signal.throwIfAborted();
  mailbox.throwIfAborted();
  const primary = sendAs.filter((sender) => sender.isPrimary);
  if (primary.length !== 1 || primary[0]?.sendAsEmail.toLowerCase() !== account.toLowerCase()) {
    throw new Error("Gmail’s sending addresses don’t match the current mailbox.");
  }
  return sendAs.filter(
    (sender) =>
      (sender.isPrimary || sender.verificationStatus === "accepted") &&
      isMailSender(sender.sendAsEmail),
  );
}

export async function validateGmailSender(from: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const account = readMailAccount();
  if (!account) throw new Error("Reopen the draft in its original Gmail account.");
  if (account.toLowerCase() === from.toLowerCase()) return;
  const senders = await getGmailSenders(account, signal);
  if (!senders.some((sender) => sender.sendAsEmail.toLowerCase() === from.toLowerCase())) {
    throw new Error(
      "Gmail can’t send from this address. Choose another address under Sender and signature.",
    );
  }
}

const DriveAccount = Schema.Struct({ user: Schema.Struct({ emailAddress: Schema.String }) });
const DrivePage = Schema.Struct({
  files: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        name: Schema.String,
        modifiedTime: Schema.optionalKey(Schema.String),
      }),
    ),
  ),
  nextPageToken: Schema.optionalKey(Schema.String),
});

export async function openMailDrive(account: string, signal: AbortSignal) {
  const session = AbortSignal.any([mailboxSignal(), signal]);
  const { user } = await workspaceRequest(
    {
      service: "drive",
      path: "/drive/v3/about",
      query: { fields: "user(emailAddress)" },
      signal: session,
    },
    DriveAccount,
  );
  session.throwIfAborted();
  if (user.emailAddress.toLowerCase() !== account.toLowerCase()) {
    throw new Error("Drive is connected to a different Google account.");
  }
  return async (search: string, pageToken: string | undefined, signal: AbortSignal) => {
    const request = AbortSignal.any([session, signal]);
    request.throwIfAborted();
    const escaped = search.replaceAll("\\", "\\\\").replaceAll("'", "\\'");
    const result = await workspaceRequest(
      {
        service: "drive",
        path: "/drive/v3/files",
        signal: request,
        query: {
          fields: "nextPageToken,files(id,name,modifiedTime)",
          q:
            "trashed = false and mimeType != 'application/vnd.google-apps.folder'" +
            (search ? ` and name contains '${escaped}'` : ""),
          orderBy: "modifiedTime desc",
          spaces: "drive",
          supportsAllDrives: true,
          includeItemsFromAllDrives: true,
          pageSize: 20,
          ...(pageToken ? { pageToken } : {}),
        },
      },
      DrivePage,
    );
    request.throwIfAborted();
    return {
      files: (result.files ?? [])
        .filter((file) => /^[\w-]+$/.test(file.id) && file.name.trim())
        .map(({ id, name, modifiedTime }) => ({
          name,
          modifiedTime,
          url: `https://drive.google.com/open?id=${id}`,
        })),
      nextPageToken: result.nextPageToken,
    };
  };
}
