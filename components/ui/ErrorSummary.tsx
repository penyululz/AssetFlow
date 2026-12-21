"use client";

import type { ReactNode } from "react";
import { Icon } from "./Icon";

export type SummaryLink = { key: string | number; target: string; text: ReactNode };

/**
 * The box at the top of a form that says why it was not saved. Each problem is a link that moves the cursor to its field,
 * so a person using the keyboard or a screen reader goes straight to what needs fixing.
 * The box itself takes the focus after a failed save (give it `id` and focus that element).
 */
export function ErrorSummary({ id, testId, message, links, refId }: { id: string; testId: string; message: ReactNode; links: SummaryLink[]; refId?: string | null }) {
  return (
    <div className="error-summary" id={id} tabIndex={-1} role="alert" data-testid={testId}>
      <p>
        <Icon name="warning" /> {message}
      </p>
      {links.length > 0 && (
        <ul>
          {links.map((link) => (
            <li key={link.key}>
              <a
                href={`#${link.target}`}
                onClick={(event) => {
                  event.preventDefault();
                  document.getElementById(link.target)?.focus();
                }}
              >
                {link.text}
              </a>
            </li>
          ))}
        </ul>
      )}
      {refId && (
        <p className="muted">
          Reference <span className="tag plain">{refId}</span>
        </p>
      )}
    </div>
  );
}

/** Links for problems reported by field path, each going to that field. */
export const fieldLinks = (issues: { path: string; message: string }[], fieldId: (path: string) => string): SummaryLink[] =>
  issues.map((issue) => ({ key: issue.path, target: fieldId(issue.path), text: issue.message }));
