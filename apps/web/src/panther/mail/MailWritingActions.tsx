import { CloudIcon, ExternalLinkIcon, FileIcon, Link2Icon, SignatureIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { useDebouncedValue } from "../../state/queries";
import { useTitlecatQuery } from "../useTitlecatQuery";
import { previewMailHtml } from "./mailBody";
import { ComposerIconButton } from "./MailComposerFields";
import { prepareMailHtml } from "./mailHtml";
import { MailHtmlFrame } from "./MailHtmlFrame";
import { useMailAccount } from "./mailStore";
import { getGmailSenders, openMailDrive } from "./mailWritingApi";

function MailPicker({
  label,
  disabled,
  icon,
  children,
}: {
  readonly label: string;
  readonly disabled: boolean;
  readonly icon: ReactNode;
  readonly children: (account: string, close: () => void) => ReactNode;
}) {
  const account = useMailAccount();
  const [open, setOpen] = useState(false);
  return (
    <>
      <ComposerIconButton
        label={label}
        disabled={disabled || !account}
        variant="ghost"
        onClick={() => setOpen(true)}
      >
        {icon}
      </ComposerIconButton>
      <Dialog open={open && !!account && !disabled} onOpenChange={setOpen}>
        <DialogPopup key={account}>
          {open && account ? children(account, () => setOpen(false)) : null}
        </DialogPopup>
      </Dialog>
    </>
  );
}

function PickerError({
  message,
  reload,
}: {
  readonly message: string;
  readonly reload: () => void;
}) {
  return (
    <div role="alert" className="flex items-center gap-3 text-sm">
      <span className="min-w-0 flex-1 wrap-anywhere">{message}</span>
      <Button size="sm" variant="outline" onClick={reload}>
        Try again
      </Button>
    </div>
  );
}

type InsertDriveLink = (name: string, url: string) => void;

export function MailDriveButton({
  disabled,
  onInsert,
}: {
  readonly disabled: boolean;
  readonly onInsert: InsertDriveLink;
}) {
  return (
    <MailPicker label="Insert a Google Drive link" icon={<CloudIcon />} disabled={disabled}>
      {(account, close) => (
        <DrivePicker
          account={account}
          onInsert={(name, url) => {
            close();
            onInsert(name, url);
          }}
        />
      )}
    </MailPicker>
  );
}

function DrivePicker({
  account,
  onInsert,
}: {
  readonly account: string;
  readonly onInsert: InsertDriveLink;
}) {
  const drive = useTitlecatQuery(`drive-account:${account}`, (signal) =>
    openMailDrive(account, signal),
  );
  const [search, setSearch] = useState("");
  const term = useDebouncedValue(search.trim(), 250);
  return (
    <>
      <DialogHeader>
        <DialogTitle>Insert a Google Drive link</DialogTitle>
        <DialogDescription>
          Choose a file from <span className="wrap-anywhere">{account}</span>. Sharing permissions
          stay the same.
        </DialogDescription>
        {drive.status === "ready" ? (
          <Input
            type="search"
            aria-label="Search Drive by file name"
            placeholder="Search Drive by file name"
            autoFocus
            autoComplete="off"
            maxLength={250}
            value={search}
            onChange={(event) => setSearch(event.currentTarget.value)}
          />
        ) : null}
      </DialogHeader>
      <DialogPanel>
        {drive.status === "error" ? (
          <PickerError
            message="Can’t access Drive for this mailbox. Check your Google connection in Settings."
            reload={drive.reload}
          />
        ) : drive.status !== "ready" ? (
          <p role="status" className="text-muted-foreground text-sm">
            Checking Drive access…
          </p>
        ) : term !== search.trim() ? (
          <p role="status" className="text-muted-foreground text-sm">
            Searching Drive…
          </p>
        ) : (
          <DriveFiles key={term} search={term} list={drive.data} onInsert={onInsert} />
        )}
      </DialogPanel>
    </>
  );
}

function DriveFiles({
  search,
  list,
  onInsert,
}: {
  readonly search: string;
  readonly list: Awaited<ReturnType<typeof openMailDrive>>;
  readonly onInsert: InsertDriveLink;
}) {
  const [pages, setPages] = useState<string[]>([]);
  const token = pages.at(-1);
  const result = useTitlecatQuery(`drive-files:${token ?? ""}`, (signal) =>
    list(search, token, signal),
  );
  const next = result.status === "ready" ? result.data.nextPageToken : undefined;
  return (
    <>
      {result.status === "error" ? (
        <PickerError message="Couldn’t load files from Drive." reload={result.reload} />
      ) : result.status !== "ready" ? (
        <p role="status" className="text-muted-foreground text-sm">
          Loading files…
        </p>
      ) : result.data.files.length === 0 ? (
        <p role="status" className="text-muted-foreground text-sm">
          {search ? "No files match that name." : "No files found."}
        </p>
      ) : (
        <ul aria-label="Drive files">
          {result.data.files.map(({ name, url, modifiedTime }) => (
            <li key={url}>
              <Button
                size="multiline"
                variant="ghost"
                className="w-full"
                aria-label={`Insert link to ${name}`}
                onClick={() => onInsert(name, url)}
              >
                <FileIcon />
                <span className="min-w-0 flex-1 text-left wrap-anywhere">{name}</span>
                {modifiedTime && Number.isFinite(Date.parse(modifiedTime)) ? (
                  <time className="text-muted-foreground text-xs" dateTime={modifiedTime}>
                    {new Date(modifiedTime).toLocaleDateString()}
                  </time>
                ) : null}
                <Link2Icon />
              </Button>
            </li>
          ))}
        </ul>
      )}
      {next || pages.length > 0 ? (
        <div className="flex justify-end gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={!pages.length}
            onClick={() => setPages(pages.slice(0, -1))}
          >
            Previous
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!next}
            onClick={() => next && setPages([...pages, next])}
          >
            Next
          </Button>
        </div>
      ) : null}
    </>
  );
}

interface SignatureProps {
  readonly hasSignature: boolean;
  readonly sender: string | undefined;
  readonly onInsert: (html: string | null | undefined, from: string | undefined) => void;
}

export function MailSignatureButton({
  disabled,
  onInsert,
  ...props
}: SignatureProps & { readonly disabled: boolean }) {
  return (
    <MailPicker label="Sender and signature" icon={<SignatureIcon />} disabled={disabled}>
      {(account, close) => (
        <SignaturePicker
          {...props}
          account={account}
          onInsert={(html, from) => {
            close();
            onInsert(html, from);
          }}
        />
      )}
    </MailPicker>
  );
}

const NO_IMAGES: ReadonlyMap<string, string> = new Map();

function SignaturePicker({
  account,
  hasSignature,
  sender,
  onInsert,
}: SignatureProps & { readonly account: string }) {
  const identities = useTitlecatQuery(`gmail-senders:${account}`, (signal) =>
    getGmailSenders(account, signal),
  );
  const [choice, setChoice] = useState<string | null>(null);
  const senders = identities.status === "ready" ? identities.data : [];
  const current = sender ?? account;
  const chosen = choice ?? sender ?? senders.find((item) => item.isDefault)?.sendAsEmail ?? account;
  const selected = senders.find((item) => item.sendAsEmail.toLowerCase() === chosen.toLowerCase());
  const changeSender = !!selected && selected.sendAsEmail.toLowerCase() !== current.toLowerCase();
  const signature = selected?.signature?.trim();
  const preview = signature ? previewMailHtml(signature) : "";

  return (
    <>
      <DialogHeader>
        <DialogTitle>Sender and signature</DialogTitle>
        <DialogDescription>Changes here apply to this draft only.</DialogDescription>
      </DialogHeader>
      <DialogPanel>
        {identities.status === "error" ? (
          <PickerError
            message="Couldn’t load sending addresses and signatures from Gmail."
            reload={identities.reload}
          />
        ) : identities.status !== "ready" ? (
          <p role="status" className="text-muted-foreground text-sm">
            Checking Gmail signatures…
          </p>
        ) : (
          <>
            <div className="flex items-center gap-3">
              <span className="shrink-0 text-muted-foreground text-sm">From</span>
              <div className="min-w-0 flex-1">
                <Select
                  value={selected?.sendAsEmail ?? null}
                  onValueChange={(email) => setChoice(email)}
                >
                  <SelectTrigger aria-label="Send from">
                    <SelectValue placeholder="Choose a sender" />
                  </SelectTrigger>
                  <SelectPopup alignItemWithTrigger={false}>
                    {senders.map(({ sendAsEmail }) => (
                      <SelectItem key={sendAsEmail} value={sendAsEmail}>
                        {sendAsEmail}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
            </div>
            {preview ? (
              <div className="rounded-lg border p-3">
                <MailHtmlFrame
                  prepared={prepareMailHtml(preview, {
                    showRemoteImages: false,
                    inlineImages: NO_IMAGES,
                  })}
                />
                {preview.includes("<img ") ? (
                  <p className="text-muted-foreground text-xs">
                    Images are hidden in this preview.
                  </p>
                ) : null}
              </div>
            ) : (
              <p role="status" className="text-muted-foreground text-sm wrap-anywhere">
                {selected
                  ? "Gmail has no signature for this address."
                  : "This sender is unavailable. Choose another sending address."}
              </p>
            )}
            {hasSignature && changeSender ? (
              <p className="text-muted-foreground text-sm">
                Changing the sender removes the previous signature.
              </p>
            ) : null}
          </>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button
            size="sm"
            variant="link"
            render={
              <a
                href={`https://mail.google.com/mail/?authuser=${encodeURIComponent(account)}#settings/general`}
                target="_blank"
                rel="noopener noreferrer"
              />
            }
          >
            Manage signatures in Gmail
            <ExternalLinkIcon />
          </Button>
          {identities.status === "ready" ? (
            <Button size="sm" variant="ghost-muted" onClick={identities.reload}>
              Refresh
            </Button>
          ) : null}
        </div>
      </DialogPanel>
      {hasSignature || changeSender || preview ? (
        <DialogFooter>
          {changeSender ? (
            <Button
              size="sm"
              variant={preview ? "outline" : "default"}
              onClick={() => onInsert(hasSignature ? null : undefined, selected.sendAsEmail)}
            >
              Use sender only
            </Button>
          ) : hasSignature ? (
            <Button size="sm" variant="outline" onClick={() => onInsert(null, sender)}>
              Remove signature
            </Button>
          ) : null}
          {preview && signature && selected ? (
            <Button size="sm" onClick={() => onInsert(signature, selected.sendAsEmail)}>
              {changeSender
                ? "Use sender and signature"
                : hasSignature
                  ? "Replace signature"
                  : "Insert signature"}
            </Button>
          ) : null}
        </DialogFooter>
      ) : null}
    </>
  );
}
