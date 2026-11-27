/**
 * AG Universal AI — Sidebar Webview Stylesheet
 *
 * Strict opaque B2B surfaces, flat institutional palette (#0284c7),
 * neutral rgba(0, 0, 0, x) elevation shadows, and zero glow/glassmorphism.
 */

export function getSidebarCss(): string {
  return `
      :root {
        --bg: var(--vscode-sideBar-background, #18181a);
        --fg: var(--vscode-sideBar-foreground, #cccccc);
        --border: var(--vscode-widget-border, rgba(255, 255, 255, 0.08));
        --card-bg: var(--vscode-input-background, #222225);
        --card-border: rgba(255, 255, 255, 0.12);
        --accent: var(--vscode-button-background, #007acc);
        --accent-hover: var(--vscode-button-hoverBackground, #1177bb);
        --input-fg: var(--vscode-input-foreground, #dddddd);
        --pill-bg: rgba(255, 255, 255, 0.06);
        --pill-hover: rgba(255, 255, 255, 0.12);
        --pill-active: #04395e;
        --pill-active-border: #007acc;
      }
      * { box-sizing: border-box; margin: 0; padding: 0; }
      body { font-family: var(--vscode-font-family, system-ui, sans-serif); font-size: 15px; color: var(--fg); background: var(--bg); display: flex; flex-direction: column; height: 100vh; overflow: hidden; }

      .hdr { padding: 8px 12px; border-bottom: 1px solid var(--border); display: flex; align-items: center; justify-content: space-between; flex-shrink: 0; background: var(--bg); }
      .hdr-row { display: flex; align-items: center; justify-content: space-between; width: 100%; }
      .brand { font-weight: 700; font-size: 11px; letter-spacing: 0.5px; color: #ffffff; display: flex; align-items: center; gap: 6px; }
      .badge { font-size: 8px; padding: 2px 6px; border-radius: 10px; background: rgba(76,175,80,.2); color: #4caf50; font-weight: 700; }
      .hdr-btns { display: flex; gap: 4px; }
      .ibtn { background: transparent; border: 1px solid var(--border); color: var(--fg); padding: 4px 8px; border-radius: 4px; cursor: pointer; font-size: 12px; transition: background 0.15s ease; }
      .ibtn:hover { background: rgba(255,255,255,.1); }

      #chat { flex: 1; overflow-y: auto; padding: 12px; display: flex; flex-direction: column; gap: 10px; }
      .msg { padding: 10px 12px; border-radius: 8px; line-height: 1.45; font-size: 12px; word-wrap: break-word; animation: fi .15s ease; }
      @keyframes fi { from { opacity: 0; transform: translateY(3px); } to { opacity: 1; transform: translateY(0); } }
      .msg.user { background: rgba(0,122,204,.18); border: 1px solid rgba(0,122,204,.35); align-self: flex-end; max-width: 88%; border-bottom-right-radius: 2px; }
      .msg.assistant { background: rgba(255,255,255,.04); border: 1px solid var(--border); align-self: flex-start; max-width: 96%; border-bottom-left-radius: 2px; }
      .msg-body { width: 100%; }
      .msg-footer { margin-top: 8px; padding-top: 5px; border-top: 1px solid rgba(255,255,255,0.06); display: flex; justify-content: space-between; align-items: center; gap: 6px; flex-wrap: wrap; font-size: 10px; color: var(--fg); opacity: 0.85; }
      .msg-meta { display: inline-flex; align-items: center; gap: 5px; flex-wrap: wrap; font-family: var(--vscode-editor-font-family, monospace); font-size: 10px; }
      .msg-meta-item { background: #18202c; border: 1px solid rgba(255,255,255,0.08); padding: 1px 5px; border-radius: 3px; color: #cbd5e1; }
      .btn-copy-md { background: #18202c; border: 1px solid rgba(255,255,255,0.14); color: #cbd5e1; padding: 2px 7px; border-radius: 4px; font-size: 10px; cursor: pointer; transition: background-color 0.15s ease, color 0.15s ease, border-color 0.15s ease; }
      .btn-copy-md:hover { background: #0284c7; border-color: #0284c7; color: #ffffff; }

      pre { background: #0d0d0d; border: 1px solid #2a2a2a; border-radius: 6px; padding: 10px; margin: 8px 0; overflow-x: auto; }
      .code-hdr { display: flex; justify-content: space-between; align-items: center; background: #1e1e1e; padding: 4px 8px; border-top-left-radius: 6px; border-top-right-radius: 6px; font-size: 10px; color: #aaa; border-bottom: 1px solid #2a2a2a; font-family: monospace; }
      .stepper-step { background: rgba(0,122,204,0.1); border-left: 3px solid var(--accent); padding: 4px 8px; margin: 4px 0; border-radius: 4px; font-size: 11px; }
      code { font-family: var(--vscode-editor-font-family, monospace); font-size: 11px; }
      .cbtn { background: #222; border: 1px solid #444; color: #ccc; padding: 3px 8px; border-radius: 4px; font-size: 10px; cursor: pointer; display: inline-block; }
      .cbtn:hover { background: var(--accent); color: #fff; }

      .checkpoint-card { background: rgba(0, 122, 204, 0.08); border: 1px solid rgba(0, 122, 204, 0.3); border-radius: 8px; padding: 8px 12px; margin: 6px 0; display: flex; flex-direction: column; gap: 8px; animation: fi .2s ease; }
      .ckpt-hdr { display: flex; justify-content: space-between; align-items: center; font-size: 11px; }
      .ckpt-hdr code { background: rgba(0,0,0,0.3); padding: 2px 6px; border-radius: 4px; font-size: 10px; }
      .ckpt-label { font-size: 10px; color: var(--fg); opacity: 0.8; max-width: 50%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .ckpt-actions { display: flex; gap: 6px; }
      .btn-ckpt { padding: 4px 10px; border-radius: 4px; font-size: 11px; cursor: pointer; border: 1px solid transparent; font-weight: 500; transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease; }
      .btn-ckpt-rollback { background: #5a1e1e; border-color: #8b2e2e; color: #ffcccc; }
      .btn-ckpt-rollback:hover { background: #7a2828; color: #ffffff; }
      .btn-ckpt-diff { background: #1e3a5a; border-color: #2e5a8b; color: #cce5ff; }
      .btn-ckpt-diff:hover { background: #284f7a; color: #ffffff; }

      .input-card { margin: 8px 10px 10px 10px; background: var(--card-bg); border: 1px solid var(--card-border); border-radius: 10px; padding: 8px 10px; display: flex; flex-direction: column; gap: 6px; flex-shrink: 0; box-shadow: 0 4px 16px rgba(0,0,0,0.25); transition: border-color 0.15s ease; }
      .input-card:focus-within { border-color: var(--accent); }

      .chips { display: flex; gap: 4px; overflow-x: auto; padding-bottom: 4px; scrollbar-width: none; }
      .chips::-webkit-scrollbar { display: none; }
      .chip { white-space: nowrap; background: var(--pill-bg); border: 1px solid var(--border); color: var(--fg); padding: 2px 7px; border-radius: 12px; font-size: 10px; cursor: pointer; font-weight: 500; transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease; }
      .chip:hover { background: var(--accent); color: #ffffff; border-color: var(--accent); }

      textarea { width: 100%; background: transparent; color: var(--input-fg); border: none; font-size: 12px; resize: none; min-height: 48px; max-height: 140px; font-family: inherit; outline: none; line-height: 1.4; }

      .card-toolbar { display: flex; align-items: center; justify-content: space-between; padding-top: 6px; border-top: 1px solid rgba(255,255,255,0.06); gap: 6px; }
      .tb-left { display: flex; align-items: center; gap: 6px; flex: 1; min-width: 0; overflow-x: auto; scrollbar-width: none; }
      .tb-left::-webkit-scrollbar { display: none; }

      .pill { display: inline-flex; align-items: center; gap: 4px; background: var(--pill-bg); border: 1px solid var(--border); color: var(--fg); padding: 3px 8px; border-radius: 14px; font-size: 11px; cursor: pointer; user-select: none; transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease; white-space: nowrap; }
      .pill:hover { background: var(--pill-hover); border-color: rgba(255,255,255,0.2); }
      .pill.active { background: var(--pill-active); border-color: var(--pill-active-border); color: #ffffff; font-weight: 600; }

      .pill-select { display: inline-flex; align-items: center; gap: 4px; background: var(--pill-bg); border: 1px solid var(--border); padding: 2px 8px; border-radius: 14px; font-size: 11px; position: relative; max-width: 170px; }
      .pill-select:hover { background: var(--pill-hover); border-color: rgba(255,255,255,0.2); }
      .pill-select select { background: transparent; color: var(--fg); border: none; font-size: 11px; outline: none; cursor: pointer; width: 100%; text-overflow: ellipsis; }

      .keybar { display: none; align-items: center; gap: 4px; background: rgba(255,193,7,0.1); border: 1px solid rgba(255,193,7,0.3); padding: 2px 6px; border-radius: 12px; }
      .keybar input { background: transparent; border: none; color: #fff; font-size: 10px; outline: none; width: 90px; }

      .send-pill { background: var(--accent); color: #ffffff; border: none; border-radius: 14px; padding: 4px 12px; cursor: pointer; font-weight: 600; font-size: 11px; display: inline-flex; align-items: center; gap: 4px; transition: background 0.15s ease; flex-shrink: 0; }
      .send-pill:hover { background: var(--accent-hover); }

      .attachment-bar { display: flex; gap: 6px; flex-wrap: wrap; padding: 4px 0; border-bottom: 1px solid rgba(255,255,255,0.06); }
      .file-pill { display: inline-flex; align-items: center; gap: 4px; background: rgba(0,122,204,0.2); border: 1px solid rgba(0,122,204,0.4); color: #fff; padding: 2px 8px; border-radius: 12px; font-size: 11px; }
      .file-pill-remove { cursor: pointer; color: #aaa; margin-left: 2px; }
      .file-pill-remove:hover { color: #ff5555; }
      .img-thumb-preview { position: relative; display: inline-block; width: 44px; height: 44px; border-radius: 6px; overflow: hidden; border: 1px solid var(--accent); }
      .img-thumb-preview img { width: 100%; height: 100%; object-fit: cover; }
      a.file-link { color: var(--accent); text-decoration: underline; cursor: pointer; }

      .think-box { background: #111827; border: 1px solid #1f2937; border-left: 3px solid #0284c7; border-radius: 6px; padding: 6px 10px; margin: 6px 0; font-size: 11px; }
      .think-summary { cursor: pointer; color: #38bdf8; font-weight: 600; user-select: none; outline: none; display: flex; align-items: center; gap: 4px; }
      .think-summary:hover { color: #7dd3fc; }
      .think-content { margin-top: 6px; color: #94a3b8; font-style: italic; white-space: pre-wrap; line-height: 1.4; max-height: 220px; overflow-y: auto; padding-top: 4px; border-top: 1px dashed #334155; }

      .approval-card { background: #1e1e23; border: 1px solid rgba(255, 193, 7, 0.4); border-left: 4px solid #ffc107; border-radius: 8px; padding: 10px 12px; margin: 8px 0; display: flex; flex-direction: column; gap: 8px; box-shadow: 0 4px 12px rgba(0, 0, 0, 0.3); animation: fi .2s ease; }
      .approval-hdr { display: flex; align-items: center; justify-content: space-between; font-weight: 600; font-size: 11px; color: #ffc107; }
      .approval-badge { background: rgba(255, 193, 7, 0.15); border: 1px solid rgba(255, 193, 7, 0.3); padding: 2px 6px; border-radius: 4px; font-family: monospace; color: #ffd54f; font-size: 10px; }
      .approval-summary { font-size: 11px; color: var(--fg); line-height: 1.4; word-break: break-word; }
      .approval-path { font-size: 10px; color: #888; font-family: monospace; }
      .approval-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; padding-top: 4px; border-top: 1px solid rgba(255, 255, 255, 0.06); }
      .btn-appr { padding: 4px 10px; border-radius: 4px; font-size: 11px; font-weight: 600; cursor: pointer; border: none; display: inline-flex; align-items: center; gap: 4px; transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease; }
      .btn-appr-allow { background: #2e7d32; color: #ffffff; }
      .btn-appr-allow:hover { background: #388e3c; }
      .btn-appr-diff { background: rgba(0, 122, 204, 0.2); border: 1px solid rgba(0, 122, 204, 0.4); color: #9cdcfe; }
      .btn-appr-diff:hover { background: rgba(0, 122, 204, 0.4); color: #ffffff; }
      .btn-appr-skip { background: rgba(255, 255, 255, 0.08); border: 1px solid rgba(255, 255, 255, 0.15); color: #cccccc; }
      .btn-appr-skip:hover { background: rgba(255, 255, 255, 0.15); color: #ffffff; }
      .approval-auto { display: inline-flex; align-items: center; gap: 4px; font-size: 10px; color: #888; cursor: pointer; margin-left: auto; }
      .approval-auto input { cursor: pointer; }
      .approval-resolved { opacity: 0.7; border-left-color: #4caf50; }
      .approval-resolved .approval-actions { display: none; }
      .approval-status-tag { font-size: 10px; font-weight: 600; padding: 2px 6px; border-radius: 4px; }
      .approval-status-tag.approved { background: rgba(76, 175, 80, 0.2); color: #81c784; }
      .approval-status-tag.skipped { background: rgba(255, 152, 0, 0.2); color: #ffb74d; }

      .heal-banner { background: #18202c; border: 1px solid #0284c7; border-left: 4px solid #0284c7; border-radius: 8px; padding: 8px 12px; margin: 6px 0; display: flex; flex-direction: column; gap: 6px; box-shadow: 0 2px 8px rgba(0, 0, 0, 0.25); animation: fi .2s ease; }
      .heal-hdr { display: flex; justify-content: space-between; align-items: center; font-size: 11px; font-weight: 600; color: #7dd3fc; }
      .heal-detail { font-size: 11px; color: var(--fg); line-height: 1.4; }
      .heal-actions { display: flex; gap: 6px; align-items: center; }
      .btn-undo-heal { background: #1e293b; border: 1px solid #334155; color: #e2e8f0; padding: 3px 9px; border-radius: 4px; font-size: 10px; font-weight: 600; cursor: pointer; transition: background-color 0.15s ease, border-color 0.15s ease; }
      .btn-undo-heal:hover { background: #334155; border-color: #475569; }

      .mode-switch { display: inline-flex; align-items: center; background: #18202c; border: 1px solid var(--border); border-radius: 14px; padding: 2px; gap: 2px; flex-shrink: 0; }
      .mode-btn { background: transparent; border: none; color: var(--fg); opacity: 0.78; padding: 2px 8px; border-radius: 12px; font-size: 10px; font-weight: 600; cursor: pointer; transition: background-color 0.15s ease, color 0.15s ease, opacity 0.15s ease; }
      .mode-btn:hover { opacity: 1; background: rgba(255, 255, 255, 0.08); }
      .mode-btn.active { background: #0284c7; color: #ffffff; opacity: 1; }

      .risk-badge { padding: 2px 6px; border-radius: 4px; font-family: monospace; font-size: 9px; font-weight: 700; letter-spacing: 0.4px; border: 1px solid transparent; }
      .risk-read { background: #14281d; border-color: #166534; color: #86efac; }
      .risk-write { background: #172554; border-color: #1d4ed8; color: #93c5fd; }
      .risk-destructive { background: #450a0a; border-color: #b91c1c; color: #fca5a5; }
      .risk-exec { background: #451a03; border-color: #b45309; color: #fcd34d; }
      .risk-network { background: #0c4a6e; border-color: #0284c7; color: #7dd3fc; }

      .stop-pill { background: #7f1d1d; color: #ffffff; border: 1px solid #b91c1c; border-radius: 14px; padding: 4px 12px; cursor: pointer; font-weight: 600; font-size: 11px; display: none; align-items: center; gap: 4px; transition: background-color 0.15s ease, border-color 0.15s ease; flex-shrink: 0; }
      .stop-pill:hover { background: #991b1b; border-color: #dc2626; }

      .input-card { position: relative; }
      .mention-popup { position: absolute; left: 8px; right: 8px; bottom: calc(100% + 4px); max-height: 210px; overflow-y: auto; background: #18202c; border: 1px solid #334155; border-radius: 8px; box-shadow: 0 6px 20px rgba(0, 0, 0, 0.45); z-index: 50; padding: 4px; display: none; flex-direction: column; gap: 2px; }
      .mention-item { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 5px 8px; border-radius: 5px; cursor: pointer; font-size: 11px; color: var(--fg); transition: background-color 0.1s ease, color 0.1s ease; }
      .mention-item:hover, .mention-item.active { background: #0284c7; color: #ffffff; }
      .mention-left { display: flex; align-items: center; gap: 6px; min-width: 0; flex: 1; }
      .mention-kind { font-family: monospace; font-size: 9px; font-weight: 700; text-transform: uppercase; padding: 1px 4px; border-radius: 3px; background: rgba(255, 255, 255, 0.1); color: #93c5fd; flex-shrink: 0; }
      .mention-item.active .mention-kind, .mention-item:hover .mention-kind { background: rgba(0, 0, 0, 0.25); color: #ffffff; }
      .mention-label { font-family: var(--vscode-editor-font-family, monospace); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .mention-detail { font-size: 10px; opacity: 0.72; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 45%; }
    `;
}
