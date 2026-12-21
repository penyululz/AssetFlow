"use client";
import { productName, editionNotice } from "@/lib/edition/product";

import Link from "next/link";
import {formatDate} from "@/lib/client/format";
import type {HomeSummary} from "@/lib/client/types";
import type {GoogleStatus} from "@/lib/server/backup/google-link";
import {FlowHeading,FlowPanel,FlowRow,Glyph} from "../ui/FlowUI";
import {useWorkspaceData} from "./WorkspaceData";

export const localSettings="/settings?view=local";

function BackHome(){
  return <Link href="/" className="button">Back to my workspace</Link>;
}

export function LocalPreferences({summary}:{summary:HomeSummary}){
  const site=summary.labs.find(l=>l.id===summary.lastUsed?.labId)??summary.labs[0];
  const {data,fallback}=useWorkspaceData<GoogleStatus>("/api/google");
  const copy=data?.copies[0];
  return <div className="af-tools af-local-tools">
    <FlowHeading title="Settings" kicker="Settings  /  On this PC" subtitle="These preferences apply to this PC."/>
    <div className="af-panels">
      <div className="af-stack">
        <FlowPanel title="On this PC">
          <dl>
            <div><dt>Workspace</dt><dd>Standalone</dd></div>
            <div><dt>Edition</dt><dd>{productName}{editionNotice && <small> · {editionNotice}</small>}</dd></div>
            <div><dt>Version</dt><dd>{process.env.APP_VERSION}</dd></div>
            <div><dt>Appearance</dt><dd>Follows this PC</dd></div>
            <div><dt>Asset tag prefix</dt><dd>{site?.code??"Set when you create a site"}</dd></div>
            <div><dt>Last backup</dt><dd>{data?(copy?formatDate(copy.at):"No backups recorded"):fallback}</dd></div>
          </dl>
        </FlowPanel>
        <div className="af-local-info"><Glyph name="info"/><span className="af-copy"><strong>Local workspace</strong>
          <small>Records stay on this PC unless you choose to send encrypted backups to Google Drive.</small>
        </span></div>
        <BackHome/>
      </div>
      <FlowPanel title="Local data">
        <FlowRow icon="upload" title="Import workbook" detail="Review before importing" href="/import"/>
        <FlowRow icon="archive" title="Backups" detail="Local backups and Google Drive" href="/settings?view=protection"/>
        <FlowRow icon="gear" title="Asset defaults" detail="Tags and due dates" href="/settings?view=defaults"/>
      </FlowPanel>
    </div>
  </div>;
}
