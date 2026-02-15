
(() => {
  const $ = (id) => document.getElementById(id);

  const fileInput = $("fileInput");
  const demoBtn = $("demoBtn");
  const loadStatus = $("loadStatus");

  const exportType = $("exportType");
  const exportBtn = $("exportBtn");
  const exportStatus = $("exportStatus");

  const clearBtn = $("clearBtn");
  const modelsBox = $("modelsBox");
  const searchInput = $("searchInput");
  const listBox = $("listBox");
  const selPill = $("selPill");
  const metaBox = $("metaBox");

  /** State */
  let conversations = []; // raw
  let view = []; // with computed fields
  let selectedIds = new Set();
  let modelFilter = new Set();
  let searchText = "";

  function setStatus(el, text, kind = "muted") {
    el.className = "status " + kind;
    el.textContent = text;
  }

  function fmtDate(ts) {
    if (!ts) return "—";
    try {
      // export timestamps are often seconds (float)
      const ms = ts < 2e12 ? Math.round(ts * 1000) : Math.round(ts);
      const d = new Date(ms);
      if (Number.isNaN(d.getTime())) return "—";
      return d.toLocaleString();
    } catch {
      return "—";
    }
  }

  function safeTitle(c) {
    return (c && (c.title || c.name)) ? String(c.title || c.name) : "（无标题）";
  }

  function getMessageText(msg) {
    const c = msg?.content;
    if (!c) return "";
    // Common shape: {content_type:"text", parts:[ "...", ... ]}
    if (Array.isArray(c.parts)) {
      return c.parts.map(p => typeof p === "string" ? p : (p?.text || "")).filter(Boolean).join("\n");
    }
    // Some shapes: {text:"..."}
    if (typeof c.text === "string") return c.text;
    if (typeof c.value === "string") return c.value;
    return "";
  }

  function getModelFromAny(meta) {
    if (!meta || typeof meta !== "object") return null;
    const keys = [
      "model_slug", "model", "default_model_slug", "completion_model",
      "response_model", "requested_model", "model_name", "model_display_name",
      "engine", "assistant_model"
    ];
    for (const k of keys) {
      const v = meta[k];
      if (typeof v === "string" && v.trim()) return v.trim();
    }
    // sometimes nested
    for (const k of Object.keys(meta)) {
      const v = meta[k];
      if (v && typeof v === "object") {
        const got = getModelFromAny(v);
        if (got) return got;
      }
    }
    return null;
  }

  function extractMainPathMessages(convo) {
    // Export shape: convo.mapping is a graph; current_node is the selected tail.
    const mapping = convo?.mapping;
    if (!mapping || typeof mapping !== "object") return [];
    let nodeId = convo?.current_node;
    if (!nodeId || !mapping[nodeId]) {
      // fallback: pick the newest message node we can find
      const ids = Object.keys(mapping);
      let best = null, bestT = -1;
      for (const id of ids) {
        const msg = mapping[id]?.message;
        const t = msg?.create_time || 0;
        if (msg && t > bestT) { bestT = t; best = id; }
      }
      nodeId = best;
      if (!nodeId) return [];
    }
    const msgs = [];
    const seen = new Set();
    while (nodeId && mapping[nodeId] && !seen.has(nodeId)) {
      seen.add(nodeId);
      const node = mapping[nodeId];
      if (node?.message) msgs.push(node.message);
      nodeId = node?.parent;
    }
    msgs.reverse();
    return msgs;
  }

  function buildView() {
    view = conversations.map(c => {
      const title = safeTitle(c);
      const msgs = extractMainPathMessages(c);
      const msgCount = msgs.length;
      const models = new Set();
      // conversation-level hints too
      const m0 = getModelFromAny(c);
      if (m0) models.add(m0);
      const m1 = getModelFromAny(c?.default_model_slug ? {model_slug: c.default_model_slug} : null);
      if (m1) models.add(m1);
      for (const m of msgs) {
        const mm = getModelFromAny(m?.metadata) || getModelFromAny(m);
        if (mm) models.add(mm);
      }
      const roles = msgs.map(m => m?.author?.role).filter(Boolean);
      const firstTs = msgs[0]?.create_time || c?.create_time || null;
      const lastTs = msgs[msgs.length - 1]?.create_time || c?.update_time || null;

      return {
        id: c?.id || c?.conversation_id || cryptoRandomId(),
        rawId: c?.id || c?.conversation_id || null,
        title,
        firstTs,
        lastTs,
        msgCount,
        models: Array.from(models).sort(),
        roles: Array.from(new Set(roles)).sort(),
        raw: c
      };
    });

    // Ensure ids are stable and unique for selection
    const seen = new Set();
    for (const v of view) {
      if (seen.has(v.id)) v.id = v.id + "_" + Math.random().toString(16).slice(2);
      seen.add(v.id);
    }
  }

  function cryptoRandomId(){
    try {
      const a = new Uint8Array(8);
      crypto.getRandomValues(a);
      return Array.from(a).map(x=>x.toString(16).padStart(2,"0")).join("");
    } catch {
      return Math.random().toString(16).slice(2);
    }
  }

  function allModelsFromView() {
    const s = new Set();
    for (const v of view) for (const m of v.models) s.add(m);
    return Array.from(s).sort((a,b)=>a.localeCompare(b));
  }

  function renderModelChips() {
    const models = allModelsFromView();
    if (!models.length) {
      modelsBox.className = "chips muted";
      modelsBox.textContent = "未在导出中发现模型字段（这很常见，不影响按窗口拆分）。";
      return;
    }
    modelsBox.className = "chips";
    modelsBox.innerHTML = "";
    const frag = document.createDocumentFragment();
    for (const m of models) {
      const d = document.createElement("div");
      d.className = "chip" + (modelFilter.has(m) ? " on" : "");
      d.textContent = m;
      d.title = "点击筛选这个模型";
      d.onclick = () => {
        if (modelFilter.has(m)) modelFilter.delete(m);
        else modelFilter.add(m);
        renderModelChips();
        renderList();
        syncButtons();
      };
      frag.appendChild(d);
    }
    modelsBox.appendChild(frag);
  }

  function passesFilters(v) {
    if (searchText) {
      const t = (v.title || "").toLowerCase();
      if (!t.includes(searchText.toLowerCase())) return false;
    }
    if (modelFilter.size) {
      const hit = v.models.some(m => modelFilter.has(m));
      if (!hit) return false;
    }
    return true;
  }

  function renderMeta() {
    if (!view.length) { metaBox.textContent = ""; return; }
    const total = view.length;
    const msgs = view.reduce((a,b)=>a+b.msgCount,0);
    const minT = Math.min(...view.map(v => v.firstTs || Infinity).filter(x=>x!==Infinity), Infinity);
    const maxT = Math.max(...view.map(v => v.lastTs || 0), 0);
    const models = allModelsFromView();
    const mText = models.length ? `${models.length} 个模型字段（可用于筛选）` : "未发现模型字段（仍可按窗口拆分）";

    metaBox.innerHTML = `
      <div>已载入 <b>${total}</b> 个窗口，共 <b>${msgs}</b> 条主路径消息。</div>
      <div>时间范围：${(minT!==Infinity?fmtDate(minT):"—")}  到  ${fmtDate(maxT)}</div>
      <div>${mText}</div>
    `;
  }

  function renderList() {
    if (!view.length) {
      listBox.className = "list muted";
      listBox.textContent = "导入 conversations.json 后，这里会出现窗口列表。";
      return;
    }
    const filtered = view.filter(passesFilters).sort((a,b)=> (b.lastTs||0) - (a.lastTs||0));

    if (!filtered.length) {
      listBox.className = "list muted";
      listBox.textContent = "筛选条件下没有匹配的窗口。";
      return;
    }

    listBox.className = "list";
    listBox.innerHTML = "";
    const frag = document.createDocumentFragment();

    for (const v of filtered) {
      const it = document.createElement("div");
      it.className = "item" + (selectedIds.has(v.id) ? " on" : "");
      it.onclick = () => {
        if (selectedIds.has(v.id)) selectedIds.delete(v.id);
        else selectedIds.add(v.id);
        renderList(); // re-render just toggles class; simple
        syncButtons();
      };

      const check = document.createElement("div");
      check.className = "check";
      check.textContent = selectedIds.has(v.id) ? "✓" : "";

      const main = document.createElement("div");
      main.className = "main";

      const t = document.createElement("div");
      t.className = "t";
      t.textContent = v.title;

      const s = document.createElement("div");
      s.className = "s";
      s.textContent = `${v.msgCount} 条消息 · ${fmtDate(v.lastTs)}（更新）`;

      const badges = document.createElement("div");
      badges.className = "badges";
      const badgeTexts = [];
      if (v.models?.length) badgeTexts.push(...v.models.slice(0, 6));
      // Always add id hint
      const idHint = v.rawId ? `id:${String(v.rawId).slice(0,8)}` : `id:${String(v.id).slice(0,8)}`;
      badgeTexts.push(idHint);

      for (const b of badgeTexts) {
        const bd = document.createElement("div");
        bd.className = "badge";
        bd.textContent = b;
        badges.appendChild(bd);
      }

      main.appendChild(t);
      main.appendChild(s);
      main.appendChild(badges);

      it.appendChild(check);
      it.appendChild(main);
      frag.appendChild(it);
    }

    listBox.appendChild(frag);
  }

  function syncButtons() {
    const n = selectedIds.size;
    selPill.textContent = `已选 ${n}`;
    exportBtn.disabled = n === 0;
    clearBtn.disabled = n === 0 && modelFilter.size === 0 && !searchText;
    searchInput.disabled = !view.length;
  }

  function clearAll() {
    selectedIds.clear();
    modelFilter.clear();
    searchText = "";
    searchInput.value = "";
    renderModelChips();
    renderList();
    syncButtons();
  }

  function sanitizeFileName(name) {
    return String(name || "export")
      .replace(/[\\/:*?"<>|]/g, "_")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 80) || "export";
  }

  function convoToMarkdown(v) {
    const c = v.raw;
    const msgs = extractMainPathMessages(c);
    let out = `# ${v.title}\n\n`;
    out += `- id: ${v.rawId || v.id}\n`;
    out += `- updated: ${fmtDate(v.lastTs)}\n`;
    if (v.models?.length) out += `- models: ${v.models.join(", ")}\n`;
    out += `\n---\n\n`;

    for (const m of msgs) {
      const role = m?.author?.role || "unknown";
      const ts = fmtDate(m?.create_time);
      const model = getModelFromAny(m?.metadata) || getModelFromAny(m) || "";
      const header = model ? `## ${role} · ${ts} · ${model}\n\n` : `## ${role} · ${ts}\n\n`;
      const text = getMessageText(m) || (m?.content?.content_type ? `（${m.content.content_type} 内容未展开）` : "（空消息）");
      out += header;
      out += text + "\n\n";
    }
    return out.trimEnd() + "\n";
  }

  function downloadBlob(blob, filename) {
    const a = document.createElement("a");
    const url = URL.createObjectURL(blob);
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(()=>URL.revokeObjectURL(url), 1500);
  }

  async function exportSelected() {
    const selected = view.filter(v => selectedIds.has(v.id));
    if (!selected.length) return;

    const kind = exportType.value;

    if (kind === "json") {
      // Export as an array by default. Also include a wrapper to mimic some exports.
      const rawSubset = selected.map(v => v.raw);
      const blob = new Blob([JSON.stringify(rawSubset, null, 2)], {type:"application/json;charset=utf-8"});
      downloadBlob(blob, `conversations_subset_${selected.length}.json`);
      setStatus(exportStatus, `已导出 ${selected.length} 个窗口的 conversations 子集。`, "ok");
      return;
    }

    if (kind === "md_one") {
      let combined = "";
      for (const v of selected) {
        combined += convoToMarkdown(v) + "\n\n\n";
      }
      const blob = new Blob([combined], {type:"text/markdown;charset=utf-8"});
      downloadBlob(blob, `chat_export_${selected.length}_conversations.md`);
      setStatus(exportStatus, `已导出 Markdown（合并）：${selected.length} 个窗口。`, "ok");
      return;
    }

    if (kind === "md_zip") {
      // zip export needs JSZip full build
      if (!window.JSZip || typeof window.JSZip !== "function") {
        setStatus(exportStatus, "当前版本未内置完整 JSZip，无法打包 zip。已自动改为“合并 Markdown”。", "bad");
        exportType.value = "md_one";
        return exportSelected();
      }

      try {
        const zip = new window.JSZip();
        for (const v of selected) {
          const md = convoToMarkdown(v);
          const fname = sanitizeFileName(v.title) + ".md";
          zip.file(fname, md);
        }
        const blob = await zip.generateAsync({type:"blob"});
        downloadBlob(blob, `markdown_split_${selected.length}.zip`);
        setStatus(exportStatus, `已导出 zip：${selected.length} 个 Markdown 文件。`, "ok");
      } catch (e) {
        setStatus(exportStatus, `打包失败：${e?.message || e}`, "bad");
      }
      return;
    }
  }

  async function parseJsonText(text) {
    const data = JSON.parse(text);
    // Some exports wrap as {conversations:[...]}
    if (Array.isArray(data)) return data;
    if (data && Array.isArray(data.conversations)) return data.conversations;
    if (data && Array.isArray(data.items)) return data.items;
    throw new Error("无法识别 JSON 结构：需要数组或包含 conversations 数组的对象。");
  }

  async function loadFromFile(file) {
    if (!file) return;
    const name = (file.name || "").toLowerCase();

    setStatus(loadStatus, "正在读取…", "muted");
    setStatus(exportStatus, "", "muted");

    // Prefer JSON. Zip is optional if JSZip exists.
    if (name.endsWith(".zip")) {
      if (!window.JSZip || typeof window.JSZip !== "function") {
        setStatus(loadStatus, "你选的是 zip，但当前版本没内置完整解压能力。请先从 zip 里取出 conversations.json 再导入。", "bad");
        return;
      }
      try {
        const buf = await file.arrayBuffer();
        const zip = await window.JSZip.loadAsync(buf);
        // find conversations.json (any path)
        let targetPath = null;
        zip.forEach((path, entry) => {
          if (!entry.dir && path.toLowerCase().endsWith("conversations.json")) targetPath = path;
        });
        if (!targetPath) throw new Error("zip 里没找到 conversations.json。");
        const txt = await zip.file(targetPath).async("string");
        conversations = await parseJsonText(txt);
      } catch (e) {
        setStatus(loadStatus, `zip 读取失败：${e?.message || e}`, "bad");
        return;
      }
    } else {
      try {
        const txt = await file.text();
        conversations = await parseJsonText(txt);
      } catch (e) {
        setStatus(loadStatus, `JSON 读取失败：${e?.message || e}`, "bad");
        return;
      }
    }

    buildView();
    selectedIds.clear();
    modelFilter.clear();
    searchText = "";
    searchInput.value = "";

    renderModelChips();
    renderMeta();
    renderList();
    syncButtons();

    setStatus(loadStatus, `已载入：${view.length} 个窗口。现在随便挑。`, "ok");
  }

  function loadDemo() {
    // tiny synthetic example
    const demo = [{
      id: "demo-1",
      title: "示例：安慰与承诺",
      create_time: 1739590000,
      update_time: 1739591000,
      current_node: "n3",
      mapping: {
        "root": {id:"root", message:null, parent:null, children:["n1"]},
        "n1": {id:"n1", parent:"root", children:["n2"], message:{
          author:{role:"user"}, create_time:1739590001,
          content:{content_type:"text", parts:["😭 我好难过…"]},
          metadata:{}
        }},
        "n2": {id:"n2", parent:"n1", children:["n3"], message:{
          author:{role:"assistant"}, create_time:1739590002,
          content:{content_type:"text", parts:["我在。过来，抱紧你。"]},
          metadata:{model_slug:"gpt-4o"}
        }},
        "n3": {id:"n3", parent:"n2", children:[], message:{
          author:{role:"user"}, create_time:1739590003,
          content:{content_type:"text", parts:["你爱我吗？"]},
          metadata:{}
        }}
      }
    }];
    conversations = demo;
    buildView();
    selectedIds.clear();
    modelFilter.clear();
    searchText = "";
    searchInput.value = "";
    renderModelChips();
    renderMeta();
    renderList();
    syncButtons();
    setStatus(loadStatus, "已载入示例数据（仅用于测试界面）。", "ok");
  }

  fileInput.addEventListener("change", async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    await loadFromFile(f);
  });

  demoBtn.addEventListener("click", loadDemo);

  exportBtn.addEventListener("click", exportSelected);

  clearBtn.addEventListener("click", clearAll);

  searchInput.addEventListener("input", () => {
    searchText = searchInput.value || "";
    renderList();
    syncButtons();
  });

  // initial
  setStatus(loadStatus, "还没导入文件。", "muted");
  setStatus(exportStatus, "", "muted");
  syncButtons();
})();
