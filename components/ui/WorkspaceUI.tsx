"use client";

import { useId, useRef, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from "react";
import { Icon } from "./Icon";
import { ErrorSummary } from "./ErrorSummary";

export function Brand() {
  return <span className="ws-brand"><img alt="" width={32} height={32} src="/branding/assetflow-v1/app-icon-96.png" />AssetFlow</span>;
}

export function Button({ primary, className = "", ...props }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type"> & { primary?: boolean }) {
  return <button type="button" className={"ws-action " + (primary ? "ws-primary " : "") + className} {...props} />;
}

export function Field({ label, ...props }: InputHTMLAttributes<HTMLInputElement> & { label: string }) {
  return <label className="ws-field">{label}<input {...props} /></label>;
}

export function Status({ children, warn }: { children: ReactNode; warn?: boolean }) {
  return <span className={"ws-status" + (warn ? " ws-warn" : "")}>{children}</span>;
}

export function Card({ title, children }: { title?: string; children: ReactNode }) {
  return <section className="ws-card">{title && <h2>{title}</h2>}{children}</section>;
}

export function Problem({ message }: { message: string }) {
  const id = useId();
  return message ? <ErrorSummary id={id} testId="host-error" message={message} links={[]} /> : null;
}

/** Data that could not be read: what went wrong, and one button to ask again. */
export function LoadFailed({ message, retry }: { message: string; retry: () => void }) {
  return message ? <div className="ws-failed"><Problem message={message}/><Button onClick={retry}>Try again</Button></div> : null;
}

export function Tabs({ tabs, current, choose }: { tabs: string[]; current: string; choose: (tab: string) => void }) {
  return <div className="ws-tabs">{tabs.map(tab => <button key={tab} type="button" aria-pressed={current === tab} onClick={() => choose(tab)}>{tab}</button>)}</div>;
}

export function Steps({ step }: { step: number }) {
  return <ol className="ws-steps">{["Details", "Record work", "Test"].map((label, i) =>
    <li key={label} aria-current={step === i + 1 ? "step" : undefined}><b>{i + 1}</b> {label}</li>)}</ol>;
}

export function Confirm({ title, children, accept, disabled }: { title: string; children: ReactNode; accept: () => void; disabled?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  return <>
    <Button primary disabled={disabled} onClick={() => ref.current?.showModal()}>{title}</Button>
    <dialog ref={ref} aria-labelledby={id} className="ws-dialog">
      <h2 id={id}>{title}</h2>{children}
      <div className="ws-row">
        <Button onClick={() => ref.current?.close()}>Cancel</Button>
        <Button primary disabled={disabled} onClick={() => { ref.current?.close(); accept(); }}><Icon name="check" />Confirm</Button>
      </div>
    </dialog>
  </>;
}

export function Appearance() {
  return <label className="ws-appearance">Appearance
    <select defaultValue={typeof document === "undefined" ? "system" : (document.documentElement.dataset.appearance ?? "system")} onChange={e => { document.documentElement.dataset.appearance = e.target.value; }}>
      <option value="system">System</option><option value="light">Light</option><option value="dark">Dark</option>
    </select>
  </label>;
}
