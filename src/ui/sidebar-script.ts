/**
 * AG Universal AI — Sidebar Webview Client Script
 *
 * Runs inside the sandboxed VS Code Webview. Implements:
 * - Single-instance IPC bridge (window.__agVscApi)
 * - requestAnimationFrame throttled Markdown streaming
 * - Inline telemetry & Markdown copy footer per response
 * - HITL approval cards, Checkpoint Time-Travel controls, and Model Auto-Heal undo
 *
 * IMPORTANT: Never place raw backslashes or literal backticks inside JS strings
 * emitted here; always use String.fromCharCode(92 / 96 / 10).
 */

export function getSidebarScript(): string {
  return `
(function(){
  // ─── Global Error Trap - Must be first in IIFE ──────
  window.onerror = function(msg, url, line, col, error) {
    console.error('[AG Webview Script Error]', msg, line, col, error);
    var st = document.getElementById('agWebviewStatus');
    if (st) {
      st.style.display = 'block';
      st.innerHTML = 'Webview Script Error: ' + esc(String(msg)) + ' (line ' + line + ')';
    }
  };

  // ─── VS Code API Capture - Single Instance ───────────
  if (typeof window.__agVscApi === 'undefined' || !window.__agVscApi) {
    try {
      if (typeof acquireVsCodeApi === 'function') {
        window.__agVscApi = acquireVsCodeApi();
      }
    } catch (err) {
      console.warn('[AG Webview] acquireVsCodeApi warning:', err);
    }
  }

  function getVsc() {
    return window.__agVscApi || null;
  }

  // ─── Core Helpers ────────────────────────────────────
  function esc(s){
    if(!s) return '';
    if(typeof s !== 'string') s = String(s);
    return s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#039;');
  }

  function md(s){
    if(!s) return '';
    if(typeof s !== 'string'){
      if(Array.isArray(s)){
        s = s.map(function(c){
          if(typeof c === 'string') return c;
          return (c && typeof c === 'object' && c.text) ? c.text : '';
        }).join(' ');
      } else {
        s = String(s);
      }
    }

    var thinkBlocks = [];
    var thinkRegex = new RegExp('<think>([\\\\s\\\\S]*?)(?:<\\/think>|$)', 'g');
    var sClean = s.replace(thinkRegex, function(fullMatch, thinkBody){
      var id = '___THINK_BLOCK_' + thinkBlocks.length + '___';
      var isClosed = fullMatch.indexOf('</think>') >= 0;
      var cleanThink = esc(thinkBody.trim());
      var summaryTitle = isClosed ? 'Model Reasoning' : 'Model Reasoning (thinking...)';
      var blockHtml = '<details class="think-box"' + (isClosed ? '' : ' open') + '><summary class="think-summary">' + summaryTitle + '</summary><div class="think-content">' + cleanThink.split(String.fromCharCode(10)).join('<br>') + '</div></details>';
      thinkBlocks.push(blockHtml);
      return id;
    });

    var codeBlocks = [];
    var codeBlockRegex = new RegExp(String.fromCharCode(96,96,96) + '([\\\\s\\\\S]*?)' + String.fromCharCode(96,96,96), 'g');
    var text = sClean.replace(codeBlockRegex, function(_, block){
      var id = '___CODE_BLOCK_' + codeBlocks.length + '___';
      var firstNewline = block.indexOf(String.fromCharCode(10));
      var lang = '';
      var code = block;
      if (firstNewline > 0 && firstNewline < 20 && !block.substring(0, firstNewline).includes(' ')) {
        lang = block.substring(0, firstNewline).trim();
        code = block.substring(firstNewline + 1);
      }
      var cleanCode = esc(code.trim());
      var blockHtml = '<pre><div class="code-hdr"><span>' + (lang || 'code') + '</span><div style="display:flex;gap:4px;"><button type="button" class="cbtn diff-btn" title="Inspect Diff side-by-side">Diff</button> <button type="button" class="cbtn save-btn" title="Save to file">Save</button> <button type="button" class="cbtn apply-btn" title="Apply to editor">Apply</button></div></div><code>' + cleanCode + '</code></pre>';
      codeBlocks.push(blockHtml);
      return id;
    });

    text = esc(text);

    var inlineCodeRegex = new RegExp(String.fromCharCode(96) + '([^' + String.fromCharCode(96) + ']+)' + String.fromCharCode(96), 'g');
    text = text.replace(inlineCodeRegex, '<code>$1</code>');
    text = text.replace(/[*][*](.+?)[*][*]/g, '<b>$1</b>');
    text = text.replace(/[*]([^*]+)[*]/g, '<i>$1</i>');
    text = text.replace(/^### (.*$)/gm, '<h4 style="margin:4px 0">$1</h4>');
    text = text.replace(/^## (.*$)/gm, '<h3 style="margin:6px 0">$1</h3>');
    text = text.replace(/^# (.*$)/gm, '<h2 style="margin:8px 0">$1</h2>');
    text = text.replace(/^[-*] (.*$)/gm, '• $1');
    text = text.replace(/^(?:\\[RUNNING\\]|\\[DONE\\]|\\[FAILED\\]|\\[PENDING\\]) (.*$)/gm, '<div class="stepper-step">$1</div>');

    var fileLinkRegex = new RegExp('(file:\\/\\/\\/[^\\s<]+|\\b(?:[a-zA-Z]:[\\\\/]|src\\/|docs\\/)[^\\s<]+)', 'g');
    text = text.replace(fileLinkRegex, '<a href="#" class="file-link" data-path="$1">$1</a>');

    text = text.split(String.fromCharCode(10)).join('<br>');

    for (var i = 0; i < codeBlocks.length; i++) {
      (function(blockContent) {
        text = text.replace('___CODE_BLOCK_' + i + '___', function() { return blockContent; });
      })(codeBlocks[i]);
    }

    for (var j = 0; j < thinkBlocks.length; j++) {
      (function(blockContent) {
        text = text.replace('___THINK_BLOCK_' + j + '___', function() { return blockContent; });
      })(thinkBlocks[j]);
    }

    return text;
  }

  function getChat(){ return document.getElementById('chat'); }
  function getInp(){ return document.getElementById('inp'); }
  function getSelProv(){ return document.getElementById('selProv'); }
  function getSelModel(){ return document.getElementById('selModel'); }
  function getKeyIn(){ return document.getElementById('keyIn'); }

  function bot(){
    var chatEl = getChat();
    if(chatEl) chatEl.scrollTop = chatEl.scrollHeight;
  }

  function formatLatency(ms) {
    if (typeof ms !== 'number' || ms <= 0) return '';
    return ms < 1000 ? ms + 'ms' : (ms / 1000).toFixed(1) + 's';
  }

  function formatCost(usd) {
    if (usd === 0) return 'Free';
    if (typeof usd === 'number' && usd > 0) {
      return '$' + (usd < 0.01 ? usd.toFixed(4) : usd.toFixed(3));
    }
    return '';
  }

  function attachMsgFooter(msgEl, rawText, telemetry) {
    if (!msgEl) return;
    var oldFooter = msgEl.querySelector('.msg-footer');
    if (oldFooter) oldFooter.remove();
    if (!rawText && !telemetry) return;

    var footer = document.createElement('div');
    footer.className = 'msg-footer';

    var meta = document.createElement('div');
    meta.className = 'msg-meta';

    if (telemetry) {
      if (telemetry.model) {
        var mSpan = document.createElement('span');
        mSpan.className = 'msg-meta-item';
        mSpan.textContent = telemetry.model;
        meta.appendChild(mSpan);
      }
      var tokCount = typeof telemetry.totalTokens === 'number'
        ? telemetry.totalTokens
        : ((telemetry.promptTokens || 0) + (telemetry.completionTokens || 0));
      if (tokCount > 0) {
        var tSpan = document.createElement('span');
        tSpan.className = 'msg-meta-item';
        tSpan.textContent = tokCount + ' tok';
        meta.appendChild(tSpan);
      }
      var latStr = formatLatency(telemetry.latencyMs);
      if (latStr) {
        var lSpan = document.createElement('span');
        lSpan.className = 'msg-meta-item';
        lSpan.textContent = latStr;
        meta.appendChild(lSpan);
      }
      var costStr = formatCost(telemetry.estimatedCostUsd);
      if (costStr) {
        var cSpan = document.createElement('span');
        cSpan.className = 'msg-meta-item';
        cSpan.textContent = costStr;
        meta.appendChild(cSpan);
      }
    }

    footer.appendChild(meta);

    if (rawText) {
      var copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'btn-copy-md';
      copyBtn.title = 'Copy response Markdown';
      copyBtn.textContent = 'Copy';
      footer.appendChild(copyBtn);
    }

    msgEl.appendChild(footer);
  }

  function getMsgBodyEl(msgEl) {
    if (!msgEl) return null;
    var body = msgEl.querySelector('.msg-body');
    if (!body) {
      body = document.createElement('div');
      body.className = 'msg-body';
      msgEl.insertBefore(body, msgEl.firstChild);
    }
    return body;
  }

  function addMsg(role, text, telemetry){
    var chatEl = getChat();
    var d = document.createElement('div');
    d.className = 'msg ' + (role === 'user' ? 'user' : 'assistant');
    if(typeof text !== 'string'){
      if(Array.isArray(text)){
        text = text.map(function(c){
          if(typeof c === 'string') return c;
          return (c && typeof c === 'object' && c.text) ? c.text : '';
        }).join(' ');
      } else {
        text = String(text || '');
      }
    }
    d.__rawMarkdown = text;
    var body = document.createElement('div');
    body.className = 'msg-body';
    body.innerHTML = md(text);
    d.appendChild(body);
    if (role !== 'user' && (telemetry || (text && text.length > 0 && text.indexOf('Welcome to <b>AG Universal AI</b>') < 0))) {
      attachMsgFooter(d, text, telemetry);
    }
    if(chatEl){
      chatEl.appendChild(d);
    }
    bot();
    return d;
  }

  window.__agPost = function(type, data) {
    var api = getVsc();
    if (api) {
      var msg = { type: type };
      if (data) {
        for (var k in data) { msg[k] = data[k]; }
      }
      api.postMessage(msg);
      console.log('[AG Webview] Sent IPC:', msg);
    } else {
      var st = document.getElementById('agWebviewStatus');
      if (st) {
        st.style.display = 'block';
        st.innerHTML = '[Error] VS Code API disconnected. Reload window (Ctrl+Shift+P -> Reload Window).';
      }
    }
  };

  window.__agSend = function() {
    doSend();
  };

  var streamEl = null;
  var currentStreamText = '';
  var currentMode = 'ask';
  var userSelectedMode = false;
  var isHydrated = false;
  var isUpdatingUI = false;
  var renderPending = false;
  var rafId = null;

  function cancelScheduledRender() {
    if (rafId !== null) {
      if (typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(rafId);
      } else {
        clearTimeout(rafId);
      }
      rafId = null;
    }
    renderPending = false;
  }

  function flushStreamRender() {
    renderPending = false;
    rafId = null;
    if (!streamEl) return;
    var bodyEl = getMsgBodyEl(streamEl);
    if (bodyEl) {
      bodyEl.innerHTML = md(currentStreamText);
    }
    streamEl.__rawMarkdown = currentStreamText;
    bot();
  }

  function scheduleStreamRender() {
    if (renderPending) return;
    renderPending = true;
    if (typeof window.requestAnimationFrame === 'function') {
      rafId = window.requestAnimationFrame(flushStreamRender);
    } else {
      rafId = setTimeout(flushStreamRender, 16);
    }
  }

  function setMode(nextMode) {
    if (nextMode !== 'ask' && nextMode !== 'plan' && nextMode !== 'agent') {
      return;
    }
    currentMode = nextMode;
    var wrap = document.getElementById('modeSwitch');
    if (wrap) {
      var btns = wrap.querySelectorAll('.mode-btn');
      for (var i = 0; i < btns.length; i++) {
        var b = btns[i];
        if (b.getAttribute('data-mode') === nextMode) {
          b.classList.add('active');
        } else {
          b.classList.remove('active');
        }
      }
    }
    var inpEl = getInp();
    if (inpEl) {
      if (nextMode === 'agent') {
        inpEl.placeholder = 'Agent mode: describe task to implement across workspace...';
      } else if (nextMode === 'plan') {
        inpEl.placeholder = 'Plan mode (read-only): describe goal to inspect & plan...';
      } else {
        inpEl.placeholder = 'Ask anything, or type /explain, /rules, /tools...';
      }
    }
  }

  var attachedFiles = [];
  var attachedImages = [];

  function renderAttachments(){
    var bar = document.getElementById('attachmentBar');
    if(!bar) return;
    bar.innerHTML = '';
    if(attachedFiles.length === 0 && attachedImages.length === 0){
      bar.style.display = 'none';
      return;
    }
    bar.style.display = 'flex';
    attachedFiles.forEach(function(f, idx){
      var d = document.createElement('div');
      d.className = 'file-pill';
      d.innerHTML = '<span class="pill-name">' + esc(f.name) + '</span><span class="file-pill-remove" data-idx="' + idx + '">&times;</span>';
      bar.appendChild(d);
    });
    attachedImages.forEach(function(imgUrl, idx){
      var d = document.createElement('div');
      d.className = 'img-thumb-preview';
      d.innerHTML = '<img src="' + imgUrl + '"/><div class="img-thumb-remove" data-idx="' + idx + '">&times;</div>';
      bar.appendChild(d);
    });
  }

  var barEl = document.getElementById('attachmentBar');
  if(barEl){
    barEl.addEventListener('click', function(e){
      if(e.target.classList.contains('file-pill-remove')){
        var idx = parseInt(e.target.getAttribute('data-idx'), 10);
        attachedFiles.splice(idx, 1);
        renderAttachments();
      } else if(e.target.classList.contains('img-thumb-remove')){
        var idx = parseInt(e.target.getAttribute('data-idx'), 10);
        attachedImages.splice(idx, 1);
        renderAttachments();
      }
    });
  }

  // ─── Event Binds for Toolbar Elements & Chips ────────
  function bindClick(id, handler) {
    var el = document.getElementById(id);
    if (el) {
      el.addEventListener('click', function(e) {
        e.preventDefault();
        e.stopPropagation();
        handler(e);
      });
    }
  }

  bindClick('btnDash', function() { window.__agPost('dashboard'); });
  bindClick('btnClear', function() { window.__agPost('clear'); });
  bindClick('btnNewSession', function() { window.__agPost('newSession'); });
  bindClick('btnDelSession', function() { window.__agPost('deleteSession'); });
  bindClick('ruleBadge', function() {
    var inputEl = getInp();
    if (inputEl) {
      inputEl.value = '/rules';
      doSend();
    }
  });
  bindClick('customToolsBadge', function() {
    var inputEl = getInp();
    if (inputEl) {
      setMode('ask');
      inputEl.value = '/tools';
      doSend();
    }
  });
  bindClick('btnSend', function() { doSend(); });
  bindClick('btnStop', function() {
    window.__agPost('abort');
  });
  bindClick('btnAttachFile', function() { window.__agPost('pickFile'); });

  bindClick('btnToggleKey', function() {
    var kBar = document.getElementById('keybar');
    if (kBar) {
      kBar.style.display = (kBar.style.display === 'none' || !kBar.style.display) ? 'inline-flex' : 'none';
      if (kBar.style.display === 'inline-flex') {
        var kIn = getKeyIn();
        if (kIn) kIn.focus();
      }
    }
  });

  var modeWrap = document.getElementById('modeSwitch');
  if (modeWrap) {
    modeWrap.addEventListener('click', function(e) {
      var target = e.target;
      if (target && target.nodeType === 3) target = target.parentElement;
      var btn = target && typeof target.closest === 'function' ? target.closest('.mode-btn') : null;
      if (btn) {
        e.preventDefault();
        e.stopPropagation();
        userSelectedMode = true;
        setMode(btn.getAttribute('data-mode'));
      }
    });
  }

  bindClick('btnSaveKey', function() {
    var kIn = getKeyIn();
    var sPr = getSelProv();
    if (kIn && kIn.value && sPr) {
      window.__agPost('saveKey', { id: sPr.value, key: kIn.value });
      kIn.value = '';
    }
  });

  // ─── Global Event Delegation for Dynamic Elements ───────
  document.addEventListener('click', function(e){
    var t = e.target;
    if(!t) return;
    if(t.nodeType === 3) t = t.parentElement;
    if(!t || typeof t.closest !== 'function') return;

    var mentionItemEl = t.classList && t.classList.contains('mention-item') ? t : t.closest('.mention-item');
    if(mentionItemEl){
      e.preventDefault();
      var midx = parseInt(mentionItemEl.getAttribute('data-midx') || '0', 10);
      applyMentionSelection(midx);
      return;
    }

    var copyMdBtn = t.classList && t.classList.contains('btn-copy-md') ? t : t.closest('.btn-copy-md');
    if(copyMdBtn){
      e.preventDefault();
      var msgCard = copyMdBtn.closest('.msg');
      var rawMd = msgCard && msgCard.__rawMarkdown ? msgCard.__rawMarkdown : '';
      if(!rawMd && msgCard){
        var bodyNode = msgCard.querySelector('.msg-body');
        rawMd = bodyNode ? bodyNode.innerText : msgCard.innerText;
      }
      window.__agPost('copyText', { text: rawMd });
      copyMdBtn.textContent = 'Copied';
      setTimeout(function(){
        if(copyMdBtn) copyMdBtn.textContent = 'Copy';
      }, 1500);
      return;
    }

    var chip = t.closest('.chip');
    if(chip){
      e.preventDefault();
      var c = chip.getAttribute('data-c');
      var selPer = document.getElementById('selPersona');
      if(c && c.indexOf('@supervisor') >= 0 && selPer) { selPer.value = 'supervisor'; }
      else if(c && c.indexOf('@planner') >= 0 && selPer) { selPer.value = 'planner'; }
      else if(c && c.indexOf('@coder') >= 0 && selPer) { selPer.value = 'coder'; }
      else if(c && c.indexOf('@security') >= 0 && selPer) { selPer.value = 'security'; }
      else if(c && c.indexOf('@reviewer') >= 0 && selPer) { selPer.value = 'reviewer'; }
      var inputEl = getInp();
      if(c && inputEl){
        inputEl.value = c;
        inputEl.focus();
        inputEl.selectionStart = inputEl.selectionEnd = inputEl.value.length;
      }
      return;
    }

    var fileLink = t.tagName === 'A' && t.classList.contains('file-link') ? t : t.closest('a.file-link');
    if(fileLink){
      e.preventDefault();
      var fp = fileLink.getAttribute('data-path');
      if(fp) window.__agPost('openFile', { path: fp });
      return;
    }

    if(t.classList && t.classList.contains('diff-btn')){
      var pre = t.closest('pre');
      if(pre){
        var code = pre.querySelector('code');
        var hdrSpan = pre.querySelector('.code-hdr span');
        var langOrPath = hdrSpan ? hdrSpan.innerText.trim() : '';
        var detectedPath = (langOrPath.indexOf('.') >= 0 || langOrPath.indexOf('/') >= 0 || langOrPath.indexOf(String.fromCharCode(92)) >= 0) ? langOrPath : '';
        if(code) window.__agPost('diff', { code: code.innerText, path: detectedPath });
      }
      return;
    }

    if(t.classList && (t.classList.contains('cbtn') || t.classList.contains('apply-btn')) && !t.classList.contains('save-btn') && !t.classList.contains('diff-btn')){
      var pre = t.closest('pre');
      if(pre){
        var code = pre.querySelector('code');
        if(code) window.__agPost('apply', { code: code.innerText });
      }
      return;
    }

    if(t.classList && t.classList.contains('save-btn')){
      var pre = t.closest('pre');
      if(pre){
        var code = pre.querySelector('code');
        var hdrSpan = pre.querySelector('.code-hdr span');
        var langOrPath = hdrSpan ? hdrSpan.innerText.trim() : '';
        var detectedPath = (langOrPath.indexOf('.') >= 0 || langOrPath.indexOf('/') >= 0 || langOrPath.indexOf(String.fromCharCode(92)) >= 0) ? langOrPath : '';
        if(code) window.__agPost('saveFile', { code: code.innerText, path: detectedPath });
      }
      return;
    }

    var apprAllowBtn = t.classList && t.classList.contains('btn-appr-allow') ? t : t.closest('.btn-appr-allow');
    if(apprAllowBtn){
      e.preventDefault();
      var id = apprAllowBtn.getAttribute('data-id');
      var card = document.getElementById('approval-card-' + id);
      var cb = card ? card.querySelector('.cb-auto-appr') : null;
      var autoApprove = cb ? cb.checked : false;
      window.__agPost('toolApprovalResponse', { id: id, action: 'allow', autoApproveSession: autoApprove });
      if(card){
        card.classList.add('approval-resolved');
        var hdr = card.querySelector('.approval-hdr');
        if(hdr){
          var tag = document.createElement('span');
          tag.className = 'approval-status-tag approved';
          tag.textContent = 'Aprovado';
          hdr.appendChild(tag);
        }
      }
      return;
    }

    var apprSkipBtn = t.classList && t.classList.contains('btn-appr-skip') ? t : t.closest('.btn-appr-skip');
    if(apprSkipBtn){
      e.preventDefault();
      var id = apprSkipBtn.getAttribute('data-id');
      var card = document.getElementById('approval-card-' + id);
      window.__agPost('toolApprovalResponse', { id: id, action: 'skip' });
      if(card){
        card.classList.add('approval-resolved');
        var hdr = card.querySelector('.approval-hdr');
        if(hdr){
          var tag = document.createElement('span');
          tag.className = 'approval-status-tag skipped';
          tag.textContent = 'Pulado';
          hdr.appendChild(tag);
        }
      }
      return;
    }

    var apprDiffBtn = t.classList && t.classList.contains('btn-appr-diff') ? t : t.closest('.btn-appr-diff');
    if(apprDiffBtn){
      e.preventDefault();
      var id = apprDiffBtn.getAttribute('data-id');
      var filePath = apprDiffBtn.getAttribute('data-path');
      var card = document.getElementById('approval-card-' + id);
      var proposed = card && card.__proposedContent ? card.__proposedContent : '';
      if(filePath){
        window.__agPost('diff', { code: proposed, path: filePath });
      }
      return;
    }

    var ckptRollbackBtn = t.classList && t.classList.contains('btn-ckpt-rollback') ? t : t.closest('.btn-ckpt-rollback');
    if(ckptRollbackBtn){
      e.preventDefault();
      var id = ckptRollbackBtn.getAttribute('data-id');
      window.__agPost('rollbackCheckpoint', { checkpointId: id });
      ckptRollbackBtn.textContent = 'Revertendo...';
      ckptRollbackBtn.disabled = true;
      return;
    }

    var ckptDiffBtn = t.classList && t.classList.contains('btn-ckpt-diff') ? t : t.closest('.btn-ckpt-diff');
    if(ckptDiffBtn){
      e.preventDefault();
      var id = ckptDiffBtn.getAttribute('data-id');
      window.__agPost('inspectCheckpointDiff', { checkpointId: id });
      return;
    }

    var undoHealBtn = t.classList && t.classList.contains('btn-undo-heal') ? t : t.closest('.btn-undo-heal');
    if(undoHealBtn){
      e.preventDefault();
      window.__agPost('undoModelHeal', {});
      undoHealBtn.textContent = 'Revertido';
      undoHealBtn.disabled = true;
      return;
    }
  });

  // ─── Clipboard Paste Handler - Screenshots ───
  document.addEventListener('paste', function(e){
    if(!e.clipboardData || !e.clipboardData.items) return;
    var items = e.clipboardData.items;
    for (var i = 0; i < items.length; i++) {
      if (items[i].type.indexOf('image') !== -1) {
        var blob = items[i].getAsFile();
        if(blob){
          var reader = new FileReader();
          reader.onload = function(evt) {
            attachedImages.push(evt.target.result);
            renderAttachments();
          };
          reader.readAsDataURL(blob);
          e.preventDefault();
        }
      }
    }
  });

  // ─── Drag & Drop Handlers ───────────────────────────
  window.addEventListener('dragover', function(e){ e.preventDefault(); });
  window.addEventListener('drop', function(e){
    e.preventDefault();
    if(e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0){
      for(var i = 0; i < e.dataTransfer.files.length; i++){
        var file = e.dataTransfer.files[i];
        if(file.type.indexOf('image') !== -1){
          var reader = new FileReader();
          reader.onload = function(evt){
            attachedImages.push(evt.target.result);
            renderAttachments();
          };
          reader.readAsDataURL(file);
        } else {
          var reader = new FileReader();
          reader.onload = (function(f){
            return function(evt){
              attachedFiles.push({ name: f.name, path: f.name, content: evt.target.result });
              renderAttachments();
            };
          })(file);
          reader.readAsText(file);
        }
      }
    }
  });

  // ─── Direct Select Dropdown Change Handlers ─────────
  function bindSelectChange(id, handler) {
    var sel = document.getElementById(id);
    if (sel) {
      sel.addEventListener('change', function(e) {
        if (isUpdatingUI) return;
        handler(sel.value);
      });
    }
  }

  bindSelectChange('selProv', function(val) {
    if (val) window.__agPost('switchProvider', { id: val });
  });

  bindSelectChange('selModel', function(val) {
    if (val) window.__agPost('switchModel', { model: val });
  });

  var btnRefresh = document.getElementById('btnRefreshModels');
  var originalRefreshHtml = btnRefresh ? btnRefresh.innerHTML : '';
  if(btnRefresh){
    btnRefresh.addEventListener('click', function(e){
      e.preventDefault();
      e.stopPropagation();
      btnRefresh.style.opacity = '0.5';
      window.__agPost('refreshModels', {});
      setTimeout(function(){
        if(btnRefresh) {
          btnRefresh.style.opacity = '1';
          btnRefresh.innerHTML = originalRefreshHtml;
        }
      }, 4000);
    });
  }

  bindSelectChange('selSession', function(val) {
    if (val) window.__agPost('switchSession', { id: val });
  });

  // ─── @Mentions Autocomplete State & Helpers ──────────
  var mentionItems = [];
  var mentionIndex = 0;
  var mentionOpen = false;
  var mentionStartPos = -1;
  var mentionDebounce = null;

  function closeMentionPopup() {
    mentionOpen = false;
    mentionItems = [];
    mentionIndex = 0;
    var pop = document.getElementById('mentionPopup');
    if (pop) {
      pop.style.display = 'none';
      pop.innerHTML = '';
    }
  }

  function renderMentionPopup() {
    var pop = document.getElementById('mentionPopup');
    if (!pop) return;
    if (!mentionItems || mentionItems.length === 0) {
      closeMentionPopup();
      return;
    }
    mentionOpen = true;
    pop.innerHTML = '';
    for (var i = 0; i < mentionItems.length; i++) {
      var item = mentionItems[i];
      var row = document.createElement('div');
      row.className = 'mention-item' + (i === mentionIndex ? ' active' : '');
      row.setAttribute('data-midx', String(i));
      row.innerHTML =
        '<div class="mention-left">' +
        '<span class="mention-kind">' + esc(item.kind || 'ref') + '</span>' +
        '<span class="mention-label">' + esc(item.label || item.insertText) + '</span>' +
        '</div>' +
        '<span class="mention-detail">' + esc(item.detail || '') + '</span>';
      pop.appendChild(row);
    }
    pop.style.display = 'flex';
  }

  function applyMentionSelection(idx) {
    var inputEl = getInp();
    var item = mentionItems[idx];
    if (!inputEl || !item) {
      closeMentionPopup();
      return;
    }
    var val = inputEl.value;
    var cursor = typeof inputEl.selectionStart === 'number' ? inputEl.selectionStart : val.length;
    var start = mentionStartPos >= 0 ? mentionStartPos : cursor;
    var before = val.substring(0, start);
    var after = val.substring(cursor);
    var nextVal = before + item.insertText + after;
    inputEl.value = nextVal;
    var nextCursor = before.length + item.insertText.length;
    inputEl.focus();
    inputEl.selectionStart = inputEl.selectionEnd = nextCursor;
    inputEl.style.height = 'auto';
    inputEl.style.height = Math.min(inputEl.scrollHeight, 140) + 'px';

    if (item.insertText.charAt(item.insertText.length - 1) === ':') {
      mentionStartPos = start;
      window.__agPost('mentionQuery', { query: item.insertText });
    } else {
      closeMentionPopup();
    }
  }

  function detectMentionToken(inputEl) {
    if (!inputEl) return null;
    var pos = typeof inputEl.selectionStart === 'number' ? inputEl.selectionStart : inputEl.value.length;
    var val = inputEl.value;
    var nlChar = String.fromCharCode(10);
    var tabChar = String.fromCharCode(9);
    var i = pos - 1;
    while (i >= 0) {
      var ch = val.charAt(i);
      if (ch === ' ' || ch === nlChar || ch === tabChar) {
        return null;
      }
      if (ch === '@') {
        if (i === 0 || val.charAt(i - 1) === ' ' || val.charAt(i - 1) === nlChar || val.charAt(i - 1) === tabChar) {
          return { start: i, query: val.substring(i, pos) };
        }
        return null;
      }
      i--;
    }
    return null;
  }

  // ─── Prompt History & Direct Textarea Capture ────────
  var promptHistory = [];
  var promptHistoryIndex = -1;
  var tempDraft = '';

  var inpEl = getInp();
  if (inpEl) {
    inpEl.addEventListener('keydown', function(e) {
      if (mentionOpen && mentionItems.length > 0) {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          e.stopPropagation();
          mentionIndex = (mentionIndex + 1) % mentionItems.length;
          renderMentionPopup();
          return;
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          e.stopPropagation();
          mentionIndex = (mentionIndex - 1 + mentionItems.length) % mentionItems.length;
          renderMentionPopup();
          return;
        }
        if (e.key === 'Enter' || e.key === 'Tab') {
          e.preventDefault();
          e.stopPropagation();
          applyMentionSelection(mentionIndex);
          return;
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          closeMentionPopup();
          return;
        }
      }

      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        doSend();
      } else if (e.key === 'ArrowUp') {
        if (promptHistory.length > 0 && inpEl.selectionStart === 0 && inpEl.selectionEnd === 0) {
          e.preventDefault();
          if (promptHistoryIndex === -1) {
            tempDraft = inpEl.value;
            promptHistoryIndex = promptHistory.length - 1;
          } else if (promptHistoryIndex > 0) {
            promptHistoryIndex--;
          }
          inpEl.value = promptHistory[promptHistoryIndex] || '';
          inpEl.style.height = 'auto';
          inpEl.style.height = Math.min(inpEl.scrollHeight, 140) + 'px';
          inpEl.selectionStart = inpEl.selectionEnd = inpEl.value.length;
        }
      } else if (e.key === 'ArrowDown') {
        if (promptHistoryIndex !== -1) {
          e.preventDefault();
          if (promptHistoryIndex < promptHistory.length - 1) {
            promptHistoryIndex++;
            inpEl.value = promptHistory[promptHistoryIndex];
          } else {
            promptHistoryIndex = -1;
            inpEl.value = tempDraft || '';
          }
          inpEl.style.height = 'auto';
          inpEl.style.height = Math.min(inpEl.scrollHeight, 140) + 'px';
          inpEl.selectionStart = inpEl.selectionEnd = inpEl.value.length;
        }
      }
    });
    inpEl.addEventListener('input', function(){
      this.style.height = 'auto';
      this.style.height = Math.min(this.scrollHeight, 140) + 'px';

      var detected = detectMentionToken(this);
      if (mentionDebounce) {
        clearTimeout(mentionDebounce);
        mentionDebounce = null;
      }
      if (detected) {
        mentionStartPos = detected.start;
        var q = detected.query;
        mentionDebounce = setTimeout(function() {
          window.__agPost('mentionQuery', { query: q });
        }, 90);
      } else if (mentionOpen) {
        closeMentionPopup();
      }
    });
  }

  // ─── Send Function ─────────────────────────────────
  var isStreaming = false;
  function setRunningState(running) {
    isStreaming = Boolean(running);
    var sendBtn = document.getElementById('btnSend');
    var stopBtn = document.getElementById('btnStop');
    if (sendBtn) {
      sendBtn.style.display = isStreaming ? 'none' : 'inline-flex';
      sendBtn.style.opacity = '1';
      sendBtn.textContent = 'Send';
    }
    if (stopBtn) {
      stopBtn.style.display = isStreaming ? 'inline-flex' : 'none';
    }
  }
  function resetSendBtn(){
    setRunningState(false);
  }

  function doSend(){
    var inputEl = getInp();
    if(!inputEl) return;
    var text = inputEl.value.trim();
    if(!text && attachedFiles.length === 0 && attachedImages.length === 0){
      inputEl.focus();
      inputEl.placeholder = 'Please enter a prompt or click a command...';
      setTimeout(function(){
        if(inputEl && !inputEl.value) inputEl.placeholder = 'Describe what to build...';
      }, 2500);
      return;
    }

    if(isStreaming || streamEl !== null){
      console.warn('[AG Webview] Stream in progress, ignoring duplicate send');
      return;
    }
    closeMentionPopup();
    setRunningState(true);

    inputEl.value = '';
    inputEl.style.height = 'auto';

    var nl = String.fromCharCode(10);
    var fullText = text;
    if(attachedFiles.length > 0){
      var bt = String.fromCharCode(96) + String.fromCharCode(96) + String.fromCharCode(96);
      attachedFiles.forEach(function(f){
        fullText += nl + nl + '[Attached File: ' + f.name + ']' + nl + bt + nl + f.content + nl + bt;
      });
    }

    console.log('[AG Webview] doSend called:', fullText);
    addMsg('user', fullText);
    currentStreamText = '';

    var selPersona = document.getElementById('selPersona');
    var personaId = selPersona ? selPersona.value : 'supervisor';
    var statusLabel = 'Thinking...';
    if (currentMode === 'agent') {
      statusLabel = '[' + personaId.toUpperCase() + '] Running tasks & tools...';
    } else if (currentMode === 'plan') {
      statusLabel = '[PLAN] Inspecting workspace (read-only)...';
    }
    streamEl = addMsg('assistant', statusLabel);

    var payload = { text: fullText, personaId: personaId };
    if(attachedImages.length > 0){
      payload.images = attachedImages.slice();
    }

    if(currentMode === 'ask'){
      if(text.charAt(0) === '/'){
        var sp = text.indexOf(' ');
        payload.slash = sp > 0 ? text.substring(1, sp) : text.substring(1);
      }
    }

    var ipcType = currentMode === 'agent' ? 'agent' : (currentMode === 'plan' ? 'plan' : 'chat');
    window.__agPost(ipcType, payload);

    if(text){
      if(promptHistory.length === 0 || promptHistory[promptHistory.length - 1] !== text){
        promptHistory.push(text);
        if(promptHistory.length > 50) promptHistory.shift();
      }
      promptHistoryIndex = -1;
      tempDraft = '';
    }

    attachedFiles = [];
    attachedImages = [];
    renderAttachments();
  }

  // ─── Incoming Messages ─────────────────────────────
  window.addEventListener('message', function(ev){
    try {
      var m = ev.data;
      if(!m || !m.type) return;

      if(m.type === 'mentionSuggestions'){
        mentionItems = Array.isArray(m.items) ? m.items : [];
        mentionIndex = 0;
        renderMentionPopup();
      }
      else if(m.type === 'fileAttached'){
        attachedFiles.push({ name: m.name, path: m.path, content: m.content });
        renderAttachments();
      }
      else if(m.type === 'state'){
        isHydrated = true;
        if(!isStreaming){ resetSendBtn(); }
        if(handshakeTimer) clearInterval(handshakeTimer);
        var st = document.getElementById('agWebviewStatus');
        if(st) st.style.display = 'none';

        isUpdatingUI = true;
        try {
          var rBadge = document.getElementById('ruleBadge');
          if (rBadge && m.ruleCount !== undefined) {
            rBadge.textContent = m.ruleCount + ' Rules';
            rBadge.title = m.ruleCount + ' active workspace rules (.agents, .cursor, .windsurf, Copilot, Claude)';
            rBadge.style.display = m.ruleCount > 0 ? 'inline-block' : 'none';
          }

          var tBadge = document.getElementById('customToolsBadge');
          if (tBadge && m.customToolCount !== undefined) {
            tBadge.textContent = m.customToolCount + ' Tools';
            tBadge.title = m.customToolCount + ' forged custom tool(s) in .ag/tools/';
            tBadge.style.display = m.customToolCount > 0 ? 'inline-block' : 'none';
          }

          if (!userSelectedMode && m.defaultMode) {
            setMode(m.defaultMode);
          }

          var sSession = document.getElementById('selSession');
          if(sSession && m.sessions && Array.isArray(m.sessions)){
            sSession.innerHTML = '';
            m.sessions.forEach(function(s){
              var o = document.createElement('option');
              o.value = s.id;
              o.textContent = (s.title || 'Chat Session') + (s.messageCount ? ' (' + s.messageCount + ')' : '');
              sSession.appendChild(o);
            });
            if(m.activeSessionId) sSession.value = m.activeSessionId;
          }

          if(streamEl === null && m.history && Array.isArray(m.history)){
            var chatEl = getChat();
            if(chatEl){
              chatEl.innerHTML = '';
              if(m.history.length === 0){
                addMsg('assistant', 'Welcome to <b>AG Universal AI</b>. Describe what to build or ask AI.');
              } else {
                m.history.forEach(function(item){
                  addMsg(item.role, item.content, item.telemetry);
                });
              }
            }
          }

          var sProv = getSelProv();
          if(sProv && m.providers){
            sProv.innerHTML = '';
            m.providers.forEach(function(p){
              var o = document.createElement('option');
              o.value = p.id;
              o.textContent = (p.id === m.activeId ? '[Active] ' : '') + p.name;
              sProv.appendChild(o);
            });
            sProv.value = m.activeId;
          }

          var sModel = getSelModel();
          var modelSelectWrap = document.getElementById('modelSelectWrap');
          var btnRefreshEl = document.getElementById('btnRefreshModels');
          if(btnRefreshEl) {
            btnRefreshEl.style.opacity = '1';
            btnRefreshEl.innerHTML = originalRefreshHtml;
          }
          if(modelSelectWrap && m.modelSource){
            var srcLabel = m.modelSource === 'live' ? 'Live' : (m.modelSource === 'memory-cache' || m.modelSource === 'persistent-cache' ? 'Cached' : 'Preset');
            modelSelectWrap.title = 'Active Model (' + srcLabel + ')';
          }
          if(sModel){
            sModel.innerHTML = '';
            var curModel = m.active ? m.active.model : '';
            if(m.models && m.models.length > 0){
              var foundActive = false;
              var metaMap = m.modelMeta || {};
              m.models.forEach(function(mdl){
                var o = document.createElement('option');
                o.value = mdl;
                var meta = metaMap[mdl];
                var suffix = '';
                if(meta){
                  if(meta.isFree) suffix += ' [Free]';
                  if(meta.status === 'deprecated') suffix += ' [Deprecated]';
                  else if(meta.status === 'rate-limited' || meta.status === 'credit-limited') suffix += ' [Cooldown]';
                }
                o.textContent = mdl + suffix;
                if(mdl === curModel) foundActive = true;
                sModel.appendChild(o);
              });
              if(curModel && !foundActive){
                var o = document.createElement('option');
                o.value = curModel;
                o.textContent = curModel;
                sModel.insertBefore(o, sModel.firstChild);
              }
              if(curModel) sModel.value = curModel;
              if(modelSelectWrap) modelSelectWrap.style.display = 'inline-flex';
            } else if(curModel){
              var o = document.createElement('option');
              o.value = curModel;
              o.textContent = curModel;
              sModel.appendChild(o);
              sModel.value = curModel;
              if(modelSelectWrap) modelSelectWrap.style.display = 'inline-flex';
            } else {
              if(modelSelectWrap) modelSelectWrap.style.display = 'none';
            }
          }

          var kBar = document.getElementById('keybar');
          if(kBar){
            if(m.active && !m.active.hasKey && m.active.url && m.active.url.indexOf('localhost') < 0){
              kBar.style.display = 'inline-flex';
            } else {
              kBar.style.display = 'none';
            }
          }
        } finally {
          isUpdatingUI = false;
        }
      }
      else if(m.type === 'chunk'){
        if(!streamEl){
          streamEl = addMsg('assistant', '');
        }
        currentStreamText += (m.text || '');
        scheduleStreamRender();
      }
      else if(m.type === 'done'){
        cancelScheduledRender();
        resetSendBtn();
        var finalText = (m.preserveStream && currentStreamText) ? currentStreamText : (m.text || currentStreamText);
        if(streamEl){
          var bodyEl = getMsgBodyEl(streamEl);
          if(bodyEl) bodyEl.innerHTML = md(finalText);
          streamEl.__rawMarkdown = finalText;
          attachMsgFooter(streamEl, finalText, m.telemetry);
          streamEl = null;
        } else if(finalText){
          addMsg('assistant', finalText, m.telemetry);
        }
        currentStreamText = '';
        bot();
      }
      else if(m.type === 'error'){
        cancelScheduledRender();
        resetSendBtn();
        var errHtml = '<div style="color:#ef4444;font-weight:600;">[Error] ' + esc(m.text) + '</div>';
        if(streamEl){
          var bodyEl = getMsgBodyEl(streamEl);
          if(bodyEl) bodyEl.innerHTML = errHtml;
          streamEl = null;
        } else {
          addMsg('assistant', errHtml);
        }
        currentStreamText = '';
        bot();
      }
      else if(m.type === 'cleared'){
        cancelScheduledRender();
        resetSendBtn();
        var chatEl = getChat();
        if(chatEl) chatEl.innerHTML = '';
        streamEl = null;
        currentStreamText = '';
      }
      else if(m.type === 'aborted'){
        cancelScheduledRender();
        resetSendBtn();
        var stopText = (m.preserveStream && currentStreamText)
          ? currentStreamText
          : (m.text || (currentStreamText ? currentStreamText + String.fromCharCode(10, 10) + '*[Execution stopped by user]*' : '*[Execution stopped by user]*'));
        if(streamEl){
          var bodyEl = getMsgBodyEl(streamEl);
          if(bodyEl) bodyEl.innerHTML = md(stopText);
          streamEl.__rawMarkdown = stopText;
          attachMsgFooter(streamEl, stopText, m.telemetry);
          streamEl = null;
        } else {
          addMsg('assistant', stopText, m.telemetry);
        }
        currentStreamText = '';
        bot();
      }
      else if(m.type === 'toolApprovalRequest'){
        var chatEl = getChat();
        if(!chatEl) return;
        var card = document.createElement('div');
        card.className = 'approval-card';
        card.id = 'approval-card-' + m.id;

        var risk = String(m.riskLevel || 'exec').toLowerCase();
        var html = '<div class="approval-hdr">' +
          '<span>Approval Required</span>' +
          '<div style="display:flex;align-items:center;gap:6px;">' +
          '<span class="risk-badge risk-' + esc(risk) + '">' + esc(risk.toUpperCase()) + '</span>' +
          '<span class="approval-badge">' + esc(m.toolName) + '</span>' +
          '</div>' +
          '</div>' +
          '<div class="approval-summary">' + esc(m.summary || m.toolName) + '</div>';

        if(m.filePath){
          html += '<div class="approval-path">' + esc(m.filePath) + '</div>';
        }

        html += '<div class="approval-actions">';
        if(m.hasDiff){
          html += '<button type="button" class="btn-appr btn-appr-diff" data-id="' + esc(m.id) + '" data-path="' + esc(m.filePath || '') + '">Ver Diff</button>';
        }
        html += '<button type="button" class="btn-appr btn-appr-allow" data-id="' + esc(m.id) + '">Aprovar</button>' +
          '<button type="button" class="btn-appr btn-appr-skip" data-id="' + esc(m.id) + '">Pular</button>' +
          '<label class="approval-auto"><input type="checkbox" class="cb-auto-appr" data-id="' + esc(m.id) + '"> Sempre nesta sessão</label>' +
          '</div>';

        card.innerHTML = html;
        if(m.hasDiff && m.proposedContent){
          card.__proposedContent = m.proposedContent;
        }
        chatEl.appendChild(card);
        bot();
      }
      else if(m.type === 'checkpointBanner'){
        var chatEl = getChat();
        if(!chatEl) return;
        var card = document.createElement('div');
        card.className = 'checkpoint-card';
        card.id = 'ckpt-card-' + m.id;

        var html = '<div class="ckpt-hdr">' +
          '<span>Checkpoint: <code>' + esc(m.id) + '</code></span>' +
          '<span class="ckpt-label">' + esc(m.label || '') + '</span>' +
          '</div>' +
          '<div class="ckpt-actions">' +
          '<button type="button" class="btn-ckpt btn-ckpt-rollback" data-id="' + esc(m.id) + '">Reverter Tarefa</button>' +
          '<button type="button" class="btn-ckpt btn-ckpt-diff" data-id="' + esc(m.id) + '">Inspecionar Mudanças</button>' +
          '</div>';

        card.innerHTML = html;
        chatEl.appendChild(card);
        bot();
      }
      else if(m.type === 'modelHealed' && m.event){
        var chatEl = getChat();
        if(!chatEl) return;
        var evData = m.event;
        var card = document.createElement('div');
        card.className = 'heal-banner';
        var html = '<div class="heal-hdr">' +
          '<span>Auto-Heal: Modelo Substituido</span>' +
          '<span class="approval-badge">' + esc(evData.failureKind || 'healed') + '</span>' +
          '</div>' +
          '<div class="heal-detail">' +
          '<code>' + esc(evData.previousModel) + '</code> &rarr; <code>' + esc(evData.newProviderId + '/' + evData.newModel) + '</code>' +
          (evData.reason ? '<br><span style="opacity:0.75">' + esc(evData.reason) + '</span>' : '') +
          '</div>';
        if(evData.persisted){
          html += '<div class="heal-actions"><button type="button" class="btn-undo-heal">Desfazer</button></div>';
        }
        card.innerHTML = html;
        chatEl.appendChild(card);
        bot();
      }
    } catch(err) {
      console.error('[AG AI Webview Error]', err);
      var st = document.getElementById('agWebviewStatus');
      if (st) {
        st.style.display = 'block';
        st.innerHTML = '[Error] Webview Event Error: ' + esc(String(err && err.message ? err.message : err));
      }
    }
  });

  // ─── Self-Healing Heartbeat Handshake ──────────────
  function triggerReady(){
    var api = getVsc();
    if(api) {
      api.postMessage({type:'ready'});
    }
  }

  triggerReady();
  var handshakeCount = 0;
  var handshakeTimer = setInterval(function(){
    if(isHydrated || handshakeCount >= 10){
      clearInterval(handshakeTimer);
    } else {
      handshakeCount++;
      triggerReady();
    }
  }, 1000);

  console.log('[AG Webview] Initialized successfully!');
})();
`;
}
