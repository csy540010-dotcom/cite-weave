/* CiteWeave WPS Writer add-in.
 * Loaded by WPS from %APPDATA%\kingsoft\wps\jsaddons\CiteWeave_<version>.
 * The port and token below are injected by the CiteWeave desktop app each time
 * it starts (see src/main/citation/wpsAddin.ts).
 */
var CW_PORT = __CW_PORT__;
var CW_TOKEN = "__CW_TOKEN__";
var CW_RIBBON = null;
var CW_CONNECTED = false;

var CW_BOOKMARK_PREFIX = "CiteWeaveRef_";
var CW_BIB_BOOKMARK = "CiteWeave_Bibliography";

function cwBase() {
  return "http://127.0.0.1:" + CW_PORT;
}

function cwApp() {
  try {
    if (typeof window !== "undefined" && window.Application && window.Application.ActiveDocument) {
      return window.Application;
    }
  } catch (e) { /* ignore */ }
  try {
    if (typeof wps !== "undefined" && wps.WpsApplication) return wps.WpsApplication();
  } catch (e2) { /* ignore */ }
  return typeof window !== "undefined" ? window.Application : null;
}

function cwGetImage() {
  return "images/citeweave.svg";
}

function cwHttp(method, path, body) {
  try {
    var xhr = new XMLHttpRequest();
    xhr.open(method, cwBase() + path, false);
    xhr.setRequestHeader("X-CiteWeave-Token", CW_TOKEN);
    if (method === "POST") xhr.setRequestHeader("Content-Type", "text/plain; charset=utf-8");
    xhr.send(body === undefined ? null : body);
    return xhr.responseText || "";
  } catch (err) {
    return "STATUS=ERR\nMSG=" + (err && err.message ? err.message : String(err));
  }
}

function cwHas(payload, status) {
  return payload.indexOf("STATUS=" + status) >= 0;
}

function cwLine(payload, key) {
  var lines = String(payload || "").split("\n");
  var prefix = key + "=";
  for (var i = 0; i < lines.length; i++) {
    if (lines[i].indexOf(prefix) === 0) return lines[i].substring(prefix.length);
  }
  return "";
}

function cwUnescape(value) {
  var out = String(value || "");
  out = out.split("\\n").join("\r");
  out = out.split("\\\\").join("\\");
  return out;
}

function cwError(payload) {
  var message = cwUnescape(cwLine(payload, "MSG"));
  return message || "CiteWeave 未响应或未启动。";
}

function cwNotify(message) {
  try {
    cwApp().StatusBar = message;
  } catch (e) { /* ignore */ }
  try {
    wps.alert(message);
  } catch (e2) {
    try { alert(message); } catch (e3) { /* ignore */ }
  }
}

function cwSafeId(value) {
  return String(value || "").replace(/[^A-Za-z0-9_]/g, "_");
}

/* FNV-1a 32 位哈希（UTF-8 字节），与 shared/citationBookmark.ts 保持一致。 */
function cwStableHash(text) {
  var s = String(text || "");
  var bytes = [];
  for (var i = 0; i < s.length; i++) {
    var c = s.charCodeAt(i);
    if (c < 0x80) bytes.push(c);
    else if (c < 0x800) { bytes.push(0xc0 | (c >> 6), 0x80 | (c & 63)); }
    else { bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63)); }
  }
  var h = 0x811c9dc5;
  for (var j = 0; j < bytes.length; j++) {
    h = (h ^ bytes[j]) >>> 0;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return ("00000000" + h.toString(16)).slice(-8);
}

/* 参考文献书签键：Word 限定字母数字下划线且总长 ≤40，超长 ID 截断并加哈希。 */
function cwRefKey(itemId) {
  var raw = String(itemId || "");
  var safe = cwSafeId(raw);
  if (safe.length <= 27) return safe;
  return safe.slice(0, 18) + "_" + cwStableHash(raw);
}

/* 参考文献编号标签书签（覆盖 [1] 整段）。 */
function cwRefBookmark(itemId) {
  return CW_BOOKMARK_PREFIX + cwRefKey(itemId);
}

/* 参考文献编号里纯数字部分的书签（[1] 中的 1），供正常引用转自动引用使用。 */
function cwNumBookmark(itemId) {
  return "CiteWeaveNum_" + cwRefKey(itemId);
}

/* 清理旧的参考文献书签（超长旧名或条目已删除时避免残留）。 */
function cwRemoveRefBookmarks(doc) {
  try {
    for (var b = doc.Bookmarks.Count; b >= 1; b--) {
      var bm = doc.Bookmarks.Item(b);
      var name = String(bm.Name || "");
      if (name.indexOf(CW_BOOKMARK_PREFIX) === 0 || name.indexOf("CiteWeaveNum_") === 0) {
        try { bm.Delete(); } catch (e) { /* ignore */ }
      }
    }
  } catch (e0) { /* ignore */ }
}

/* 删除正文引用角标书签（引用域转成 REF 域后旧书签失效）。 */
function cwDeleteCitationBookmarks(doc) {
  try {
    for (var b = doc.Bookmarks.Count; b >= 1; b--) {
      var bm = doc.Bookmarks.Item(b);
      var name = String(bm.Name || "");
      if (name.indexOf("CiteWeaveCiteS_") === 0 || name.indexOf("CiteWeaveCite_") === 0) {
        try { bm.Delete(); } catch (e) { /* ignore */ }
      }
    }
  } catch (e0) { /* ignore */ }
}

function OnAddinLoad(ribbonUI) {
  CW_RIBBON = ribbonUI;
  try {
    if (typeof window !== "undefined" && window.Application && typeof window.Application.ribbonUI !== "object") {
      window.Application.ribbonUI = ribbonUI;
    }
  } catch (e) { /* ignore */ }
  try { cwPing(false); } catch (e2) { /* ignore */ }
  return true;
}

function cwPing(showMessage) {
  var payload = cwHttp("GET", "/settings");
  CW_CONNECTED = payload.indexOf('"ok":true') >= 0;
  if (CW_CONNECTED) {
    try {
      cwApp().StatusBar = "CiteWeave 已连接：插入引用 / 刷新引用 / 插入参考文献 / 交叉引用";
    } catch (e0) { /* ignore */ }
  }
  if (showMessage) {
    if (CW_CONNECTED) {
      cwNotify("CiteWeave 已连接（127.0.0.1:" + CW_PORT + "）。可以直接插入引用、刷新编号和交叉引用。");
    } else {
      cwNotify("未连接到 CiteWeave：请先启动 CiteWeave 桌面端，再重试。\n" + cwError(payload));
    }
  }
  return CW_CONNECTED;
}

function cwCheckConnection() {
  cwPing(true);
  return true;
}

/* Insert a citation field with a proper result inside the current selection. */
function cwInsertField(code, text, useSuper) {
  var app = cwApp();
  var doc = app.ActiveDocument;
  var selection = app.Selection;
  /* A temporary QUOTE field gives Word/WPS a real result separator; an empty
   * ADDIN field has none and the result text would fall outside the field. */
  var field = doc.Fields.Add(selection.Range, 35, '"x"', false);
  try { field.Update(); } catch (e) { /* ignore */ }
  field.Code.Text = " " + code + " ";
  var res = field.Result;
  res.Text = text;
  res.Font.Superscript = Boolean(useSuper);
  var endPos = field.Result.End + 1;
  try { selection.SetRange(endPos, endPos); } catch (e) { /* ignore */ }
  return field;
}

/* 取出引用域代码（ADDIN CITEWEAVE_ITEM CSL_CITATION {json}）里的 items。 */
function cwFieldItems(code) {
  var text = String(code || "");
  var start = text.indexOf("{");
  var end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return [];
  try {
    var parsed = JSON.parse(text.slice(start, end + 1));
    return parsed && parsed.items ? parsed.items : [];
  } catch (e) {
    return [];
  }
}

/* 设置里是否开启「合并相邻上标引用」。 */
function cwMergeEnabled() {
  try {
    var payload = cwHttp("GET", "/settings");
    var parsed = JSON.parse(payload);
    return Boolean(parsed && parsed.settings && parsed.settings.mergeSuperscript);
  } catch (e) {
    return false;
  }
}

/* 插入点紧邻上一个上标引用域时，把新条目并入该域（不新建域），随后刷新按合并方式重排。 */
function cwMergeAdjacentCitation(code, useSuper) {
  if (!useSuper) return false;
  if (!cwMergeEnabled()) return false;
  var app = cwApp();
  if (!app || !app.ActiveDocument) return false;
  var doc = app.ActiveDocument;
  var sel = app.Selection;
  if (!sel) return false;
  var pos = sel.Range.Start;
  var target = null;
  for (var i = 1; i <= doc.Fields.Count; i++) {
    var field = doc.Fields.Item(i);
    var fcode = String(field.Code.Text || "");
    if (fcode.indexOf("CITEWEAVE_ITEM") < 0) continue;
    var isSuper = false;
    try { isSuper = Boolean(field.Result.Font.Superscript); } catch (e0) { /* ignore */ }
    if (!isSuper) continue;
    var fend = -1;
    try { fend = field.Result.End + 1; } catch (e1) { /* ignore */ }
    if (fend >= 0 && Math.abs(pos - fend) <= 1) target = field;
  }
  if (!target) return false;
  var oldItems = cwFieldItems(target.Code.Text);
  var newItems = cwFieldItems(code);
  if (!newItems.length) return false;
  var seen = {};
  var merged = [];
  for (var a = 0; a < oldItems.length; a++) {
    var oid = String(oldItems[a].id || "");
    if (seen[oid]) continue;
    seen[oid] = true;
    merged.push(oldItems[a]);
  }
  var added = 0;
  for (var b = 0; b < newItems.length; b++) {
    var nid = String(newItems[b].id || "");
    if (seen[nid]) continue;
    seen[nid] = true;
    merged.push(newItems[b]);
    added++;
  }
  if (added > 0) {
    var mergedJson = JSON.stringify({ items: merged, properties: { noteIndex: 0 } });
    try {
      target.Code.Text = " ADDIN CITEWEAVE_ITEM CSL_CITATION " + mergedJson + " ";
    } catch (e2) {
      return false;
    }
  }
  try {
    var after = target.Result.End + 1;
    sel.SetRange(after, after);
  } catch (e3) { /* ignore */ }
  return true;
}

/* 给正文里的引用域结果加书签（上标 CiteWeaveCiteS_n，普通 CiteWeaveCite_n），
 * 供「交叉引用」直接指向正文中的引用角标；刷新后重建，保证书签覆盖最新角标文本。 */
function cwMarkCitationBookmarks() {
  var app = cwApp();
  var doc = app && app.ActiveDocument;
  if (!doc) return;
  try {
    for (var b = doc.Bookmarks.Count; b >= 1; b--) {
      var old = doc.Bookmarks.Item(b);
      var oldName = String(old.Name || "");
      if (oldName.indexOf("CiteWeaveCite") === 0) {
        try { old.Delete(); } catch (e0) { /* ignore */ }
      }
    }
  } catch (e1) { /* ignore */ }
  var seq = 0;
  for (var i = 1; i <= doc.Fields.Count; i++) {
    var field = doc.Fields.Item(i);
    if (String(field.Code.Text || "").indexOf("CITEWEAVE_ITEM") < 0) continue;
    seq++;
    var isSuper = false;
    try { isSuper = Boolean(field.Result.Font.Superscript); } catch (e2) { /* ignore */ }
    var name = (isSuper ? "CiteWeaveCiteS_" : "CiteWeaveCite_") + seq;
    try {
      var res = field.Result;
      doc.Bookmarks.Add(name, doc.Range(res.Start, res.End));
    } catch (e3) { /* ignore */ }
  }
}

function cwApplyRender(payload) {
  var app = cwApp();
  var doc = app.ActiveDocument;
  var count = parseInt(cwLine(payload, "CITATION_COUNT") || "0", 10);
  var target = 0;
  for (var i = 1; i <= doc.Fields.Count; i++) {
    var field = doc.Fields.Item(i);
    var code = String(field.Code.Text || "");
    if (code.indexOf("CITEWEAVE_ITEM") < 0) continue;
    target++;
    if (target > count) break;
    var newText = cwUnescape(cwLine(payload, "CITE_" + target + "_TEXT"));
    var superFlag = cwLine(payload, "CITE_" + target + "_SUPER") === "1";
    var res = field.Result;
    res.Text = newText;
    res.Font.Superscript = superFlag;
  }
  cwRebuildBibliography(payload);
  cwMarkCitationBookmarks();
  cwUpdateRefFields();
}

function cwUpdateRefFields() {
  var doc = cwApp().ActiveDocument;
  for (var i = 1; i <= doc.Fields.Count; i++) {
    var field = doc.Fields.Item(i);
    var code = String(field.Code.Text || "").replace(/^\s+/, "");
    if (code.indexOf("REF") === 0) {
      try { field.Update(); } catch (e) { /* ignore */ }
    }
  }
}

/* 把文档里所有正常引用域（CITEWEAVE_ITEM）原位转成自动引用（REF 域指向 CiteWeaveNum_*）：
 * 保留上标、外层括号与分隔符；连续区间折叠（如 [1-3]）用首尾两条 REF 表示。 */
function cwConvertAllCitations() {
  var app = cwApp();
  var doc = app && app.ActiveDocument;
  if (!doc) return { converted: 0, skipped: 0, total: 0 };
  var sel = app.Selection;
  var converted = 0;
  var skipped = 0;
  var total = 0;
  for (var fi = doc.Fields.Count; fi >= 1; fi--) {
    var field = doc.Fields.Item(fi);
    var code = String(field.Code.Text || "");
    if (code.indexOf("CITEWEAVE_ITEM") < 0) continue;
    total++;
    var items = cwFieldItems(code);
    if (!items.length) { skipped++; continue; }
    var text = String(field.Result.Text || "").replace(/^[\s\u3000]+|[\s\u3000]+$/g, "");
    var sup = false;
    try { sup = Boolean(field.Result.Font.Superscript); } catch (eSup) { /* ignore */ }
    var prefix = "";
    var suffix = "";
    var inner = text;
    if (text.length >= 2) {
      var first = text.charAt(0);
      var last = text.charAt(text.length - 1);
      var paired = (first === "[" && last === "]") || (first === "(" && last === ")") ||
        (first === "（" && last === "）") || (first === "［" && last === "］");
      if (paired) { prefix = first; suffix = last; inner = text.slice(1, -1); }
    }
    var delim = ",";
    if (inner.indexOf("、") >= 0) delim = "、";
    else if (inner.indexOf(";") >= 0) delim = ";";
    else if (inner.indexOf(",") >= 0) delim = ",";
    else {
      var dm = inner.match(/[–—\-~]/);
      if (dm) delim = dm[0];
    }
    var selected = items.slice(0);
    if (/[–—\-~]/.test(delim) && items.length > 2) {
      selected = [items[0], items[items.length - 1]];
    }
    var bookmarks = [];
    var ok = true;
    for (var si = 0; si < selected.length; si++) {
      var bm = cwNumBookmark(selected[si] && selected[si].id);
      if (!doc.Bookmarks.Exists(bm)) { ok = false; break; }
      bookmarks.push(bm);
    }
    if (!ok) { skipped++; continue; }
    /* 域起始标记在 Code.Start 前一位；从那里删到域末尾才不会吞掉后一个字符。 */
    var start = Number(field.Code.Start) - 1;
    var end = Number(field.Result.End);
    try { field.Locked = false; } catch (eLock) { /* ignore */ }
    try { doc.Range(start, end + 1).Delete(); } catch (eDel) { skipped++; continue; }
    var pos = start;
    if (prefix) {
      try { doc.Range(pos, pos).InsertBefore(prefix); } catch (eP) { /* ignore */ }
      if (sup) { try { doc.Range(pos, pos + prefix.length).Font.Superscript = true; } catch (ePS) { /* ignore */ } }
      pos += prefix.length;
    }
    var created = 0;
    for (var bi = 0; bi < bookmarks.length; bi++) {
      if (bi > 0) {
        try { doc.Range(pos, pos).InsertAfter(delim); } catch (eD) { /* ignore */ }
        if (sup) { try { doc.Range(pos, pos + delim.length).Font.Superscript = true; } catch (eDS) { /* ignore */ } }
        pos += delim.length;
      }
      try {
        sel.SetRange(pos, pos);
        var rf = doc.Fields.Add(sel.Range, 35, '"x"', false);
        try { rf.Update(); } catch (eU) { /* ignore */ }
        try { rf.Locked = false; } catch (eLK) { /* ignore */ }
        rf.Code.Text = " REF " + bookmarks[bi] + " \\h ";
        try { rf.Update(); } catch (eU2) { /* ignore */ }
        try { rf.Result.Font.Superscript = sup; } catch (eF) { /* ignore */ }
        pos = Number(rf.Result.End) + 1;
        created++;
      } catch (eAdd) { break; }
    }
    if (created < bookmarks.length) { skipped++; continue; }
    if (suffix) {
      try { doc.Range(pos, pos).InsertAfter(suffix); } catch (eS) { /* ignore */ }
      if (sup) { try { doc.Range(pos, pos + suffix.length).Font.Superscript = true; } catch (eSS) { /* ignore */ } }
    }
    converted++;
  }
  cwDeleteCitationBookmarks(doc);
  return { converted: converted, skipped: skipped, total: total };
}

function cwRebuildBibliography(payload) {
  var app = cwApp();
  var doc = app.ActiveDocument;
  var count = parseInt(cwLine(payload, "BIB_COUNT") || "0", 10);
  if (!count) return;
  var heading = cwUnescape(cwLine(payload, "BIB_HEADING")) || "参考文献";

  if (doc.Bookmarks.Exists(CW_BIB_BOOKMARK)) {
    doc.Bookmarks.Item(CW_BIB_BOOKMARK).Range.Delete();
  }
  cwRemoveRefBookmarks(doc);

  /* 用 Selection 在文末逐段敲入：WPS 里按字符偏移 doc.Range(pos, pos) 插入
   * 段落标记会出现错位（标题被拆到两段），Selection 方式与手动输入一致更稳。 */
  var sel = app.Selection;
  var oldStart = sel.Start;
  var oldEnd = sel.End;
  /* 参考文献段落固定左对齐：若继承正文的“两端对齐”，遇到 DOI 这类不能断行的长串时，
   * Word/WPS 会把上一行词间空格拉得很宽，而且不是真实空格、删也删不掉。 */
  function leftAlign() {
    try { sel.ParagraphFormat.Alignment = 0; } catch (eAlign) { /* ignore */ }
  }
  try {
    sel.EndKey(6, 0); /* wdStory：文档末尾 */
    sel.TypeParagraph();
    leftAlign();
    var blockStart = sel.Start;
    if (heading) {
      sel.TypeText(heading);
      sel.TypeParagraph();
      leftAlign();
    }
    for (var i = 1; i <= count; i++) {
      var label = cwUnescape(cwLine(payload, "BIB_" + i + "_LABEL"));
      var text = cwUnescape(cwLine(payload, "BIB_" + i + "_TEXT"));
      var itemId = cwUnescape(cwLine(payload, "BIB_" + i + "_ITEM"));
      var labelStart = sel.Start;
      if (label) {
        sel.TypeText(label + " ");
        if (itemId) {
          try {
            doc.Bookmarks.Add(
              cwRefBookmark(itemId),
              doc.Range(labelStart, labelStart + label.length)
            );
          } catch (e) { /* ignore */ }
          var digitMatch = label.match(/\d+/);
          if (digitMatch && digitMatch.index !== undefined) {
            try {
              var numStart = labelStart + digitMatch.index;
              doc.Bookmarks.Add(
                cwNumBookmark(itemId),
                doc.Range(numStart, numStart + digitMatch[0].length)
              );
            } catch (eNum) { /* ignore */ }
          }
        }
      }
      if (text) sel.TypeText(text);
      sel.TypeParagraph();
      leftAlign();
    }
    var blockEnd = sel.End;
    try {
      doc.Bookmarks.Add(CW_BIB_BOOKMARK, doc.Range(blockStart, blockEnd));
    } catch (e2) { /* ignore */ }
  } finally {
    try { sel.SetRange(oldStart, oldEnd); } catch (e3) { /* ignore */ }
  }
}

function cwCitationCodes() {
  var doc = cwApp().ActiveDocument;
  var codes = [];
  for (var i = 1; i <= doc.Fields.Count; i++) {
    var code = String(doc.Fields.Item(i).Code.Text || "");
    if (code.indexOf("CITEWEAVE_ITEM") >= 0) codes.push(code.replace(/^\s+|\s+$/g, ""));
  }
  return codes;
}

function cwRenumber() {
  var codes = cwCitationCodes();
  if (!codes.length) return;
  var payload = cwHttp("POST", "/macro/render", codes.join("\n"));
  if (!cwHas(payload, "OK")) return;
  cwApplyRender(payload);
}

function cwInsertCitation() {
  if (!cwPing(false)) {
    cwPing(true);
    return true;
  }
  var payload = cwHttp("POST", "/macro/pick", "");
  if (!cwHas(payload, "PENDING")) {
    cwNotify("CiteWeave：" + cwError(payload));
    return true;
  }
  var pickId = cwLine(payload, "PICK_ID");
  try { cwApp().StatusBar = "CiteWeave：请在选文献窗中选择要引用的文献…"; } catch (e) { /* ignore */ }

  var attempts = 0;
  function poll() {
    attempts++;
    var status = cwHttp("GET", "/macro/pick/status?id=" + encodeURIComponent(pickId));
    if (cwHas(status, "PENDING")) {
      if (attempts < 1200) {
        setTimeout(poll, 300);
      }
      return;
    }
    try { cwApp().StatusBar = false; } catch (e2) { /* ignore */ }
    if (!cwHas(status, "OK")) {
      if (cwHas(status, "CANCELLED")) return;
      cwNotify("CiteWeave：" + cwError(status));
      return;
    }
    var code = cwUnescape(cwLine(status, "CODE"));
    var text = cwUnescape(cwLine(status, "TEXT"));
    var useSuper = cwLine(status, "SUPER") === "1";
    if (!code) return;
    var merged = false;
    try { merged = cwMergeAdjacentCitation(code, useSuper); } catch (eMerge) { merged = false; }
    if (!merged) cwInsertField(code, text, useSuper);
    /* 插入完立刻给正文角标打书签，不等渲染：即使随后渲染失败也能马上交叉引用。 */
    try { cwMarkCitationBookmarks(); } catch (eMark) { /* ignore */ }
    cwRenumber();
  }
  setTimeout(poll, 300);
  return true;
}

function cwRefreshCitations() {
  if (!cwPing(false)) {
    cwPing(true);
    return true;
  }
  var codes = cwCitationCodes();
  if (!codes.length) {
    cwNotify("CiteWeave：当前文档里还没有引用，请先点「插入引用」。");
    return true;
  }
  var payload = cwHttp("POST", "/macro/render", codes.join("\n"));
  if (!cwHas(payload, "OK")) {
    cwNotify("CiteWeave：" + cwError(payload));
    return true;
  }
  cwApplyRender(payload);
  try { cwApp().StatusBar = "CiteWeave：已刷新 " + codes.length + " 处引用与参考文献表。"; } catch (e) { /* ignore */ }
  return true;
}

function cwInsertBibliography() {
  if (!cwPing(false)) {
    cwPing(true);
    return true;
  }
  var codes = cwCitationCodes();
  if (!codes.length) {
    cwNotify("CiteWeave：当前文档里还没有引用，请先点「插入引用」。");
    return true;
  }
  var payload = cwHttp("POST", "/macro/render", codes.join("\n"));
  if (!cwHas(payload, "OK")) {
    cwNotify("CiteWeave：" + cwError(payload));
    return true;
  }
  cwRebuildBibliography(payload);
  return true;
}

function cwInsertCrossReference() {
  if (!cwPing(false)) {
    cwPing(true);
    return true;
  }
  var doc = cwApp().ActiveDocument;
  var citeCodes = cwCitationCodes();
  if (citeCodes.length) {
    /* 先按当前样式刷新编号与参考文献书签，再把全部正常引用原位转成自动引用（REF 域）。 */
    cwRenumber();
    var outcome = cwConvertAllCitations();
    if (outcome.converted > 0) {
      cwNotify(
        "CiteWeave：已将 " + outcome.converted + " 处正常引用转为自动引用（REF 域）" +
        (outcome.skipped > 0 ? "，另有 " + outcome.skipped + " 处未转换。" : "。")
      );
    } else {
      cwNotify("CiteWeave：没有可转换的正常引用" + (outcome.total > 0 ? "（缺少参考文献编号书签，请先刷新引用）。" : "。"));
    }
    return true;
  }
  var hasBookmark = false;
  for (var i = 1; i <= doc.Bookmarks.Count; i++) {
    var bmName = String(doc.Bookmarks.Item(i).Name || "");
    if (
      bmName.indexOf(CW_BOOKMARK_PREFIX) === 0 ||
      bmName.indexOf("CiteWeaveNum_") === 0 ||
      bmName.indexOf("CiteWeaveCiteS_") === 0 ||
      bmName.indexOf("CiteWeaveCite_") === 0
    ) {
      hasBookmark = true;
      break;
    }
  }
  if (!hasBookmark) {
    cwNotify("CiteWeave：文档里还没有引用角标或参考文献书签，请先点「插入引用」。");
    return true;
  }
  /* WPS 加载项页面里 window.prompt 不可用，改由 WPS 自带 ShowDialog 打开
   * crossref.html（与加载项同源，同样持有 window.Application）让用户点选。 */
  var base = String(document.location.href)
    .replace(/[?#].*$/, "")
    .replace(/[^/]*$/, "");
  var dpr = window.devicePixelRatio || 1;
  try {
    cwApp().ShowDialog(
      base + "crossref.html",
      "插入交叉引用",
      Math.round(460 * dpr),
      Math.round(420 * dpr),
      false
    );
  } catch (e) {
    cwNotify("CiteWeave：无法打开交叉引用窗口：" + (e && e.message ? e.message : String(e)));
  }
  return true;
}
