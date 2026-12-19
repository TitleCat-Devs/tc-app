import type { ComponentProps, ReactNode, Ref } from "react";

import { cn } from "../../lib/utils";
import { ComposerRecipients } from "./ComposerRecipients";
import { MailBodyEditor } from "./MailBodyEditor";
import { ComposerAttachment, ComposerField } from "./MailComposerFields";
import type { ComposeAttachment, ComposeRequest, PersonalFields } from "./personalDraft";

interface ComposerEditor {
  readonly id: string;
  readonly fields: PersonalFields;
  readonly readOnly: boolean;
  readonly recipientsReadOnly?: boolean;
  readonly focus?: "recipients" | "subject" | "body" | undefined;
  readonly myEmail?: string | undefined;
  readonly subjectLimit?: number;
  readonly plainTextLimit?: number;
  readonly quote?: string | undefined;
  readonly fromControl?: ReactNode;
  readonly beforeBody?: ReactNode;
  readonly afterBody?: ReactNode;
  readonly afterAttachments?: ReactNode;
  readonly preview?: ReactNode;
  readonly onChange: (change: Partial<PersonalFields>) => void;
  readonly onError?: ((message: string) => void) | undefined;
  readonly readAttachment?: ((file: ComposeAttachment) => Promise<Uint8Array>) | undefined;
  readonly files?: ReadonlyArray<
    ComponentProps<typeof ComposerAttachment> & { readonly key: string }
  >;
  readonly renderFooter?: (tools: ReactNode, editing: boolean) => ReactNode;
}

export function MailComposer({
  title,
  placement,
  sectionRef,
  onSendShortcut,
  onEscape,
  header,
  notice,
  editor,
  children,
}: {
  readonly title: string;
  readonly placement: ComposeRequest["placement"];
  readonly sectionRef?: Ref<HTMLElement> | undefined;
  readonly onSendShortcut?: (() => void) | undefined;
  readonly onEscape?: (() => void) | undefined;
  readonly header?: ReactNode;
  readonly notice?: ReactNode;
} & (
  | { readonly editor: ComposerEditor; readonly children?: never }
  | { readonly editor?: never; readonly children: ReactNode }
)) {
  const renderActions = (tools: ReactNode, editing: boolean) =>
    editor && (
      <>
        {editor.afterBody}
        {editor.files?.length ? (
          <ul className="divide-y divide-border px-3 pb-2 @lg/reader:px-4" aria-label="Attachments">
            {editor.files.map(({ key, ...file }) => (
              <ComposerAttachment key={key} {...file} />
            ))}
          </ul>
        ) : null}
        {editor.afterAttachments}
        {editor.renderFooter ? (
          <footer className="flex min-h-14 flex-wrap items-center gap-1.5 border-t px-3 py-2 @lg/reader:px-4 pointer-coarse:gap-2 sm:pointer-coarse:gap-3">
            {editor.renderFooter(tools, editing)}
          </footer>
        ) : null}
      </>
    );
  return (
    <section
      ref={sectionRef}
      aria-label={title}
      className={cn(
        "@container/composer flex min-w-0 scroll-my-3 flex-col rounded-xl border bg-card text-card-foreground",
        placement === "standalone" && "min-h-0 flex-1",
      )}
      onKeyDown={(event) => {
        if (event.defaultPrevented || !event.currentTarget.contains(event.target as Node)) return;
        if (onSendShortcut && event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          if (!event.repeat && !event.nativeEvent.isComposing) onSendShortcut();
        }
        if (onEscape && event.key === "Escape") {
          event.preventDefault();
          onEscape();
        }
      }}
    >
      {header ? (
        <header className="flex min-h-11 items-center gap-2 border-b py-1.5 ps-3 pe-2 text-muted-foreground text-xs @lg/reader:ps-4">
          {header}
        </header>
      ) : null}
      {notice}
      {editor ? (
        <>
          <div className="px-3 @lg/reader:px-4">
            {editor.fromControl}
            <ComposerRecipients
              key={editor.id}
              fields={editor.fields}
              readOnly={editor.readOnly}
              fixed={editor.recipientsReadOnly ?? false}
              autoFocus={editor.focus === "recipients"}
              onChange={editor.onChange}
              myEmail={editor.myEmail}
            />
            <ComposerField
              label="Subject"
              value={editor.fields.subject}
              autoFocus={editor.focus === "subject"}
              readOnly={editor.readOnly}
              maxLength={editor.subjectLimit}
              onChange={(subject) => editor.onChange({ subject })}
            />
          </div>
          {editor.beforeBody}
          {editor.preview !== undefined ? (
            <>
              {editor.preview}
              {renderActions(null, false)}
            </>
          ) : (
            <MailBodyEditor
              key={editor.id}
              fields={editor.fields}
              readOnly={editor.readOnly}
              autoFocus={editor.focus === "body"}
              onChange={editor.onChange}
              onError={editor.onError}
              placement={placement}
              quote={editor.quote}
              readAttachment={editor.readAttachment}
              plainTextLimit={editor.plainTextLimit}
            >
              {renderActions}
            </MailBodyEditor>
          )}
        </>
      ) : (
        children
      )}
    </section>
  );
}
