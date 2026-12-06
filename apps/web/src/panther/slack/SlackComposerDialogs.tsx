import type { Editor } from "@tiptap/core";
import { useId, useState, type ReactNode } from "react";

import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Textarea } from "~/components/ui/textarea";

/** Slack caps scheduling at 120 days ahead. */
const MAX_SCHEDULE_MS = 120 * 86_400_000;

export function SnippetDialog({
  onSubmit,
  onClose,
}: {
  readonly onSubmit: (title: string, text: string) => void;
  readonly onClose: () => void;
}) {
  const id = useId();
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  return (
    <Dialog open onOpenChange={(dialogOpen) => !dialogOpen && onClose()}>
      <DialogPopup className="sm:max-w-lg">
        <form
          className="contents"
          onSubmit={(event) => {
            event.preventDefault();
            if (text.trim() === "") return;
            onSubmit(title, text);
            onClose();
          }}
        >
          <DialogHeader>
            <DialogTitle>Create a text snippet</DialogTitle>
            <DialogDescription>It's shared as a file with your message.</DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="flex flex-col gap-3">
              <Field label="Title (optional)" id={`${id}-title`}>
                <Input
                  id={`${id}-title`}
                  autoFocus
                  value={title}
                  onChange={(event) => setTitle(event.currentTarget.value)}
                />
              </Field>
              <Field label="Content" id={`${id}-content`}>
                <Textarea
                  id={`${id}-content`}
                  rows={10}
                  spellCheck={false}
                  value={text}
                  onChange={(event) => setText(event.currentTarget.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                      event.preventDefault();
                      event.currentTarget.form?.requestSubmit();
                    }
                  }}
                />
              </Field>
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={text.trim() === ""}>
              Add snippet
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

function Field({
  label,
  id,
  children,
}: {
  readonly label: string;
  readonly id: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
    </div>
  );
}

const withProtocol = (url: string) =>
  /^[a-z][a-z0-9+.-]*:/i.test(url) ? url : `https://${url.replace(/^\/+/, "")}`;

export function LinkDialog({
  editor,
  onClose,
}: {
  readonly editor: Editor;
  readonly onClose: () => void;
}) {
  const [initial] = useState(() => {
    if (editor.isActive("link")) editor.chain().extendMarkRange("link").run();
    const { from, to, empty } = editor.state.selection;
    return {
      href: (editor.getAttributes("link").href as string | undefined) ?? "",
      text: empty ? "" : editor.state.doc.textBetween(from, to, " "),
      empty,
      linked: editor.isActive("link"),
    };
  });
  const id = useId();
  const [text, setText] = useState(initial.text);
  const [url, setUrl] = useState(initial.href);
  const valid = url.trim() !== "" && (!initial.empty || text.trim() !== "");
  return (
    <Dialog open onOpenChange={(dialogOpen) => !dialogOpen && onClose()}>
      <DialogPopup className="sm:max-w-md">
        <form
          className="contents"
          onSubmit={(event) => {
            event.preventDefault();
            if (!valid) return;
            const href = withProtocol(url.trim());
            if (initial.empty) {
              editor
                .chain()
                .focus()
                .insertContent({
                  type: "text",
                  text: text.trim(),
                  marks: [{ type: "link", attrs: { href } }],
                })
                .unsetMark("link")
                .insertContent(" ")
                .run();
            } else {
              editor.chain().focus().extendMarkRange("link").setLink({ href }).run();
            }
            onClose();
          }}
        >
          <DialogHeader>
            <DialogTitle>{initial.linked ? "Edit link" : "Add link"}</DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <div className="flex flex-col gap-3">
              {initial.empty ? (
                <Field label="Text" id={`${id}-text`}>
                  <Input
                    id={`${id}-text`}
                    autoFocus
                    value={text}
                    onChange={(event) => setText(event.currentTarget.value)}
                  />
                </Field>
              ) : null}
              <Field label="Link" id={`${id}-url`}>
                <Input
                  id={`${id}-url`}
                  autoFocus={!initial.empty}
                  type="url"
                  nativeInput
                  placeholder="https://"
                  value={url}
                  onChange={(event) => setUrl(event.currentTarget.value)}
                />
              </Field>
            </div>
          </DialogPanel>
          <DialogFooter>
            {initial.linked ? (
              <Button
                type="button"
                variant="ghost-destructive"
                onClick={() => {
                  editor.chain().focus().extendMarkRange("link").unsetLink().run();
                  onClose();
                }}
              >
                Remove link
              </Button>
            ) : null}
            <span className="flex-1" />
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!valid}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

const localInputValue = (date: Date) => {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

export function ScheduleDialog({
  onSubmit,
  onClose,
}: {
  readonly onSubmit: (date: Date) => void;
  readonly onClose: () => void;
}) {
  const [opened] = useState(() => new Date());
  const [value, setValue] = useState(() => {
    const start = new Date(opened);
    start.setHours(start.getHours() + 1, 0, 0, 0);
    return localInputValue(start);
  });
  const date = value === "" ? null : new Date(value);
  const valid =
    date !== null &&
    !Number.isNaN(date.getTime()) &&
    date.getTime() > opened.getTime() + 60_000 &&
    date.getTime() < opened.getTime() + MAX_SCHEDULE_MS;
  return (
    <Dialog open onOpenChange={(dialogOpen) => !dialogOpen && onClose()}>
      <DialogPopup className="sm:max-w-sm">
        <form
          className="contents"
          onSubmit={(event) => {
            event.preventDefault();
            if (!valid) return;
            onSubmit(date);
            onClose();
          }}
        >
          <DialogHeader>
            <DialogTitle>Schedule message</DialogTitle>
            <DialogDescription>
              Slack sends it at this time, up to 120 days ahead.
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <Input
              autoFocus
              type="datetime-local"
              nativeInput
              aria-label="Send at"
              min={localInputValue(opened)}
              value={value}
              onChange={(event) => setValue(event.currentTarget.value)}
            />
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!valid}>
              Schedule
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
