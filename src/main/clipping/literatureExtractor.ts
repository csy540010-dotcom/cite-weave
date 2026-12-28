/**
 * 文献题录提取脚本（Zotero 风格，中英文站点通用）。
 *
 * 只读取当前页面公开渲染的题录信息：Highwire `citation_*`、Dublin Core / PRISM
 * meta、JSON-LD（ScholarlyArticle / Article / Book / Chapter / Thesis 等）、
 * 常见中英文站点 DOM（知网 / 万方 / 维普 / 百度学术 / 超星等）与页面内 PDF 链接。
 * 不读取 Cookie、不调用站点私有接口、不做批量遍历；脚本不来自渲染层。
 */

export type RawLiteratureCapture = {
  url: string
  host: string
  title: string
  authors: string[]
  year: string
  journal: string
  publisher: string
  doi: string
  issn: string
  volume: string
  issue: string
  pages: string
  abstract: string
  keywords: string[]
  pdfUrls: string[]
  itemType: string
  siteName: string
}

export function buildLiteratureExtractorScript(): string {
  return String.raw`(function () {
    var url = location.href;
    var host = location.hostname || '';
    function clean(value) {
      return String(value == null ? '' : value)
        .replace(/\u00a0/g, ' ')
        .replace(/[\t\r\f\v ]+/g, ' ')
        .replace(/ *\n */g, '\n')
        .replace(/\n{2,}/g, '\n')
        .trim();
    }
    function line(value) {
      return String(value == null ? '' : value).replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
    }
    function textOf(el) {
      if (!el) return '';
      return clean(String(el.innerText || el.textContent || ''));
    }
    function hostMatch(domains) {
      for (var i = 0; i < domains.length; i += 1) {
        var d = domains[i];
        if (host === d) return true;
        if (host.length > d.length && host.slice(-(d.length + 1)) === '.' + d) return true;
      }
      return false;
    }
    var isCnki = hostMatch(['cnki.net', 'cnki.com.cn', 'cnki.cn', 'chinajournal.net.cn']);
    var isWanfang = hostMatch(['wanfangdata.com.cn', 'wanfangdata.com']);
    var isCqvip = hostMatch(['cqvip.com', 'cqvip.cn']);
    var isBaiduXueshu = /^xueshu\.baidu\.com$/i.test(host) || (hostMatch(['baidu.com']) && /xueshu|scholar/i.test(location.pathname + location.href));
    var isChaoxing = hostMatch(['chaoxing.com', 'duxiu.com']);
    var isArxiv = hostMatch(['arxiv.org']);
    var isPubmed = /(^|\.)(pubmed\.ncbi\.nlm\.nih\.gov|ncbi\.nlm\.nih\.gov|europepmc\.org)$/i.test(host);
    var isSciencedirect = hostMatch(['sciencedirect.com']);
    var isSpringer = hostMatch(['springer.com', 'springerlink.com', 'biomedcentral.com']);
    var isWiley = hostMatch(['wiley.com']);
    var isIeee = hostMatch(['ieee.org']);
    var isAcm = hostMatch(['acm.org']);
    var isTandf = hostMatch(['tandfonline.com']);
    var isNature = hostMatch(['nature.com']);
    var isScience = hostMatch(['science.org', 'sciencemag.org']);
    var isJstor = hostMatch(['jstor.org']);
    var isScholarGoogle = hostMatch(['scholar.google.com', 'scholar.google.com.hk', 'scholar.google.cn']);
    var isPubScholar = hostMatch(['pubscholar.cn']);
    var isNcpssd = hostMatch(['ncpssd.org', 'ncpssd.cn']);
    var isYiigle = hostMatch(['yiigle.com']);

    var siteName = host;
    if (isCnki) siteName = '中国知网';
    else if (isWanfang) siteName = '万方数据';
    else if (isCqvip) siteName = '维普';
    else if (isBaiduXueshu) siteName = '百度学术';
    else if (isChaoxing) siteName = '超星';
    else if (isArxiv) siteName = 'arXiv';
    else if (isPubmed) siteName = /europepmc/i.test(host) ? 'Europe PMC' : 'PubMed';
    else if (isSciencedirect) siteName = 'ScienceDirect';
    else if (isSpringer) siteName = 'Springer';
    else if (isWiley) siteName = 'Wiley Online Library';
    else if (isIeee) siteName = 'IEEE Xplore';
    else if (isAcm) siteName = 'ACM Digital Library';
    else if (isTandf) siteName = 'Taylor & Francis';
    else if (isNature) siteName = 'Nature';
    else if (isScience) siteName = 'Science';
    else if (isJstor) siteName = 'JSTOR';
    else if (isScholarGoogle) siteName = 'Google Scholar';
    else if (isPubScholar) siteName = 'PubScholar';
    else if (isNcpssd) siteName = '国家哲学社会科学文献中心';
    else if (isYiigle) siteName = '中华医学期刊';

    /* ---------- meta 收集 ---------- */
    var metaMap = {};
    var metaEls = document.querySelectorAll('meta');
    for (var mi = 0; mi < metaEls.length; mi += 1) {
      var mel = metaEls[mi];
      var mkey = String(
        mel.getAttribute('name') ||
        mel.getAttribute('property') ||
        mel.getAttribute('itemprop') ||
        mel.getAttribute('http-equiv') ||
        ''
      ).toLowerCase().trim();
      if (!mkey) continue;
      var mcontent = clean(mel.getAttribute('content') || '');
      if (!mcontent) continue;
      if (!metaMap[mkey]) metaMap[mkey] = [];
      if (metaMap[mkey].indexOf(mcontent) === -1) metaMap[mkey].push(mcontent);
    }
    function meta() {
      for (var i = 0; i < arguments.length; i += 1) {
        var arr = metaMap[String(arguments[i]).toLowerCase()];
        if (arr && arr.length && arr[0]) return arr[0];
      }
      return '';
    }
    function metaAll() {
      var out = [];
      for (var i = 0; i < arguments.length; i += 1) {
        var arr = metaMap[String(arguments[i]).toLowerCase()] || [];
        for (var j = 0; j < arr.length; j += 1) {
          if (arr[j] && out.indexOf(arr[j]) === -1) out.push(arr[j]);
        }
      }
      return out;
    }

    /* ---------- 字段清洗 ---------- */
    function cleanDoi(value) {
      var s = clean(value);
      if (!s) return '';
      s = s.replace(/^https?:\/\/(dx\.)?doi\.org\//i, '').replace(/^doi\s*[:：]\s*/i, '').trim();
      var m = s.match(/10\.\d{4,9}\/[-._;()\/:A-Z0-9]+/i);
      return m ? m[0].replace(/[)\].,;<>"']+$/g, '') : '';
    }
    function cleanIssn(value) {
      var s = clean(value).toUpperCase();
      var m = s.match(/\d{4}\s*[-–—]?\s*\d{3}[\dX]/);
      if (!m) return '';
      var compact = m[0].replace(/[^0-9X]/g, '');
      return compact.length === 8 ? compact.slice(0, 4) + '-' + compact.slice(4) : '';
    }
    function getIssn(value) {
      var out = [];
      var raw = clean(value);
      var matches = raw.match(/\d{4}\s*[-–—]?\s*\d{3}[\dXx]/g) || [];
      for (var i = 0; i < matches.length; i += 1) {
        var issn = cleanIssn(matches[i]);
        if (issn && out.indexOf(issn) === -1) out.push(issn);
      }
      return out[0] || '';
    }
    function currentYear(value) {
      var m = clean(value).match(/(?:19|20)\d{2}/);
      return m ? m[0] : '';
    }
    function cleanAbstract(value) {
      var s = clean(value || '');
      if (!s) return '';
      s = s.replace(/^\s*(abstract|summary|摘\s*要)\s*[:：]?\s*/i, '');
      return s.slice(0, 12000);
    }
    function stripTags(value) {
      return line(String(value || '').replace(/<[^>]+>/g, ' '));
    }
    function normalizeAuthor(raw) {
      var s = line(raw);
      if (!s) return '';
      s = s.replace(/^[\s,，;；、]+|[\s,，;；、*∗†‡#\d]+$/g, '').trim();
      // 中文作者后常带单位角标数字（如「张三1」）
      if (/[\u4e00-\u9fff]/.test(s)) s = s.replace(/[0-9０-９]+$/g, '').trim();
      if (!s) return '';
      // 「Last, First」→「First Last」（保留复姓/多段名）
      var parts = s.split(',');
      if (parts.length === 2) {
        var first = line(parts[1]);
        var last = line(parts[0]);
        if (first && last && first.length <= 40 && last.length <= 40) s = first + ' ' + last;
      }
      return s.replace(/\s{2,}/g, ' ').trim();
    }
    function validAuthor(s) {
      if (!s || s.length < 2 || s.length > 80) return false;
      if (/[。！？；;:\n]/.test(s)) return false;
      if (/^(作者|authors?|摘要|abstract|关键词|keywords?|下载|download|分享|share|引用|cite|收藏|期刊|journal|首页|home|登录|login|注册|register|搜索|search|查看|view|更多|more)$/i.test(s)) return false;
      if (/^(发表于|来源|出处|单位|机构|出版社|出版|收稿)/.test(s)) return false;
      return true;
    }
    function pushUnique(list, value, max) {
      var v = line(value);
      if (!v) return;
      if (list.indexOf(v) !== -1) return;
      if (max && list.length >= max) return;
      list.push(v);
    }
    function addAuthorsFromList(value) {
      var out = [];
      if (!value) return out;
      if (Object.prototype.toString.call(value) === '[object Array]') {
        for (var i = 0; i < value.length; i += 1) {
          var item = value[i];
          if (typeof item === 'string') {
            var pieces = item.split(/[;；、\n]+/);
            for (var j = 0; j < pieces.length; j += 1) {
              var name = normalizeAuthor(pieces[j]);
              if (name && validAuthor(name) && out.indexOf(name) === -1) out.push(name);
            }
          }
        }
      }
      return out;
    }
    function splitKeywords(value) {
      var out = [];
      var raw = String(value == null ? '' : value);
      var pieces = raw.split(/[;；,，、\n]+/);
      for (var i = 0; i < pieces.length; i += 1) {
        var kw = line(pieces[i]).replace(/^[#\s"'“”‘’]+|[#\s"'“”‘’]+$/g, '').replace(/[。.;；]+$/g, '');
        if (!kw || kw.length > 60) continue;
        if (/^(关键词|关键字|key\s*words?|keywords?)\s*[:：]?$/i.test(kw)) continue;
        if (out.indexOf(kw) === -1) out.push(kw);
        if (out.length >= 30) break;
      }
      return out;
    }
    function qText(selector) {
      try {
        var el = document.querySelector(selector);
        return el ? line(el.innerText || el.textContent || '') : '';
      } catch (e) { return ''; }
    }
    function qTextLong(selector) {
      try {
        var el = document.querySelector(selector);
        return el ? textOf(el) : '';
      } catch (e) { return ''; }
    }
    function qAll(selector) {
      var out = [];
      try {
        var nodes = document.querySelectorAll(selector);
        for (var i = 0; i < nodes.length; i += 1) {
          var t = line(nodes[i].innerText || nodes[i].textContent || '');
          if (t) out.push(t);
        }
      } catch (e) { /* ignore */ }
      return out;
    }
    function absUrl(href) {
      if (!href) return '';
      var s = String(href).trim();
      if (!s || s.charAt(0) === '#' || /^javascript:/i.test(s) || /^data:/i.test(s)) return '';
      try {
        var u = new URL(s, location.href);
        if (u.protocol === 'http:' || u.protocol === 'https:') return u.href;
      } catch (e) { /* ignore */ }
      return '';
    }

    /* ---------- PDF 链接收集 ---------- */
    var pdfUrls = [];
    function addPdfUrl(raw) {
      var abs = absUrl(raw);
      if (!abs) return;
      if (/\.(png|jpe?g|gif|webp|svg|css|js)(\b|[?#])/i.test(abs)) return;
      if (pdfUrls.indexOf(abs) === -1 && pdfUrls.length < 8) pdfUrls.push(abs);
    }
    var metaPdfs = metaAll(
      'citation_pdf_url', 'citation_pdf', 'prism.pdfurl', 'eprints.document_url',
      'wkhealth_pdf_url', 'dc.identifier.pdf'
    );
    for (var mp = 0; mp < metaPdfs.length; mp += 1) {
      if (/\.pdf(\b|[?#])|pdf/i.test(metaPdfs[mp]) || /^https?:\/\//i.test(metaPdfs[mp])) addPdfUrl(metaPdfs[mp]);
    }
    try {
      var linkPdfs = document.querySelectorAll('link[type="application/pdf"], link[rel="alternate"][type="application/pdf"]');
      for (var lp = 0; lp < linkPdfs.length; lp += 1) addPdfUrl(linkPdfs[lp].getAttribute('href'));
      var embedPdfs = document.querySelectorAll('embed[type="application/pdf"], object[data*=".pdf"], iframe[src*=".pdf"]');
      for (var ep = 0; ep < embedPdfs.length; ep += 1) {
        addPdfUrl(embedPdfs[ep].getAttribute('src') || embedPdfs[ep].getAttribute('data'));
      }
    } catch (e) { /* ignore */ }
    try {
      var anchors = document.querySelectorAll('a[href]');
      var anchorLimit = Math.min(anchors.length, 800);
      for (var ai = 0; ai < anchorLimit; ai += 1) {
        var a = anchors[ai];
        var hrefRaw = a.getAttribute('href') || '';
        var abs = absUrl(hrefRaw);
        if (!abs) continue;
        var atext = line(a.textContent || a.getAttribute('title') || '');
        var idClass = String(a.id || '') + ' ' + String(a.className || '') + ' ' + String(a.getAttribute('title') || '');
        var hrefLooksPdf = /\.pdf(\b|[?#])|\/pdf\/|pdfdownload|pdf-download|download\.aspx|GetFile|fulltext.*\.pdf|[?&]type=pdf|format=pdf/i.test(abs);
        var textLooksPdf = /(PDF\s*下载|下载\s*PDF|PDF\s*全文|查看全文|下载全文|全文下载|获取全文|阅读全文|Download\s*PDF|View\s*PDF|Full\s*Text|PDF\b)/i.test(atext);
        var idLooksPdf = /(pdf|download|fulltext)/i.test(idClass);
        if (hrefLooksPdf || (textLooksPdf && /download|pdf|file|fulltext|article|getfile/i.test(abs)) || (idLooksPdf && /download|pdf|fulltext|file/i.test(abs))) {
          addPdfUrl(abs);
        }
        if (pdfUrls.length >= 8) break;
      }
    } catch (e) { /* ignore */ }

    /* ---------- JSON-LD ---------- */
    var ldNodes = [];
    function collectLd(value, depth) {
      if (!value || (depth || 0) > 6) return;
      if (Object.prototype.toString.call(value) === '[object Array]') {
        for (var i = 0; i < value.length; i += 1) collectLd(value[i], (depth || 0) + 1);
        return;
      }
      if (typeof value !== 'object') return;
      if (value['@graph']) collectLd(value['@graph'], (depth || 0) + 1);
      if (value['@type'] || value.headline || value.name) ldNodes.push(value);
    }
    try {
      var scripts = document.querySelectorAll('script');
      for (var si = 0; si < scripts.length; si += 1) {
        var stype = String(scripts[si].getAttribute('type') || '').toLowerCase();
        if (stype.indexOf('ld+json') === -1) continue;
        var raw = scripts[si].textContent || '';
        if (!raw.trim()) continue;
        try { collectLd(JSON.parse(raw), 0); } catch (e) { /* ignore invalid */ }
      }
    } catch (e) { /* ignore */ }
    function ldTypes(node) {
      var t = node && node['@type'];
      if (!t) return [];
      if (typeof t === 'string') return [t];
      if (Object.prototype.toString.call(t) === '[object Array]') return t;
      return [];
    }
    function ldScore(node) {
      if (!node || typeof node !== 'object') return -1;
      var types = ldTypes(node).map(function (x) { return String(x).toLowerCase(); });
      var score = 0;
      for (var i = 0; i < types.length; i += 1) {
        var t = types[i];
        if (/^(scholarlyarticle|medicalscholarlyarticle|scholararticle)$/.test(t)) score = Math.max(score, 6);
        else if (/^(article|preprint|postedcontent|report|dissertation|thesis)$/.test(t)) score = Math.max(score, 4);
        else if (/^(bookchapter|chapter)$/.test(t)) score = Math.max(score, 4);
        else if (/^book$/.test(t)) score = Math.max(score, 3);
        else if (/^(creativework|publicationissue)$/.test(t)) score = Math.max(score, 1);
      }
      if (score <= 0) return -1;
      if (node.headline || node.name) score += 1;
      if (node.author) score += 1;
      if (node.datePublished) score += 1;
      if (node.isPartOf) score += 1;
      return score;
    }
    var ldNode = null;
    var ldBest = 0;
    for (var li = 0; li < ldNodes.length; li += 1) {
      var sc = ldScore(ldNodes[li]);
      if (sc > ldBest) { ldBest = sc; ldNode = ldNodes[li]; }
    }
    function ldText(value) {
      if (!value) return '';
      if (typeof value === 'string') return line(value);
      if (typeof value === 'number') return String(value);
      if (Object.prototype.toString.call(value) === '[object Array]') {
        for (var i = 0; i < value.length; i += 1) {
          var t = ldText(value[i]);
          if (t) return t;
        }
        return '';
      }
      if (typeof value === 'object') {
        if (typeof value.name === 'string') return line(value.name);
        if (typeof value['@value'] === 'string') return line(value['@value']);
        var full = [value.givenName, value.familyName].filter(Boolean).join(' ');
        return line(full);
      }
      return '';
    }
    function getLd() {
      var o = { authors: [], keywords: [], pdfUrls: [] };
      if (!ldNode) return o;
      o.title = line(ldNode.headline || ldNode.name || '');
      var authorRaw = ldNode.author || ldNode.creator || ldNode.contributor;
      var authorArr = Object.prototype.toString.call(authorRaw) === '[object Array]' ? authorRaw : (authorRaw ? [authorRaw] : []);
      for (var i = 0; i < authorArr.length; i += 1) {
        var a = authorArr[i];
        if (!a) continue;
        if (typeof a === 'string') {
          var n = normalizeAuthor(a);
          if (n && validAuthor(n) && o.authors.indexOf(n) === -1) o.authors.push(n);
        } else if (typeof a === 'object') {
          var at = ldTypes(a).join(' ').toLowerCase();
          if (/organization/.test(at)) continue;
          var name = normalizeAuthor(a.name || [a.givenName, a.familyName].filter(Boolean).join(' '));
          if (name && validAuthor(name) && o.authors.indexOf(name) === -1) o.authors.push(name);
        }
      }
      var dateRaw = ldNode.datePublished || ldNode.dateCreated || ldNode.copyrightYear || ldNode.dateModified || '';
      o.year = currentYear(ldText(dateRaw));
      var venue = ldNode.isPartOf || ldNode.publicationVenue || ldNode.partOfSeries || null;
      if (venue) {
        var venues = Object.prototype.toString.call(venue) === '[object Array]' ? venue : [venue];
        for (var vi = 0; vi < venues.length; vi += 1) {
          var v = venues[vi];
          if (!v) continue;
          if (typeof v === 'string') { if (!o.journal) o.journal = line(v); continue; }
          if (typeof v === 'object') {
            if (!o.journal && (v.name || v.headline)) o.journal = line(v.name || v.headline);
            if (!o.issn && v.issn) o.issn = getIssn(typeof v.issn === 'string' ? v.issn : (v.issn && (v.issn.value || v.issn.name || (v.issn[0] && (v.issn[0].value || v.issn[0].name)))) || '');
            if (!o.volume && (v.volumeNumber || v.volume)) o.volume = ldText(v.volumeNumber || v.volume);
            if (!o.issue && (v.issueNumber || v.issue)) o.issue = ldText(v.issueNumber || v.issue);
            if (!o.publisher && v.publisher) {
              var pub = v.publisher;
              o.publisher = line(typeof pub === 'string' ? pub : (pub && pub.name ? pub.name : ''));
            }
            if (!o.journal && v.isPartOf) {
              var nested = Object.prototype.toString.call(v.isPartOf) === '[object Array]' ? v.isPartOf[0] : v.isPartOf;
              if (nested) {
                if (typeof nested === 'string') o.journal = line(nested);
                else if (typeof nested === 'object') o.journal = line(nested.name || nested.headline || '');
              }
            }
          }
        }
      }
      if (!o.publisher && ldNode.publisher) {
        var p = ldNode.publisher;
        o.publisher = line(typeof p === 'string' ? p : (p && p.name ? p.name : ''));
      }
      if (!o.issn && ldNode.issn) o.issn = getIssn(ldText(ldNode.issn));
      var identifiers = ldNode.identifier ? (Object.prototype.toString.call(ldNode.identifier) === '[object Array]' ? ldNode.identifier : [ldNode.identifier]) : [];
      for (var id = 0; id < identifiers.length; id += 1) {
        var ident = identifiers[id];
        if (!ident) continue;
        if (typeof ident === 'string') { if (!o.doi) o.doi = cleanDoi(ident); }
        else if (typeof ident === 'object') {
          var prop = String(ident.propertyID || ident.name || '').toLowerCase();
          var val = ident.value || ident.identifier || ident['@value'] || '';
          if (!o.doi && (/doi/.test(prop) || /^10\./.test(String(val)))) o.doi = cleanDoi(val);
          if (!o.issn && /issn/.test(prop)) o.issn = getIssn(val);
        }
      }
      var sameAs = ldNode.sameAs ? (Object.prototype.toString.call(ldNode.sameAs) === '[object Array]' ? ldNode.sameAs : [ldNode.sameAs]) : [];
      for (var sa = 0; sa < sameAs.length && !o.doi; sa += 1) {
        if (typeof sameAs[sa] === 'string' && /doi\.org\//i.test(sameAs[sa])) o.doi = cleanDoi(sameAs[sa]);
      }
      if (!o.doi && typeof ldNode.url === 'string' && /doi\.org\//i.test(ldNode.url)) o.doi = cleanDoi(ldNode.url);
      o.abstract = cleanAbstract(ldText(ldNode.abstract || ldNode.description || ''));
      if (ldNode.keywords) {
        if (typeof ldNode.keywords === 'string') o.keywords = splitKeywords(ldNode.keywords);
        else if (Object.prototype.toString.call(ldNode.keywords) === '[object Array]') {
          for (var k = 0; k < ldNode.keywords.length; k += 1) {
            var kwv = ldNode.keywords[k];
            var kw = typeof kwv === 'string' ? kwv : (kwv && (kwv.name || kwv.value)) || '';
            var kws = splitKeywords(kw);
            for (var kk = 0; kk < kws.length; kk += 1) if (o.keywords.indexOf(kws[kk]) === -1 && o.keywords.length < 30) o.keywords.push(kws[kk]);
          }
        }
      }
      o.pages = line(ldNode.pagination || (ldNode.pageStart && ldNode.pageEnd ? ldNode.pageStart + '-' + ldNode.pageEnd : (ldNode.pageStart || ldNode.pageEnd || '')));
      var encodings = ldNode.encoding || ldNode.associatedMedia || ldNode.distribution || null;
      if (encodings) {
        var encList = Object.prototype.toString.call(encodings) === '[object Array]' ? encodings : [encodings];
        for (var ei = 0; ei < encList.length; ei += 1) {
          var enc = encList[ei];
          if (!enc || typeof enc !== 'object') continue;
          var format = String(enc.encodingFormat || enc.fileFormat || enc.mimeType || '').toLowerCase();
          var encUrl = enc.contentUrl || enc.url || enc['@id'] || '';
          if (/pdf/.test(format) || /\.pdf(\b|[?#])/i.test(String(encUrl))) o.pdfUrls.push(String(encUrl));
        }
      }
      var types = ldTypes(ldNode).map(function (x) { return String(x).toLowerCase(); }).join(' ');
      if (/thesis|dissertation/.test(types)) o.itemType = 'thesis';
      else if (/bookchapter|chapter/.test(types)) o.itemType = 'bookChapter';
      else if (/^book\b/.test(types)) o.itemType = 'book';
      else if (/conferencepaper/.test(types)) o.itemType = 'conferencePaper';
      else if (/article|preprint|scholarly/.test(types)) o.itemType = o.journal ? 'journalArticle' : 'other';
      else if (o.journal) o.itemType = 'journalArticle';
      return o;
    }
    var ld = getLd();
    for (var lpi = 0; lpi < ld.pdfUrls.length; lpi += 1) addPdfUrl(ld.pdfUrls[lpi]);

    /* ---------- 站点定向 DOM（中文站点为主） ---------- */
    var site = { authors: [], keywords: [], pdfUrls: [] };
    if (isCnki) {
      var cnTitleEl = document.querySelector('.wx-tit > h1, .wx-tit h1, .h1-scholar, h1');
      if (cnTitleEl) {
        var cnClone = cnTitleEl.cloneNode(true);
        var cnTypeEl = cnClone.querySelector('.type');
        if (cnTypeEl) {
          var cnTypeText = line(cnTypeEl.textContent);
          if (/硕士|博士|学位/.test(cnTypeText)) site.itemType = 'thesis';
          else if (/会议/.test(cnTypeText)) site.itemType = 'conferencePaper';
          if (cnTypeEl.parentNode) cnTypeEl.parentNode.removeChild(cnTypeEl);
        }
        site.title = line(cnClone.textContent);
      }
      site.authors = addAuthorsFromList(qAll('#authorpart a, #authorpart > span > a'));
      if (site.authors.length === 0) {
        var cnAuthorText = qText('#authorpart');
        if (cnAuthorText) site.authors = addAuthorsFromList([cnAuthorText]);
      }
      site.journal = qText('.top-tip a[href*="/journal/"], .top-tip-scholar a[href*="/journal/"], .top-tip-scholar a[href*="/magazine/"]');
      if (!site.journal) {
        var thesisInst = qText('.top-tip a[href*="/knavi/"], .top-tip-scholar a[href*="/knavi/"]');
        if (thesisInst) { site.journal = thesisInst; if (!site.itemType) site.itemType = 'thesis'; }
      }
      if (!site.journal) {
        var topAnchors = document.querySelectorAll('.top-tip a, .top-tip-scholar a, .doc-top a');
        for (var ta = 0; ta < topAnchors.length; ta += 1) {
          var taText = line(topAnchors[ta].textContent || '');
          if (!taText || /^(首页|期刊导航|知网|登录|注册|下载|手机版|English)$/i.test(taText)) continue;
          site.journal = taText;
          break;
        }
      }
      var cnTopText = line(
        (document.querySelector('.top-tip, .top-tip-scholar') || {}).innerText ||
        (document.querySelector('.doc-top') || {}).innerText || ''
      );
      if (cnTopText) {
        var cnYear = cnTopText.match(/(?:19|20)\d{2}/);
        if (cnYear) site.year = cnYear[0];
        var cnIssue = cnTopText.match(/第?\s*(\d+)\s*期/);
        if (cnIssue) site.issue = cnIssue[1];
        var cnVol = cnTopText.match(/第?\s*(\d+)\s*卷/);
        if (cnVol) site.volume = cnVol[1];
      }
      site.abstract = cleanAbstract(qTextLong('.abstract-text, #abstract_text, .abstract-text + *'));
      if (!site.abstract) {
        var cnAbsEl = document.querySelector('.abstract');
        if (cnAbsEl) site.abstract = cleanAbstract(textOf(cnAbsEl));
      }
      var cnKwNodes = qAll('.keywords > a, #keyword_cn a, .keywords a, [class*="keywords"] a');
      for (var ck = 0; ck < cnKwNodes.length; ck += 1) {
        var ckws = splitKeywords(cnKwNodes[ck]);
        for (var ckk = 0; ckk < ckws.length; ckk += 1) if (site.keywords.indexOf(ckws[ckk]) === -1 && site.keywords.length < 30) site.keywords.push(ckws[ckk]);
      }
      if (site.keywords.length === 0) {
        var cnKwText = qText('.keywords, #keywords');
        if (cnKwText) site.keywords = splitKeywords(cnKwText);
      }
      var cnDoiNode = document.querySelector('.doiStyle a, a[href*="doi.org/"], a[href*="link.cnki.net/doi/"]');
      if (cnDoiNode) site.doi = cleanDoi(cnDoiNode.textContent || cnDoiNode.getAttribute('href') || '');
      var cnPdfNodes = document.querySelectorAll('.btn-dlpdf > a[href], .btn-dlpdf a[href], a[href*="download.aspx"], a[href*="GetFile"]');
      for (var cp = 0; cp < cnPdfNodes.length; cp += 1) {
        var cpUrl = absUrl(cnPdfNodes[cp].getAttribute('href'));
        if (cpUrl && site.pdfUrls.indexOf(cpUrl) === -1) site.pdfUrls.push(cpUrl);
      }
      // 知网 PDF 链接常带编码参数，补入全局候选
      for (var cpi = 0; cpi < site.pdfUrls.length; cpi += 1) addPdfUrl(site.pdfUrls[cpi]);
    } else if (isWanfang) {
      site.title = qText('.detailTitleCN, .detailTitleCN + * , .detail-title, h1');
      var wfAuthors = qAll('.author.detailTitle > .itemUrl > a, .author.detailTitle a, .author a');
      site.authors = addAuthorsFromList(wfAuthors);
      site.journal = qText('.detailTitleSource a, .detailTitleSource, a[href*="/periodical/"], a[href*="/journal/"]');
      if (site.journal) site.journal = line(site.journal.split(/\s{2,}/)[0]);
      var wfTop = qText('.detailTitleSource, .sourceTitle, .detailTop, .info');
      if (wfTop) {
        var wfYear = wfTop.match(/(?:19|20)\d{2}/);
        if (wfYear) site.year = wfYear[0];
        var wfIssue = wfTop.match(/第?\s*(\d+)\s*期/);
        if (wfIssue) site.issue = wfIssue[1];
        var wfVol = wfTop.match(/第?\s*(\d+)\s*卷/);
        if (wfVol) site.volume = wfVol[1];
      }
      site.abstract = cleanAbstract(qTextLong('.summary > .item + *, .abstract > .itemUrl, .abstract'));
      var wfKw = qAll('.keyword > .item + * > a, .keywordEN > .item + * > a, .keywords a, .keyword a');
      for (var wk = 0; wk < wfKw.length; wk += 1) {
        var wkws = splitKeywords(wfKw[wk]);
        for (var wkk = 0; wkk < wkws.length; wkk += 1) if (site.keywords.indexOf(wkws[wkk]) === -1 && site.keywords.length < 30) site.keywords.push(wkws[wkk]);
      }
      var wfDoiNode = document.querySelector('.doiStyle a, .doi a, a[href*="doi.org/"]');
      if (wfDoiNode) site.doi = cleanDoi(wfDoiNode.textContent || wfDoiNode.getAttribute('href') || '');
      var wfType = qText('.detailTitleCN .type, .type');
      if (!site.itemType && /硕士|博士|学位/.test(wfType)) site.itemType = 'thesis';
      else if (/会议/.test(wfType)) site.itemType = 'conferencePaper';
    } else if (isCqvip) {
      site.title = qText('.detail-title, h1.title, .article-title, .title h1, h1');
      site.authors = addAuthorsFromList(qAll('.author a, [class*="author"] a'));
      site.journal = qText('.journal-title, a[href*="/journal/"], [class*="journal-title"]');
      site.abstract = cleanAbstract(qTextLong('.abstract, [class*="abstract"]'));
      var vpKw = qAll('.keywords a, [class*="keyword"] a');
      for (var vk = 0; vk < vpKw.length; vk += 1) {
        var vkws = splitKeywords(vpKw[vk]);
        for (var vkk = 0; vkk < vkws.length; vkk += 1) if (site.keywords.indexOf(vkws[vkk]) === -1 && site.keywords.length < 30) site.keywords.push(vkws[vkk]);
      }
      var vpDoiNode = document.querySelector('.doi a, [class*="doi"] a, a[href*="doi.org/"]');
      if (vpDoiNode) site.doi = cleanDoi(vpDoiNode.textContent || vpDoiNode.getAttribute('href') || '');
    } else if (isBaiduXueshu && !/usercenter|paper\/show/.test(location.href)) {
      // 百度学术检索结果页：仅当页面只有一条论文结果时抓取该条，避免把列表页第一条误存。
      var bsTitles = document.querySelectorAll('h3.t');
      if (bsTitles.length === 1) {
        site.title = line(bsTitles[0].textContent || '');
        site.authors = addAuthorsFromList(qAll('.author_text > span, .author_wr a, .author_text a'));
        site.abstract = cleanAbstract(qTextLong('p.abstract, .abstract'));
        site.journal = qText('.journal_title, .sc_info a');
        var bsYear = qText('.year_wrap .year, .year');
        if (bsYear) site.year = currentYear(bsYear);
      }
    } else if (isBaiduXueshu) {
      site.title = qText('.main-info h3, .paper-title, h1');
      site.authors = addAuthorsFromList(qAll('.author_text > span, .author_wr a, .author_wr [class^="kw_main"] > span'));
      site.abstract = cleanAbstract(qTextLong('p.abstract, .abstract'));
      site.journal = qText('.journal_title, .sc_info a');
      var bsYearDetail = qText('.year_wrap .year, .year');
      if (bsYearDetail) site.year = currentYear(bsYearDetail);
    } else if (isArxiv) {
      // arXiv 页面顶部还有一个分类面包屑 <h1>（Computer Science > ...），必须优先取 h1.title 并去掉 Title: 标签
      var arxivTitleEl = document.querySelector('h1.title.mathjax, h1.title');
      if (!arxivTitleEl) arxivTitleEl = document.querySelector('h1.citation-title, h1');
      if (arxivTitleEl) {
        var arxivTitleClone = arxivTitleEl.cloneNode(true);
        var arxivDesc = arxivTitleClone.querySelector('.descriptor');
        if (arxivDesc && arxivDesc.parentNode) arxivDesc.parentNode.removeChild(arxivDesc);
        site.title = line(arxivTitleClone.textContent);
      }
      site.authors = addAuthorsFromList(qAll('.authors a, div.authors'));
      var absBlock = document.querySelector('blockquote.abstract');
      if (absBlock) site.abstract = cleanAbstract(textOf(absBlock).replace(/^\s*Abstract\s*[:：]?\s*/i, ''));
      var arxivId = (location.pathname.match(/\/(?:abs|pdf)\/([^?#]+?)(?:\.pdf)?$/i) || [])[1] || '';
      if (arxivId) {
        site.journal = 'arXiv';
        site.pdfUrls.push('https://arxiv.org/pdf/' + arxivId + '.pdf');
        if (!site.year) {
          var am = arxivId.match(/(\d{2})(\d{2})\./);
          if (am) {
            var yy = Number(am[1]);
            site.year = String(yy >= 90 ? 1900 + yy : 2000 + yy);
          }
        }
      }
    } else if (isPubmed) {
      site.title = qText('h1.heading-title, h1[data-testid="heading-title"], .article-title, h1');
      site.authors = addAuthorsFromList(qAll('.authors-list a, .authors-list .authors-list-item, .author-list a, span.authors-list-item a, [data-testid="author-list"] a'));
      var pmAbs = document.querySelector('#abstract .abstract-content, div.abstract-content, .abstract-content, .abstract');
      if (pmAbs) site.abstract = cleanAbstract(textOf(pmAbs));
      site.journal = qText('#full-view-journal-trigger, button[data-testid="journal-button"], .journal-actions a, #journal');
      var pmKw = qAll('.keywords strong, .keywords a, [data-testid="keywords"]');
      for (var pk = 0; pk < pmKw.length; pk += 1) {
        var pkws = splitKeywords(pmKw[pk]);
        for (var pkk = 0; pkk < pkws.length; pkk += 1) if (site.keywords.indexOf(pkws[pkk]) === -1 && site.keywords.length < 30) site.keywords.push(pkws[pkk]);
      }
    } else if (isSciencedirect) {
      site.title = qText('h1.title-text, h1[class*="title"], h1');
      site.authors = addAuthorsFromList(qAll('#author-group a, .author-group a, button[class*="author"] span'));
      var sdAbs = document.querySelector('.abstract.author, #abstracts, div.abstract');
      if (sdAbs) site.abstract = cleanAbstract(textOf(sdAbs).replace(/^\s*(Abstract|摘要)\s*/i, ''));
      var sdKw = qAll('.keyword span, div.keywords span, .keyword');
      for (var sk = 0; sk < sdKw.length; sk += 1) {
        var skw = line(sdKw[sk]).replace(/^Keywords?\s*[:：]?\s*/i, '');
        var skws = splitKeywords(skw);
        for (var skk = 0; skk < skws.length; skk += 1) if (site.keywords.indexOf(skws[skk]) === -1 && site.keywords.length < 30) site.keywords.push(skws[skk]);
      }
      var sdPdf = document.querySelector('#pdfLink, a[href*="pdfft"], a[href*="pdf"]');
      if (sdPdf) {
        var sdHref = absUrl(sdPdf.getAttribute('href'));
        if (sdHref) addPdfUrl(sdHref);
      }
    } else if (isScholarGoogle) {
      // Google Scholar 的单条引用详情页；检索结果页不自动抓取，避免误存列表页。
      if (/view_op=view_citation/.test(location.href)) {
        site.title = qText('#gsc_vcd_title, .gs_rt, h1, h3');
        site.authors = addAuthorsFromList(qAll('#gsc_vcd_table .gsc_vcd_value a, .gsc_authors a, .gs_a a'));
        var gsAbs = document.querySelector('#gsc_vcd_value_1, .gsc_vcd_value, #gsc_vcd_table');
        if (gsAbs) site.abstract = cleanAbstract(textOf(gsAbs));
      }
    }
    // 通用 PDF 选择器（出版社站点）
    if (!isCnki && !isWanfang) {
      var genericPdfNodes = document.querySelectorAll(
        'a#pdfLink, a[href*="/content/pdf/"], a[href*="pdfdirect"], a[href*="api/pdf"], a[href*="/pdf/"], a[class*="pdf-download"], a[class*="pdfDownload"], a[data-testid*="pdf"]'
      );
      for (var gp = 0; gp < genericPdfNodes.length; gp += 1) {
        addPdfUrl(genericPdfNodes[gp].getAttribute('href'));
      }
    }

    /* ---------- 通用 meta / DOM 兜底 ---------- */
    var docTitle = line(document.title)
      .replace(/\s*[-_|–—]\s*(中国知网|知网|万方数据|万方|维普网|维普|百度学术|PubMed|PMC|ScienceDirect|SpringerLink|Springer|Wiley Online Library|Wiley|IEEE Xplore|ACM Digital Library|Taylor & Francis|Nature|Science|JSTOR|Google Scholar|arXiv|PubScholar).*$/i, '')
      .trim();
    var metaTitle = meta(
      'citation_title', 'dc.title', 'dcterms.title', 'og:title', 'twitter:title', 'prism.title', 'title'
    );
    var metaAuthors = [];
    var authorMetaValues = metaAll(
      'citation_author', 'citation_authors', 'dc.creator', 'dc.contributor', 'dcterms.creator',
      'article:author', 'author', 'prism.creator', 'twitter:creator'
    );
    for (var am = 0; am < authorMetaValues.length; am += 1) {
      var amRaw = authorMetaValues[am];
      var amParts = /;|、/.test(amRaw) ? amRaw.split(/[;；、]+/) : [amRaw];
      for (var amp = 0; amp < amParts.length; amp += 1) {
        var amName = normalizeAuthor(amParts[amp]);
        if (amName && validAuthor(amName) && metaAuthors.indexOf(amName) === -1) metaAuthors.push(amName);
      }
    }
    // citation_author 常为 "Last, First"（单个作者含逗号，不应按逗号拆）
    if (metaAuthors.length === 0 && authorMetaValues.length > 0 && /,/.test(authorMetaValues[0])) {
      metaAuthors = authorMetaValues.map(normalizeAuthor).filter(validAuthor);
    }
    var metaDate = meta(
      'citation_publication_date', 'citation_date', 'citation_year', 'dc.date', 'dcterms.issued',
      'prism.coverDate', 'prism.publicationDate', 'article:published_time', 'date', 'pubdate'
    );
    var metaJournal = meta(
      'citation_journal_title', 'citation_conference_title', 'citation_book_title', 'citation_inbook_title',
      'prism.publicationName', 'dc.source', 'dcterms.ispartof', 'journal_title'
    );
    var metaPublisher = meta('citation_publisher', 'dc.publisher', 'dcterms.publisher', 'publisher');
    var metaDoi = cleanDoi(meta(
      'citation_doi', 'dc.identifier', 'dcterms.identifier', 'prism.doi', 'doi', 'dc.identifier.doi',
      'citation_identifier', 'identifier'
    ));
    if (!metaDoi) {
      var identVals = metaAll('dc.identifier', 'dcterms.identifier', 'citation_identifier');
      for (var idv = 0; idv < identVals.length && !metaDoi; idv += 1) {
        var cdv = cleanDoi(identVals[idv]);
        if (cdv) metaDoi = cdv;
      }
    }
    var metaIssn = getIssn(meta(
      'citation_issn', 'prism.issn', 'prism.eIssn', 'prism.eissn', 'dc.identifier.issn', 'issn'
    ));
    var metaVolume = meta('citation_volume', 'prism.volume', 'volume');
    var metaIssue = meta('citation_issue', 'prism.number', 'prism.issue', 'issue');
    var metaFirstPage = meta('citation_firstpage', 'prism.startingPage', 'citation_startpage', 'firstpage');
    var metaLastPage = meta('citation_lastpage', 'prism.endingPage', 'citation_endpage', 'lastpage');
    var metaPages = metaFirstPage && metaLastPage ? metaFirstPage + '-' + metaLastPage : (metaFirstPage || meta('citation_pages', 'pages'));
    var metaAbstract = cleanAbstract(meta(
      'citation_abstract', 'dc.description', 'dcterms.abstract', 'dcterms.description', 'prism.abstract', 'abstract', 'description', 'og:description'
    ));
    var metaKeywords = [];
    var kwMetaValues = metaAll('citation_keywords', 'keywords', 'dc.subject', 'dcterms.subject', 'prism.keywords');
    for (var km = 0; km < kwMetaValues.length; km += 1) {
      var kmList = splitKeywords(kwMetaValues[km]);
      for (var kmi = 0; kmi < kmList.length; kmi += 1) {
        if (metaKeywords.indexOf(kmList[kmi]) === -1 && metaKeywords.length < 30) metaKeywords.push(kmList[kmi]);
      }
    }

    var domTitle = qText('h1.article-title, h1.articleTitle, .article-title, .articleTitle, .paper-title, .paperTitle, article h1, main h1, h1');
    var domAuthors = [];
    var domAuthorNodes = qAll(
      '.article-authors a, .authors a, .author-list a, .authorList a, .author-name, .article-author a, [rel="author"], .authors .name, .author .name, .byline .author'
    );
    for (var da = 0; da < domAuthorNodes.length; da += 1) {
      var daName = normalizeAuthor(domAuthorNodes[da]);
      if (daName && validAuthor(daName) && domAuthors.indexOf(daName) === -1) domAuthors.push(daName);
    }
    var domJournal = qText('.journal-title, .journalTitle, .publication-title, .publicationTitle, .article-journal, [property="isPartOf"]');
    var domAbstract = '';
    var absCandidates = ['#abstract', '.abstract', '.article-abstract', '.article__abstract', '.abstract-content', '.abstract-text', 'section[aria-label="Abstract"]', 'div[class*="abstract"]'];
    for (var ab = 0; ab < absCandidates.length; ab += 1) {
      var absEl = document.querySelector(absCandidates[ab]);
      if (!absEl) continue;
      var absText = cleanAbstract(textOf(absEl));
      if (absText.length >= 40 && absText.length <= 12000) { domAbstract = absText; break; }
    }
    var domKeywords = [];
    var domKwNodes = qAll('[class*="keyword"] a, [class*="keywords"] a, a[rel="tag"]');
    for (var dk = 0; dk < domKwNodes.length; dk += 1) {
      var dkList = splitKeywords(domKwNodes[dk]);
      for (var dki = 0; dki < dkList.length; dki += 1) {
        if (domKeywords.indexOf(dkList[dki]) === -1 && domKeywords.length < 30) domKeywords.push(dkList[dki]);
      }
    }
    var domYear = '';
    var timeEl = document.querySelector('time[datetime], .pub-date, .publication-date, .article-date, .citation-year');
    if (timeEl) domYear = currentYear(timeEl.getAttribute('datetime') || timeEl.textContent || '');
    if (!domYear) {
      var pubText = qText('.pub-info, .article-info, .citation-info, .publication-info');
      if (pubText) domYear = currentYear(pubText);
    }

    var bodyDoi = '';
    if (!metaDoi && !(site.doi || '')) {
      try {
        var bodyTextSample = String(document.body && document.body.innerText || '').slice(0, 40000);
        var doiMatch = bodyTextSample.match(/(?:DOI|doi)\s*[:：]?\s*(10\.\d{4,9}\/[^\s"'<>，。；;]+)/);
        if (doiMatch) bodyDoi = cleanDoi(doiMatch[1]);
        if (!bodyDoi) {
          var bareDoi = bodyTextSample.match(/10\.\d{4,9}\/[^\s"'<>，。；;]+/);
          if (bareDoi) bodyDoi = cleanDoi(bareDoi[0]);
        }
      } catch (e) { /* ignore */ }
    }

    /* ---------- 合并（站点 DOM 优先，其次 meta，其次 JSON-LD，最后通用 DOM） ---------- */
    function pick() {
      for (var i = 0; i < arguments.length; i += 1) {
        var v = arguments[i];
        if (typeof v === 'string' && v.trim()) return v.trim();
      }
      return '';
    }
    function pickList() {
      for (var i = 0; i < arguments.length; i += 1) {
        var v = arguments[i];
        if (Object.prototype.toString.call(v) === '[object Array]' && v.length > 0) return v;
      }
      return [];
    }
    var title = pick(site.title, metaTitle, ld.title, domTitle, docTitle).slice(0, 500);
    var authors = pickList(site.authors, metaAuthors, ld.authors, domAuthors).slice(0, 60);
    var year = currentYear(pick(site.year, metaDate, ld.year, domYear));
    var journal = pick(site.journal, metaJournal, ld.journal, domJournal).slice(0, 300);
    var publisher = pick(metaPublisher, ld.publisher).slice(0, 200);
    var doi = cleanDoi(pick(site.doi, metaDoi, ld.doi, bodyDoi));
    var issn = getIssn(pick(site.issn, metaIssn, ld.issn));
    var volume = pick(site.volume, metaVolume, ld.volume).slice(0, 60);
    var issue = pick(site.issue, metaIssue, ld.issue).slice(0, 60);
    var pages = pick(site.pages, metaPages, ld.pages).slice(0, 80);
    var abstractText = cleanAbstract(pick(site.abstract, metaAbstract, ld.abstract, domAbstract));
    var keywords = [];
    var kwSources = [site.keywords, metaKeywords, ld.keywords, domKeywords];
    for (var ks = 0; ks < kwSources.length; ks += 1) {
      var list = kwSources[ks] || [];
      for (var kj = 0; kj < list.length; kj += 1) {
        var kw = line(list[kj]);
        if (!kw || kw.length > 60) continue;
        if (keywords.indexOf(kw) === -1 && keywords.length < 30) keywords.push(kw);
      }
    }
    for (var lk = 0; lk < keywords.length; lk += 1) keywords[lk] = keywords[lk].replace(/^#+/, '');

    var itemType = pick(
      site.itemType,
      ld.itemType,
      meta('citation_dissertation_institution') ? 'thesis' : '',
      meta('citation_conference_title') ? 'conferencePaper' : '',
      meta('citation_inbook_title') ? 'bookChapter' : '',
      (meta('citation_book_title') && !meta('citation_journal_title')) ? 'book' : '',
      (meta('citation_journal_title') || metaJournal) ? 'journalArticle' : '',
      journal ? 'journalArticle' : '',
      'other'
    );
    if (itemType !== 'journalArticle' && itemType !== 'conferencePaper' && itemType !== 'thesis' && itemType !== 'book' && itemType !== 'bookChapter') {
      itemType = 'other';
    }

    return {
      url: url,
      host: host,
      title: title,
      authors: authors,
      year: year,
      journal: journal,
      publisher: publisher,
      doi: doi,
      issn: issn,
      volume: volume,
      issue: issue,
      pages: pages,
      abstract: abstractText,
      keywords: keywords,
      pdfUrls: pdfUrls.slice(0, 8),
      itemType: itemType,
      siteName: siteName
    };
  })()`
}
