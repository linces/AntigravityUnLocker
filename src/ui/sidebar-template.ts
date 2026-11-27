/**
 * AG Universal AI — Sidebar Webview HTML Template
 *
 * Builds the strict-CSP Webview markup connecting styles and client script.
 */

import { getSidebarCss } from './sidebar-styles';
import { getSidebarScript } from './sidebar-script';

export interface SidebarHtmlParams {
  cspSource: string;
  nonce: string;
  optionsHtml: string;
  sessionOpts: string;
  modelOpts: string;
  activeModel: string;
}

export function getSidebarBody(params: Omit<SidebarHtmlParams, 'cspSource' | 'nonce'>): string {
  const { optionsHtml, sessionOpts, modelOpts, activeModel } = params;
  return `
  <div class="hdr">
    <div class="hdr-row">
      <span class="brand"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:middle"><rect x="3" y="11" width="18" height="10" rx="2"/><circle cx="12" cy="5" r="2"/><path d="M12 7v4"/><line x1="8" y1="16" x2="8" y2="16"/><line x1="16" y1="16" x2="16" y2="16"/></svg> AG AI</span>
      <div class="session-bar" style="display: flex; align-items: center; gap: 4px; flex: 1; max-width: 170px; margin: 0 4px;">
        <select id="selSession" class="hdr-select" title="Switch Chat Session" style="background: var(--card-bg); color: var(--fg); border: 1px solid var(--border); border-radius: 4px; font-size: 11px; padding: 2px 4px; width: 100%; text-overflow: ellipsis; outline: none; cursor: pointer;">
          ${sessionOpts || '<option value="">New Chat</option>'}
        </select>
        <button type="button" class="ibtn" id="btnNewSession" title="New Chat Session"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg></button>
        <button type="button" class="ibtn" id="btnDelSession" title="Delete Session"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M10 11v6M14 11v6"/></svg></button>
      </div>
      <div class="hdr-btns">
        <span class="badge" id="ruleBadge" style="background: #1e293b; color: #94a3b8; border: 1px solid #334155; font-size: 9px; cursor: pointer; padding: 2px 6px; display: none;" title="Active Workspace Rules & Domains">Rules</span>
        <span class="badge" id="customToolsBadge" style="background: #18202c; color: #7dd3fc; border: 1px solid #0284c7; font-size: 9px; cursor: pointer; padding: 2px 6px; display: none;" title="Loaded Workspace Custom Tools (.ag/tools/*.tool.json)">Tools</span>
        <button type="button" class="ibtn" id="btnClear" title="Clear Messages"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg></button>
        <button type="button" class="ibtn" id="btnDash" title="Dashboard"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/></svg></button>
      </div>
    </div>
  </div>

  <div id="chat">
    <div class="msg assistant"><div class="msg-body">Welcome to <b>AG Universal AI</b>! Describe what to build or ask AI.</div></div>
  </div>

  <div class="input-card">
    <div id="mentionPopup" class="mention-popup" style="display: none;"></div>
    <div class="chips" id="chips">
      <span class="chip" data-c="@file:">@file</span>
      <span class="chip" data-c="@git ">@git</span>
      <span class="chip" data-c="@problems ">@problems</span>
      <span class="chip" data-c="@workspace ">@workspace</span>
      <span class="chip" data-c="/rules ">/rules</span>
      <span class="chip" data-c="/tools ">/tools</span>
      <span class="chip" data-c="/memory ">/memory</span>
      <span class="chip" data-c="@supervisor ">@supervisor</span>
      <span class="chip" data-c="@coder ">@coder</span>
      <span class="chip" data-c="@security ">@security</span>
      <span class="chip" data-c="/explain ">/explain</span>
      <span class="chip" data-c="/refactor ">/refactor</span>
      <span class="chip" data-c="/review ">/review</span>
    </div>

    <div id="attachmentBar" class="attachment-bar" style="display: none;"></div>

    <textarea id="inp" placeholder="Describe what to build..."></textarea>

    <div class="card-toolbar">
      <div class="tb-left">
        <button type="button" class="ibtn" id="btnAttachFile" title="Attach File"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg></button>
        <button type="button" class="ibtn" id="btnToggleKey" title="API Key Settings"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="7.5" cy="15.5" r="5.5"/><path d="M12 11l9-9M17 2l4 4M15 4l2 2"/></svg></button>
        <div class="mode-switch" id="modeSwitch" title="Execution Mode: Ask (chat), Plan (read-only tools), Agent (full tools)">
          <button type="button" class="mode-btn active" data-mode="ask" title="Ask: Chat Q&A">Ask</button>
          <button type="button" class="mode-btn" data-mode="plan" title="Plan: Read-only inspection and implementation planning">Plan</button>
          <button type="button" class="mode-btn" data-mode="agent" title="Agent: Full autonomous tools with diff approval">Agent</button>
        </div>
        <div class="pill-select" id="personaSelectWrap" title="Active Persona (SynAI Swarm)">
          <select id="selPersona">
            <option value="supervisor" selected>Supervisor</option>
            <option value="planner">Planner</option>
            <option value="coder">Coder</option>
            <option value="security">Security</option>
            <option value="reviewer">Reviewer</option>
          </select>
        </div>
        <div class="pill-select" title="Active AI Provider">
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>
          <select id="selProv">${optionsHtml}</select>
        </div>
        <div class="pill-select" id="modelSelectWrap" style="${activeModel ? 'display: inline-flex;' : 'display: none;'}" title="Active Model">
          <select id="selModel">${modelOpts}</select>
          <button type="button" class="ibtn" id="btnRefreshModels" title="Auto-discover models from provider API" style="padding: 1px 4px; font-size: 10px; margin-left: 2px; border: none; background: transparent; cursor: pointer;"><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg></button>
        </div>
        <div class="keybar" id="keybar">
          <input type="password" id="keyIn" placeholder="API Key..." />
          <span id="btnSaveKey" style="cursor:pointer;" title="Save Key"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg></span>
        </div>
      </div>
      <button type="button" id="btnSend" class="send-pill">Send <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/></svg></button>
      <button type="button" id="btnStop" class="stop-pill" title="Stop active execution">Stop</button>
    </div>
  </div>`;
}

export function getSidebarHtml(params: SidebarHtmlParams): string {
  const { cspSource, nonce, optionsHtml, sessionOpts, modelOpts, activeModel } = params;
  return (
    '<!DOCTYPE html>\n<html lang="en">\n<head>\n' +
    '<meta charset="UTF-8">\n' +
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src ' +
    cspSource +
    ' https: data: blob:; font-src ' +
    cspSource +
    ' https: data:; style-src ' +
    cspSource +
    ' \'unsafe-inline\'; script-src ' +
    cspSource +
    ' \'nonce-' +
    nonce +
    '\'; connect-src ' +
    cspSource +
    ' https: http: ws: wss:;">\n' +
    '<meta name="viewport" content="width=device-width, initial-scale=1.0">\n' +
    '<style>\n' +
    getSidebarCss() +
    '\n</style>\n' +
    '</head>\n<body>\n' +
    '<div id="agWebviewStatus" style="font-size: 10px; color: #ff5555; background: rgba(255,0,0,0.15); padding: 4px 8px; display: none; text-align: center; border-bottom: 1px solid rgba(255,0,0,0.3);"></div>\n' +
    getSidebarBody({ optionsHtml, sessionOpts, modelOpts, activeModel }) +
    '\n<script nonce="' +
    nonce +
    '">\n' +
    getSidebarScript() +
    '\n</script>\n' +
    '</body>\n</html>'
  );
}
