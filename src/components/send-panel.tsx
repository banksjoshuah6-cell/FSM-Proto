"use client";

import { useState } from "react";

/**
 * A quote or an invoice, ready to send from your own email.
 *
 * This app does not send the mail. That is deliberate: the reply — an approval,
 * or a question about a charge — has to land in a mailbox somebody reads, not
 * in a no-reply address belonging to a web app. Sending it yourself also
 * means it goes from your own domain, with your signature, and nothing silently
 * stops working when an API key expires.
 *
 * So the job here is to make the copy-and-paste trivial and the text good. The
 * body is editable before you copy it, because the covering note is the part
 * worth tailoring and nobody should have to go back and edit the quote to
 * change one sentence of an email.
 */
export function SendPanel({
  subject,
  body,
  to,
  disabled,
}: {
  subject: string;
  body: string;
  to: string;
  disabled: boolean;
}) {
  const [text, setText] = useState(body);
  const [copied, setCopied] = useState<"subject" | "body" | null>(null);

  // Re-read the composed body when the quote changes underneath us.
  //
  // useState only reads its argument on the first render, so without this the
  // textarea kept whatever the email said when the page first loaded: add a
  // line, and the server would recompose the email while this box still showed
  // the old one. Copying that would send the customer a quote missing the line
  // just added to it — wrong in the worst direction, since the total would
  // still be the new one. Any unsaved hand-edits are dropped on purpose: the
  // quote they were written against no longer exists.
  const [composed, setComposed] = useState(body);
  if (body !== composed) {
    setComposed(body);
    setText(body);
  }

  async function copy(what: "subject" | "body", value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(what);
      setTimeout(() => setCopied(null), 1500);
    } catch {
      // Clipboard access needs a secure context, which http on a LAN address
      // is not. The textarea is still there to select from by hand.
      setCopied(null);
    }
  }

  // mailto: has a practical length limit in several mail clients, so it is
  // offered as a convenience for short quotes while Copy is the reliable path.
  const mailto = `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(text)}`;
  const tooLongForMailto = mailto.length > 1900;

  return (
    <div className="space-y-3">
      <div>
        <div className="mb-1 flex items-baseline justify-between gap-2">
          <label htmlFor="quote-subject" className="text-[11px] font-semibold uppercase tracking-wide text-ink-soft">
            Subject
          </label>
          <button type="button" className="link text-xs" onClick={() => copy("subject", subject)}>
            {copied === "subject" ? "Copied" : "Copy"}
          </button>
        </div>
        <input id="quote-subject" readOnly value={subject} className="input" />
      </div>

      <div>
        <div className="mb-1 flex items-baseline justify-between gap-2">
          <label htmlFor="quote-body" className="text-[11px] font-semibold uppercase tracking-wide text-ink-soft">
            Message
          </label>
          <button type="button" className="link text-xs" onClick={() => copy("body", text)}>
            {copied === "body" ? "Copied" : "Copy"}
          </button>
        </div>
        <textarea
          id="quote-body"
          value={text}
          onChange={(event) => setText(event.target.value)}
          className="input min-h-72 font-mono text-[12.5px]"
          spellCheck
        />
        <p className="mt-1 text-xs text-ink-faint">
          Edit it here before you copy. Changes here are not saved to the quote.
        </p>
      </div>

      {!disabled && (
        <div className="flex flex-wrap items-center gap-2">
          {tooLongForMailto ? (
            <p className="text-xs text-ink-soft">
              Too long to hand to your mail client directly — copy the message instead.
            </p>
          ) : (
            <a href={mailto} className="btn btn-secondary">
              Open in your email app
            </a>
          )}
        </div>
      )}
    </div>
  );
}
