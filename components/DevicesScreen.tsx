"use client";

import { useCallback, useEffect, useState } from "react";
import { ApiError, read } from "@/lib/client/api";
import { formatDateTime } from "@/lib/client/format";
import { useShell } from "./AppShell";
import { Icon } from "./Icon";
import { useForm } from "./useForm";

type Device = { id: string; name: string; owner: string; ownerId: string; pairedAt: string; lastSeenAt: string | null; leaseUntil: string; revoked: boolean };

/**
 * Windows computers paired with this person's account in a shared workspace: approve a new one with the code
 * it shows, see when each was last connected and until when it may work offline, and remove one.
 */
export function DevicesScreen() {
  const shell = useShell();
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const isAdmin = shell.user.role === "administrator";

  const load = useCallback(async () => {
    try {
      setDevices((await read<{ devices: Device[] }>("/api/devices")).devices);
      setError(null);
    } catch (failure) {
      setError(failure instanceof ApiError ? failure.message : "AssetFlow did not answer.");
      setDevices((current) => current ?? []);
    }
  }, []);
  useEffect(() => void load(), [load]);

  const approve = useForm("device:approve", { code: "" });
  const [issue, setIssue] = useState<string | null>(null);

  return (
    <div className="stack-lg">
      <header className="page-head">
        <div>
          <h1>Paired computers</h1>
          <p className="muted">A Windows computer with AssetFlow installed can keep a copy of the team workspace and go on working without a connection for up to seven days. It signs in with its own key, never with your password.</p>
        </div>
      </header>

      {error && (
        <p className="notice" role="status">
          <Icon name="info" /> {error}
          <button type="button" className="button quiet" onClick={() => void load()}>Refresh</button>
        </p>
      )}

      <form
        className="card stack"
        noValidate
        data-testid="device-approve"
        onSubmit={(event) => {
          event.preventDefault();
          setIssue(null);
          void approve.save<{ deviceName: string }>(
            "device.approve",
            { code: approve.value.code },
            (result) => {
              shell.toast({ message: `Approved ${result.deviceName}. It will finish pairing by itself in a moment.` });
              void load();
            },
            () => undefined,
            (failure) => setIssue(failure.issues[0]?.message ?? failure.message),
          );
        }}
      >
        <h2>Pair a computer</h2>
        <ol className="bullets numbered">
          <li>On the other computer, open AssetFlow and choose Connect to a team workspace. It shows a code of eight characters.</li>
          <li>Type that code here. Approve only a code from a computer you are sitting at.</li>
        </ol>
        <div className="field">
          <label className="label" htmlFor="device-code">Code shown on the other computer</label>
          <input id="device-code" className="mono" type="text" value={approve.value.code} onChange={(event) => approve.set({ code: event.target.value })} autoComplete="off" autoCapitalize="characters" spellCheck={false} maxLength={12} placeholder="ABCD-2345" aria-invalid={Boolean(issue) || undefined} aria-describedby="device-code-note" />
          <span id="device-code-note" className={issue ? "field-error" : "hint"} role={issue ? "alert" : undefined}>
            {issue ?? "Codes last ten minutes and work once."}
          </span>
        </div>
        {!issue && approve.problem}
        <div className="actions">
          <button type="submit" className="button primary" disabled={approve.busy || approve.value.code.trim().length < 8}>
            {approve.busy ? "Approving…" : "Approve this computer"}
          </button>
        </div>
      </form>

      {devices === null ? (
        <div className="skeleton" role="status" aria-busy="true" aria-label="Loading paired computers" />
      ) : devices.length === 0 ? (
        <div className="empty">
          <Icon name="monitor" size={32} />
          <p>No computer is paired yet.</p>
        </div>
      ) : (
        <div className="table-wrap">
          <table className="plain-table" data-testid="devices">
            <thead>
              <tr>
                <th scope="col">Computer</th>
                {isAdmin && <th scope="col">Person</th>}
                <th scope="col">Paired</th>
                <th scope="col">Last connected</th>
                <th scope="col">May work offline until</th>
                <th scope="col">Action</th>
              </tr>
            </thead>
            <tbody>
              {devices.map((device) => (
                <tr key={device.id}>
                  <td data-label="Computer">
                    <strong>{device.name}</strong> {device.revoked && <span className="status-chip" data-tone="muted">Removed</span>}
                  </td>
                  {isAdmin && <td data-label="Person">{device.owner}</td>}
                  <td data-label="Paired">{formatDateTime(device.pairedAt)}</td>
                  <td data-label="Last connected">{device.lastSeenAt ? formatDateTime(device.lastSeenAt) : "Never"}</td>
                  <td data-label="May work offline until">{device.revoked ? <span className="muted">No longer</span> : formatDateTime(device.leaseUntil)}</td>
                  <td data-label="Action">
                    {!device.revoked &&
                      (removing === device.id ? (
                        <RemoveForm device={device} onCancel={() => setRemoving(null)} onDone={(next) => { setDevices(next); setRemoving(null); shell.toast({ message: `Removed ${device.name}. Its key no longer works.` }); }} />
                      ) : (
                        <button type="button" className="button small" onClick={() => setRemoving(device.id)} aria-label={`Remove ${device.name}`}>
                          Remove
                        </button>
                      ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function RemoveForm({ device, onCancel, onDone }: { device: Device; onCancel: () => void; onDone: (devices: Device[]) => void }) {
  const form = useForm(`device:revoke:${device.id}`, {});
  const [issue, setIssue] = useState<string | null>(null);
  return (
    <form
      className="stack"
      noValidate
      role="alertdialog"
      aria-label={`Remove ${device.name}?`}
      onSubmit={(event) => {
        event.preventDefault();
        void form.save<{ devices: Device[] }>("device.revoke", { id: device.id }, (result) => onDone(result.devices), () => undefined, (failure) => setIssue(failure.message));
      }}
    >
      <p>Remove {device.name}? It stops working with the team workspace at once. Changes it has not sent yet stay on that computer and are sent if it is paired again.</p>
      {issue && <p className="error-text" role="alert">{issue}</p>}
      <div className="actions">
        <button type="submit" className="button small primary" disabled={form.busy}>{form.busy ? "Removing…" : "Remove it"}</button>
        <button type="button" className="button small quiet" onClick={() => { form.abandon(); onCancel(); }}>Cancel</button>
      </div>
    </form>
  );
}
