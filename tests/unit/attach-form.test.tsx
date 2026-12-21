// @vitest-environment jsdom
/**
 * Audit H04 and T01, with the real component rendered by React in a DOM: an upload started in one copy of the
 * attach form, the form closed and opened again, the upload given up on, and its answer arriving late.
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

type Stored = { id: string; name: string; mime: string; size: number };
const uploads: { file: File; finish: (stored: Stored) => void; fail: (error: unknown) => void }[] = [];
const writes: { action: string; payload: unknown }[] = [];
const toast = vi.fn();

vi.mock("@/components/shell/AppShell", () => {
  const shell = () => ({ user: { id: "user-1" }, toast });
  return { useShell: shell, useManagement: shell, useFormChanges: () => undefined };
});
vi.mock("@/lib/client/api", async (original) => ({
  ...(await original<typeof import("@/lib/client/api")>()),
  upload: (file: File) => new Promise<Stored>((finish, fail) => uploads.push({ file, finish, fail })),
  write: async (action: string, payload: unknown) => {
    writes.push({ action, payload });
    return { assessment: { id: "rev-1" } };
  },
}));

import { AttachForm } from "@/components/maintenance/AssessmentAttachments";
import { clearAllDrafts, getDraft } from "@/lib/client/drafts";
import type { Assessment } from "@/lib/client/types";

const assessment = { id: "rev-1", chainId: "chain-1", ref: "ASM-00001", attachments: [] } as unknown as Assessment;
const file = (name: string) => new File([new Uint8Array(8)], name, { type: "image/png" });
const picker = () => screen.queryByLabelText("Photo or PDF") as HTMLInputElement | null;
const choose = (chosen: File) => fireEvent.change(picker()!, { target: { files: [chosen] } });
const attach = () => fireEvent.click(screen.getByRole("button", { name: /Attach|Sending/ }));
const draft = () => getDraft<{ caption: string; fileId: string | null }>("user-1", "assess:attach:chain-1");

beforeEach(() => {
  uploads.length = 0;
  writes.length = 0;
  clearAllDrafts();
});
afterEach(cleanup);

test("a reopened form shows the upload that is going, cannot start another, and a given-up upload attaches nothing when it answers late", async () => {
  const onChanged = vi.fn();
  const first = render(<AttachForm assessment={assessment} onChanged={onChanged} />);
  choose(file("wrong.png"));
  attach();
  await waitFor(() => expect(uploads).toHaveLength(1));
  expect(screen.getByRole("status").textContent).toContain("Sending wrong.png");

  // The panel is closed and opened again while the file is still on its way.
  first.unmount();
  render(<AttachForm assessment={assessment} onChanged={onChanged} />);
  expect(screen.getByRole("status").textContent).toContain("Sending wrong.png"); // the new copy knows
  expect(picker()).toBeNull(); // there is no picker to start a second upload from
  expect((screen.getByRole("button", { name: "Sending…" }) as HTMLButtonElement).disabled).toBe(true);

  // The person gives up on it. The picker that appears is empty, and Attach does not quietly reuse the old file (T01).
  fireEvent.click(screen.getByRole("button", { name: "Stop waiting and choose again" }));
  expect(picker()!.files?.length ?? 0).toBe(0);
  attach();
  expect((await screen.findByText("Choose a photo or a PDF.")).getAttribute("role")).toBe("alert");
  expect(uploads).toHaveLength(1);

  // A different file, with its own caption.
  choose(file("right.png"));
  fireEvent.change(screen.getByLabelText("What it shows (optional)"), { target: { value: "The right photo" } });
  attach();
  await waitFor(() => expect(uploads).toHaveLength(2));

  // The abandoned upload answers now. It owns nothing: the draft is untouched and nothing is attached for it.
  uploads[0]!.finish({ id: "file-wrong", name: "wrong.png", mime: "image/png", size: 8 });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(writes).toEqual([]);
  expect(draft()).toEqual({ caption: "The right photo", fileId: null, fileName: null });
  expect(screen.getByRole("status").textContent).toContain("Sending right.png");

  // The one that owns the form finishes: exactly one attachment, of the right file, with the right caption.
  uploads[1]!.finish({ id: "file-right", name: "right.png", mime: "image/png", size: 8 });
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toEqual({ action: "assessment.attach", payload: { assessmentId: "rev-1", fileId: "file-right", caption: "The right photo" } });
  await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
  expect(draft()).toBeUndefined(); // the saved draft is cleared
});

test("a caption typed while the file is on its way is the one attached, and a failed upload says so in every copy", async () => {
  const view = render(<AttachForm assessment={assessment} onChanged={() => undefined} />);
  choose(file("crack.png"));
  attach();
  await waitFor(() => expect(uploads).toHaveLength(1));
  fireEvent.change(screen.getByLabelText("What it shows (optional)"), { target: { value: "Crack, lower left" } });
  uploads[0]!.finish({ id: "file-1", name: "crack.png", mime: "image/png", size: 8 });
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]!.payload).toMatchObject({ fileId: "file-1", caption: "Crack, lower left" });

  // a second attachment whose upload fails
  await waitFor(() => expect(picker()).not.toBeNull());
  choose(file("huge.pdf"));
  attach();
  await waitFor(() => expect(uploads).toHaveLength(2));
  view.unmount();
  render(<AttachForm assessment={assessment} onChanged={() => undefined} />);
  uploads[1]!.fail(new Error("network"));
  expect((await screen.findByText(/huge\.pdf: The file could not be sent/)).getAttribute("role")).toBe("alert");
  expect(picker()).not.toBeNull(); // and the person can choose again
  expect(writes).toHaveLength(1);
});
