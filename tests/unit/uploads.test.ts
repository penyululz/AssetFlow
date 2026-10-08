/** Audit H04: which upload owns a form is shared by every copy of the form, and only the owner may finish. */
import { beforeEach, expect, test } from "vitest";
import { clearAllDrafts, getDraft, setDraft } from "@/lib/client/drafts";
import { beginUpload, completeUpload, failUpload, ownsUpload, pendingUpload, releaseUpload } from "@/lib/client/uploads";

const USER = "user-1";
const FORM = "assess:attach:chain-1";
type Draft = { caption: string; fileId: string | null; fileName: string | null };
const merge = (fileId: string, fileName: string) => (current: Draft | undefined) => ({ caption: current?.caption ?? "", fileId, fileName });
beforeEach(() => clearAllDrafts());

test("a form opened again while a file is on its way sees that upload and cannot start another", () => {
  const first = beginUpload(USER, FORM, { name: "crack.png", size: 100 })!;
  expect(first).toBeTruthy();
  // the remounted copy reads the same store
  expect(pendingUpload(USER, FORM)).toMatchObject({ fileName: "crack.png", phase: "sending" });
  expect(beginUpload(USER, FORM, { name: "other.png", size: 50 })).toBeNull();
  // a caption typed into the new copy while the first upload is still going
  setDraft<Draft>(USER, FORM, { caption: "Crack, lower left", fileId: null, fileName: null });
  expect(completeUpload<Draft>(USER, FORM, first, merge("file-1", "crack.png"))).toBe(true);
  expect(getDraft<Draft>(USER, FORM)).toEqual({ caption: "Crack, lower left", fileId: "file-1", fileName: "crack.png" });
  expect(pendingUpload(USER, FORM)).toBeUndefined();
});

test("an upload that was given up on changes nothing when it finishes", () => {
  const first = beginUpload(USER, FORM, { name: "wrong.png", size: 100 })!;
  releaseUpload(USER, FORM); // the person stops waiting and chooses again
  const second = beginUpload(USER, FORM, { name: "right.png", size: 80 })!;
  setDraft<Draft>(USER, FORM, { caption: "The right photo", fileId: null, fileName: null });
  // the first one arrives late: it does not own the form, so it touches neither the draft nor the other upload
  expect(ownsUpload(USER, FORM, first)).toBe(false);
  expect(completeUpload<Draft>(USER, FORM, first, merge("file-wrong", "wrong.png"))).toBe(false);
  failUpload(USER, FORM, first, "late failure");
  expect(getDraft<Draft>(USER, FORM)).toEqual({ caption: "The right photo", fileId: null, fileName: null });
  expect(pendingUpload(USER, FORM)).toMatchObject({ token: second, fileName: "right.png", phase: "sending" });
  expect(completeUpload<Draft>(USER, FORM, second, merge("file-right", "right.png"))).toBe(true);
  expect(getDraft<Draft>(USER, FORM)).toMatchObject({ fileId: "file-right", caption: "The right photo" });
});

test("a failed upload is shown by every copy of the form and does not block the next one; other forms are untouched", () => {
  const token = beginUpload(USER, FORM, { name: "big.pdf", size: 999 })!;
  failUpload(USER, FORM, token, "That file is too large.");
  expect(pendingUpload(USER, FORM)).toMatchObject({ phase: "failed", message: "That file is too large." });
  expect(beginUpload(USER, FORM, { name: "small.pdf", size: 9 })).toBeTruthy();
  expect(pendingUpload(USER, "assess:attach:chain-2")).toBeUndefined();
  expect(pendingUpload("user-2", FORM)).toBeUndefined();
});
