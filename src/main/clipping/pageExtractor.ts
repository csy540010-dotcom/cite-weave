/**
 * 内置浏览器页面抓取脚本。
 *
 * 只读取当前页面 DOM 中用户已能看到的标题、正文、选区、标签与图片地址；
 * 不读取 Cookie、不调用站点私有接口、不做批量遍历。脚本以字符串形式注入
 * 通用浏览器 WebContentsView，执行后返回纯数据对象。
 *
 * - buildPageExtractorScript：文章抓取（小红书式图文帖子 / 普通网页正文与图片）
 * - buildLiteratureExtractorScript：文献抓取（Zotero 风格题录：中英文站点 meta/JSON-LD/DOM）
 */

export type RawPageVideo = {
  url: string
  durationSec?: number
  width?: number
  height?: number
  posterUrl?: string
}

export type RawPageSubtitle = {
  language: string
  url: string
}

export type RawPageCapture = {
  url: string
  title: string
  site: 'xiaohongshu' | 'web'
  author: string
  publishedAt: string
  description: string
  text: string
  selection: string
  tags: string[]
  images: string[]
  videos?: RawPageVideo[]
  subtitles?: RawPageSubtitle[]
}

export function buildPageExtractorScript(maxImages: number): string {
  const limit = Math.max(1, Math.min(60, Math.round(Number(maxImages) || 30)))
  return String.raw`(function () {
    var MAX = ${limit};
    function clean(value) {
      return String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
    }
    function textOf(el) {
      if (!el) return '';
      return String(el.innerText || el.textContent || '')
        .replace(/\r/g, '')
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
    }
    function meta(selector) {
      var el = document.querySelector(selector);
      return el ? clean(el.getAttribute('content') || '') : '';
    }
    // 克隆节点是脱离文档的，innerText 会退化成 textContent，丢掉块级换行与列表分行。
    // 公众号正文按 DOM 块级结构还原：段落/标题/引用之间保留空行，列表项逐行输出。
    function blockTextOf(root) {
      if (!root) return '';
      var out = '';
      function walk(node) {
        if (node.nodeType === 3) {
          out += String(node.nodeValue || '').replace(/\s+/g, ' ');
          return;
        }
        if (node.nodeType !== 1) return;
        var tag = node.tagName.toLowerCase();
        if (tag === 'br') { out += '\n'; return; }
        var isItem = tag === 'li' || tag === 'tr';
        var isBlock = isItem || /^(p|div|section|article|blockquote|h[1-6]|pre|figure|figcaption|table|ul|ol)$/.test(tag);
        if (isItem) {
          if (out && !/\n$/.test(out)) out += '\n';
        } else if (isBlock) {
          out += '\n\n';
        }
        for (var i = 0; i < node.childNodes.length; i += 1) walk(node.childNodes[i]);
        if (isItem) out += '\n';
        else if (isBlock) out += '\n\n';
      }
      walk(root);
      return String(out)
        .replace(/\r/g, '')
        .replace(/[ \t]+\n/g, '\n')
        .replace(/^[ \t]+/gm, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
    }
    var host = location.hostname || '';
    // 公众号：尽量保留原文排版，只做必要清理，不改写段落结构。
    var isWechatHost = /(^|\.)mp\.weixin\.qq\.com$/i.test(host);
    var isXhsHost = /(^|\.)xiaohongshu\.com$/i.test(host) || /(^|\.)xhslink\.com$/i.test(host);
    // 兼容小红书笔记弹层 DOM（即使页面通过镜像域名打开）；需同时具备笔记结构特征。
    var isXhsDom = false;
    try {
      isXhsDom = Boolean(document.querySelector('#detail-title, #detail-desc, .note-detail-mask .note-container, .note-container .note-content'));
    } catch (e) { isXhsDom = false; }
    var isXhs = isXhsHost || isXhsDom;
    var url = location.href;
    var title = '';
    var author = '';
    var publishedAt = '';
    var description = '';
    var text = '';
    var tags = [];
    var images = [];
    var videos = [];
    var subtitles = [];
    var seen = {};
    function pushImage(raw) {
      var src = String(raw || '').trim();
      if (!src) return;
      if (src.indexOf('//') === 0) src = location.protocol + src;
      if (!/^https?:\/\//i.test(src) && src.indexOf('data:image/') !== 0) {
        // 相对地址（如背景图 url('/img.png')）按当前页面地址解析为绝对地址
        try {
          src = new URL(src, location.href).href;
        } catch (e) { return; }
      }
      if (!/^https?:\/\//i.test(src) && src.indexOf('data:image/') !== 0) return;
      if (src.indexOf('data:') === 0 && src.length < 200) return;
      // 平台 UI 静态资源（播放按钮/装饰图标等）不是内容配图
      if (/picasso-static|fe-platform/i.test(src)) return;
      src = src.split('#')[0];
      var key = src.split('!')[0].split('@')[0];
      if (seen[key]) return;
      seen[key] = true;
      images.push(src);
    }
    function bgImages(el) {
      if (!el || !el.getAttribute) return;
      var style = el.getAttribute('style');
      if (!style) return;
      var matches = style.match(/url\((['"]?)([^)'"]+)\1\)/gi) || [];
      for (var i = 0; i < matches.length; i += 1) {
        var inner = matches[i]
          .replace(/^url\(/i, '')
          .replace(/\)$/, '')
          .replace(/^['"]|['"]$/g, '');
        pushImage(inner);
      }
    }
    // 取页面真实图片地址：懒加载站点（公众号/小红书/新闻站）常把占位图放在 src / currentSrc
    // （例如公众号是 data:image/svg+xml 占位），真实地址在 data-src 等属性里。
    // 因此先收集懒加载属性与 srcset，真实 http(s) 地址优先于 currentSrc / src 返回；
    // 只有找不到任何真实地址时才退回 data: 兜底。
    function imgSrcOf(img) {
      if (!img || !img.getAttribute) return '';
      var raw = [];
      var attrs = ['data-src', 'data-original', 'data-lazy-src', 'data-actualsrc', 'data-original-src', 'data-url', 'data-echo', 'data-img'];
      for (var ai = 0; ai < attrs.length; ai += 1) {
        var av = img.getAttribute(attrs[ai]);
        if (av) raw.push(String(av).trim());
      }
      var srcset = img.getAttribute('srcset') || img.getAttribute('data-srcset') || '';
      if (srcset) {
        var firstSet = srcset.split(',')[0].trim().split(/\s+/)[0];
        if (firstSet) raw.push(firstSet);
      }
      var pic = img.parentNode;
      if (pic && pic.tagName && String(pic.tagName).toLowerCase() === 'picture') {
        var sourceEl = pic.querySelector('source[srcset], source[data-srcset]');
        if (sourceEl) {
          var sset = sourceEl.getAttribute('srcset') || sourceEl.getAttribute('data-srcset') || '';
          var fs = sset.split(',')[0].trim().split(/\s+/)[0];
          if (fs) raw.push(fs);
        }
      }
      if (img.currentSrc) raw.push(img.currentSrc);
      if (img.src) raw.push(img.src);
      var fallback = '';
      for (var ri = 0; ri < raw.length; ri += 1) {
        var cand = String(raw[ri] || '').trim();
        if (!cand) continue;
        if (cand.indexOf('blob:') === 0 || cand.indexOf('about:') === 0 || cand.indexOf('javascript:') === 0) continue;
        if (cand.indexOf('data:') === 0) {
          // 短 data: 是图标；长 data: 可能是真实内嵌图，仅作最后兜底，不能盖过 data-src 的真实地址
          if (cand.length >= 200 && !fallback) fallback = cand;
          continue;
        }
        return cand;
      }
      return fallback;
    }
    function addTag(raw) {
      var t = clean(raw).replace(/^#+/, '').replace(/\[话题\]#?$/, '').replace(/#$/, '').trim();
      if (!t || t.length > 40) return;
      for (var i = 0; i < tags.length; i += 1) {
        if (tags[i].toLowerCase() === t.toLowerCase()) return;
      }
      tags.push(t);
    }
    // 小红书笔记页把笔记数据放在 window.__INITIAL_STATE__（Vue 响应式包装）。
    // 视频流地址与字幕（srt）只存在这里：页面里的 <video> 多数是 blob 流，拿不到可下载地址。
    function xhsUnwrap(value) {
      if (value && typeof value === 'object') {
        if ('_rawValue' in value) return value._rawValue;
        if ('_value' in value) return value._value;
      }
      return value;
    }
    function xhsStateNote() {
      try {
        var st = window.__INITIAL_STATE__;
        if (!st) return null;
        var noteRoot = xhsUnwrap(st.note) || {};
        var map = xhsUnwrap(noteRoot.noteDetailMap) || {};
        var noteId = '';
        var m = String(location.pathname || '').match(/\/explore\/([0-9a-zA-Z]+)/);
        if (m) noteId = m[1];
        if (!noteId) {
          var q = String(location.search || '').match(/[?&]noteId=([^&]+)/);
          if (q) noteId = decodeURIComponent(q[1]);
        }
        if (noteId && map[noteId]) {
          var entry = xhsUnwrap(map[noteId]);
          var note = xhsUnwrap(entry && entry.note);
          if (note && note.noteId) return note;
        }
        for (var key in map) {
          if (!Object.prototype.hasOwnProperty.call(map, key)) continue;
          var item = xhsUnwrap(map[key]);
          var candidate = xhsUnwrap(item && item.note);
          if (candidate && (candidate.video || (candidate.noteId && candidate.noteId === noteId))) return candidate;
        }
      } catch (e) {}
      return null;
    }
    function xhsVideoInfo(note) {
      var info = { url: '', durationSec: 0, width: 0, height: 0, subtitles: [] };
      if (!note || !note.video) return info;
      var v = note.video;
      var mediaV2 = v.mediaV2;
      if (typeof mediaV2 === 'string' && mediaV2) {
        try {
          var mv = JSON.parse(mediaV2);
          var stream = (mv && mv.stream) || {};
          var groups = [stream.h264 || [], stream.h265 || [], stream.av1 || [], stream.h266 || []];
          var pick = null;
          var defaultPick = null;
          for (var gi = 0; gi < groups.length && !defaultPick; gi += 1) {
            var list = groups[gi];
            for (var si = 0; si < list.length; si += 1) {
              var item = list[si];
              if (!item) continue;
              var candidateUrl = item.master_url || item.masterUrl || item.url || '';
              if (!candidateUrl) continue;
              if (!pick) pick = item;
              if (item.default_stream === 1) { defaultPick = item; break; }
            }
          }
          pick = defaultPick || pick;
          if (pick) {
            info.url = pick.master_url || pick.masterUrl || pick.url || '';
            info.durationSec = Math.round((Number(pick.duration) || 0) / 1000);
            info.width = Number(pick.width) || 0;
            info.height = Number(pick.height) || 0;
          }
          var subs = (mv && mv.video && mv.video.subtitles) || mv.subtitles || {};
          for (var lang in subs) {
            if (!Object.prototype.hasOwnProperty.call(subs, lang)) continue;
            var arr = subs[lang] || [];
            for (var ai = 0; ai < arr.length; ai += 1) {
              var sub = arr[ai];
              if (sub && sub.url) {
                info.subtitles.push({ language: String(lang || ''), url: String(sub.url) });
                break;
              }
            }
          }
        } catch (e) {}
      }
      if (!info.url && v.media && v.media.stream) {
        var st = v.media.stream;
        var streams = st.h264 && st.h264.length ? st.h264 : (st.h265 || []);
        for (var k = 0; k < streams.length; k += 1) {
          var s = streams[k] || {};
          var direct = s.masterUrl || s.master_url || s.url || '';
          if (direct) { info.url = direct; break; }
        }
      }
      return info;
    }
    // 小红书笔记的全部配图在初始状态 note.imageList 中（DOM 轮播只渲染当前一张，其余懒加载甚至未挂载）。
    function xhsNoteImages(note) {
      var out = [];
      if (!note) return out;
      var list = xhsUnwrap(note.imageList) || [];
      for (var i = 0; i < list.length; i += 1) {
        var item = xhsUnwrap(list[i]) || {};
        var u = item.urlDefault || item.url || item.urlPre || '';
        if (!u) {
          var infos = xhsUnwrap(item.infoList) || [];
          for (var j = 0; j < infos.length; j += 1) {
            var inf = xhsUnwrap(infos[j]) || {};
            if (inf.url) { u = inf.url; break; }
          }
        }
        if (u) out.push(String(u));
      }
      return out;
    }
    if (isXhs) {
      var titleEl = document.querySelector('#detail-title, .note-content .title, .note-detail-mask .title, .note-container .title, .note-detail .title');
      title = clean(titleEl && titleEl.textContent)
        || meta('meta[property="og:title"]')
        || meta('meta[name="twitter:title"]')
        || clean(document.title.replace(/ - 小红书.*$/, ''));
      var descEl = document.querySelector('#detail-desc, .note-content .desc, .note-text, .note-content .content, .note-container .desc, .note-detail .desc');
      description = textOf(descEl) || meta('meta[name="description"]') || meta('meta[property="og:description"]');
      text = description;
      var authorEl = document.querySelector('.author-container .username, .author-wrapper .name, .note-content .author .name, .author .username, .username');
      author = clean(authorEl && authorEl.textContent) || meta('meta[name="author"]');
      var dateEl = document.querySelector('.note-content .date, .bottom-container .date, .note-container .date, time');
      publishedAt = clean(dateEl && (dateEl.getAttribute('datetime') || dateEl.textContent));
      var scope = document.querySelector('.note-detail-mask, .note-container, .note-detail') || document;
      var tagEls = scope.querySelectorAll('.note-content a[href*="search_result"], .note-content a[href*="topic"], .note-content-tag, .tag-item, a.topic');
      for (var ti = 0; ti < tagEls.length; ti += 1) addTag(tagEls[ti].textContent);
      var rawText = (text || '') + ' ' + (title || '') + ' ' + (description || '');
      var hashMatches = rawText.match(/#([^\s#\[\]【】]{1,40})/g) || [];
      for (var hi = 0; hi < hashMatches.length; hi += 1) addTag(hashMatches[hi]);
      var kwMetaX = meta('meta[name="keywords"]');
      if (kwMetaX) {
        var kwPartsX = kwMetaX.split(/[,，;；]/);
        for (var ki = 0; ki < kwPartsX.length; ki += 1) addTag(kwPartsX[ki]);
      }
      var collectImg = function (img) {
        if (!img) return;
        var cls = String(img.className || '') + ' ' + String(img.id || '');
        if (img.closest && img.closest('.avatar, .author, .author-container, .interaction-container')) return;
        if (/avatar|emoji|icon|logo/i.test(cls)) return;
        var w = img.naturalWidth || img.width || 0;
        var h = img.naturalHeight || img.height || 0;
        if (w > 0 && h > 0 && (w < 100 || h < 100)) return;
        var src = imgSrcOf(img);
        // 站点 UI 静态资源（播放按钮/装饰贴纸等）不是笔记配图
        if (!src || /picasso-static|fe-platform/i.test(src)) return;
        pushImage(src);
      };
      var imgEls = scope.querySelectorAll('.note-slider img, .swiper-slide img, .media-container img, .img-container img, .note-container img, img[src*="xhscdn"], img[data-src*="xhscdn"], img[class*="slider"], img[class*="image"]');
      for (var ii = 0; ii < imgEls.length; ii += 1) collectImg(imgEls[ii]);
      var containers = scope.querySelectorAll('.note-container, .media-container, .swiper, .note-slider, .note-detail-mask, [style*="background-image"]');
      for (var ci = 0; ci < containers.length; ci += 1) {
        var imgsIn = containers[ci].querySelectorAll('img');
        for (var cj = 0; cj < imgsIn.length; cj += 1) collectImg(imgsIn[cj]);
        bgImages(containers[ci]);
      }
      if (scope !== document) {
        var scopeImgs = scope.querySelectorAll('img');
        for (var si = 0; si < scopeImgs.length; si += 1) collectImg(scopeImgs[si]);
      }
      var slides = scope.querySelectorAll('.swiper-slide, .note-slider, .media-container [style*="background-image"]');
      for (var bi = 0; bi < slides.length; bi += 1) bgImages(slides[bi]);
      var ogImgX = meta('meta[property="og:image"]');
      if (ogImgX && images.length === 0) pushImage(ogImgX);

      // 视频笔记：读取页面初始状态中的视频流与字幕；DOM 中的 <video> 只有 blob 流时兜底忽略。
      var noteData = xhsStateNote();
      if (noteData) {
        // 收齐笔记全部配图（含轮播里没渲染出来的与视频封面），避免只抓到当前可见的一张或 0 张。
        var stateImgs = xhsNoteImages(noteData);
        for (var xi = 0; xi < stateImgs.length; xi += 1) pushImage(stateImgs[xi]);
        if (!title && noteData.title) title = clean(noteData.title);
        if (!text && noteData.desc) text = clean(String(noteData.desc).replace(/\[话题\]#?/g, ' '));
        if (!description && noteData.desc) description = clean(String(noteData.desc).replace(/\[话题\]#?/g, ' '));
        if (!author && noteData.user && noteData.user.nickname) author = clean(noteData.user.nickname);
        if (noteData.video) {
          var vinfo = xhsVideoInfo(noteData);
          if (vinfo.url) {
            var videoUrl = vinfo.url.indexOf('//') === 0 ? 'https:' + vinfo.url : vinfo.url.replace(/^http:\/\//i, 'https://');
            var posterUrl = meta('meta[property="og:image"]') || meta('meta[name="twitter:image"]') || '';
            if (!posterUrl && noteData.imageList && noteData.imageList.length) {
              posterUrl = noteData.imageList[0].urlDefault || noteData.imageList[0].urlPre || '';
            }
            if (posterUrl.indexOf('//') === 0) posterUrl = 'https:' + posterUrl;
            if (posterUrl) pushImage(posterUrl);
            videos.push({
              url: videoUrl,
              durationSec: vinfo.durationSec || 0,
              width: vinfo.width || 0,
              height: vinfo.height || 0,
              posterUrl: posterUrl
            });
            for (var vsi = 0; vsi < vinfo.subtitles.length; vsi += 1) {
              var subUrl = vinfo.subtitles[vsi].url;
              if (subUrl.indexOf('//') === 0) subUrl = 'https:' + subUrl;
              subtitles.push({ language: vinfo.subtitles[vsi].language, url: subUrl });
            }
          }
        }
      }
      if (videos.length === 0) {
        var videoEls = document.querySelectorAll('video');
        for (var vi = 0; vi < videoEls.length; vi += 1) {
          var vEl = videoEls[vi];
          var vsrc = vEl.currentSrc || vEl.src || '';
          if (!vsrc) {
            var srcEl = vEl.querySelector('source');
            if (srcEl) vsrc = srcEl.getAttribute('src') || '';
          }
          if (/^https?:\/\//i.test(vsrc)) {
            videos.push({
              url: vsrc,
              posterUrl: vEl.getAttribute('poster') || meta('meta[property="og:image"]') || ''
            });
            break;
          }
        }
      }
    } else {
      var heading = document.querySelector('article h1, main h1, h1');
      title = clean(heading && heading.textContent)
        || meta('meta[property="og:title"]')
        || meta('meta[name="twitter:title"]')
        || clean(document.title);
      var authorMeta = meta('meta[name="author"]') || meta('meta[property="article:author"]');
      var authorElG = document.querySelector('[rel="author"], .article-author, .post-author, .author-name, .byline .author');
      author = authorMeta || clean(authorElG && authorElG.textContent);
      publishedAt = meta('meta[property="article:published_time"]')
        || meta('meta[name="pubdate"]')
        || meta('meta[name="date"]')
        || '';
      if (!publishedAt) {
        var timeEl = document.querySelector('article time[datetime], main time[datetime], time[datetime]');
        publishedAt = clean(timeEl && (timeEl.getAttribute('datetime') || timeEl.textContent));
      }
      description = meta('meta[name="description"]') || meta('meta[property="og:description"]') || '';
      var kwMetaG = meta('meta[name="keywords"]');
      if (kwMetaG) {
        var kwPartsG = kwMetaG.split(/[,，;；]/);
        for (var kg = 0; kg < kwPartsG.length; kg += 1) addTag(kwPartsG[kg]);
      }
      var tagAnchors = document.querySelectorAll('.tags a, .tag-list a, .post-tags a, a[rel="tag"]');
      for (var ta = 0; ta < tagAnchors.length; ta += 1) addTag(tagAnchors[ta].textContent);
      var candidates = [
        'article',
        'main article',
        '[role="main"] article',
        '.article-content',
        '.article-body',
        '.post-content',
        '.entry-content',
        '.rich_media_content',
        '#content',
        '.content',
        'main'
      ];
      var root = null;
      // 公众号用专属容器，避免把相关推荐/评论区当成正文。
      if (isWechatHost) {
        var wxRoot = document.querySelector('#js_content, .rich_media_content');
        if (wxRoot && textOf(wxRoot).length > 60) root = wxRoot;
      }
      if (!root) {
        for (var c = 0; c < candidates.length; c += 1) {
          var el = document.querySelector(candidates[c]);
          if (el && clean(el.innerText || el.textContent).length > 120) { root = el; break; }
        }
      }
      if (!root) root = document.body;
      if (isWechatHost && root) {
        // 公众号正文原样提取：保留段落、空行、引用与小标题，仅去掉脚本/样式/互动区。
        var wxClone = root.cloneNode(true);
        wxClone.querySelectorAll('script, style, noscript, iframe, svg, canvas, form, button, .comment, .comments, .reward, .related, .recommend, #js_cmt_area').forEach(function (node) { node.remove(); });
        text = blockTextOf(wxClone);
        var wxImgs = root.querySelectorAll('img');
        for (var wi = 0; wi < wxImgs.length; wi += 1) {
          var imgW = wxImgs[wi];
          var clsW = String(imgW.className || '') + ' ' + String(imgW.id || '');
          if (/avatar|icon|logo|emoji|qrcode/i.test(clsW)) continue;
          // 太小的装饰条/小图标不是文章配图（公众号正文配图通常占满正文宽度）。
          var wW = imgW.width || imgW.naturalWidth || 0;
          var hW = imgW.height || imgW.naturalHeight || 0;
          if (wW > 0 && hW > 0 && (wW < 100 || hW < 60)) continue;
          var srcW = imgSrcOf(imgW);
          if (!srcW) continue;
          pushImage(srcW);
        }
        var wxBgs = root.querySelectorAll('[style*="background-image"]');
        for (var wb = 0; wb < wxBgs.length; wb += 1) bgImages(wxBgs[wb]);
      }
      if (!isWechatHost) {
        var clone = root.cloneNode(true);
        var removeSel = 'script, style, noscript, iframe, svg, canvas, nav, header, footer, aside, form, button, .comment, .comments, .share, .advertisement, .ad, .related, .recommend';
        clone.querySelectorAll(removeSel).forEach(function (node) { node.remove(); });
        var blocks = [];
        var blockEls = clone.querySelectorAll('h1, h2, h3, h4, p, li, blockquote, pre');
        for (var b = 0; b < blockEls.length; b += 1) {
          var bt = clean(blockEls[b].textContent);
          if (bt && bt.length > 1) blocks.push(bt);
        }
        text = blocks.join('\n');
        if (text.length < 60) text = textOf(clone);
        var imgNodesG = root.querySelectorAll('img');
        for (var gi = 0; gi < imgNodesG.length; gi += 1) {
          var imgG = imgNodesG[gi];
          var clsG = String(imgG.className || '') + ' ' + String(imgG.id || '');
          if (/avatar|icon|logo|emoji|qrcode/i.test(clsG)) continue;
          var wG = imgG.naturalWidth || imgG.width || 0;
          var hG = imgG.naturalHeight || imgG.height || 0;
          if (wG > 0 && hG > 0 && (wG < 150 || hG < 150)) continue;
          var srcG = imgSrcOf(imgG);
          if (!srcG) continue;
          pushImage(srcG);
        }
        var bgsG = root.querySelectorAll('[style*="background-image"]');
        for (var bgi = 0; bgi < bgsG.length; bgi += 1) bgImages(bgsG[bgi]);
        var ogImgG = meta('meta[property="og:image"]') || meta('meta[name="twitter:image"]');
        if (ogImgG) pushImage(ogImgG);
      }
    }
    var selection = '';
    try {
      selection = clean(window.getSelection ? String(window.getSelection().toString() || '') : '');
    } catch (e) { selection = ''; }
    if (!text) text = selection || description || '';
    text = text.replace(/\n{3,}/g, '\n\n').trim().slice(0, 40000);
    description = description.slice(0, 1000);
    tags = tags.slice(0, 30);
    images = images.slice(0, MAX);
    return {
      url: url,
      title: title.slice(0, 300),
      site: isXhs ? 'xiaohongshu' : 'web',
      author: author.slice(0, 120),
      publishedAt: publishedAt.slice(0, 60),
      description: description,
      text: text,
      selection: selection,
      tags: tags,
      images: images,
      videos: videos,
      subtitles: subtitles
    };
  })()`
}
