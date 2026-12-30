#!/usr/bin/env python3
"""pdf2zh-next CLITranslator 适配器：优先 Google（公开免登录端点 + 公开流传的 tk 参数，非官方接口），失败回退 Bing，再回退 MyMemory。"""
import hashlib
import http.cookiejar
import json
import os
import re
import sys
import tempfile
import time
import urllib.parse
import urllib.request

MAX_CHARS = 480
CACHE_PATH = os.path.join(tempfile.gettempdir(), 'citeweave-pdf2zh-translation-cache.json')
B = 406644
B1 = 3293161072


def load_cache() -> dict:
    try:
        with open(CACHE_PATH, 'r', encoding='utf-8') as handle:
            return json.load(handle)
    except Exception:  # noqa: BLE001
        return {}


def save_cache(cache: dict) -> None:
    try:
        tmp = CACHE_PATH + '.tmp'
        with open(tmp, 'w', encoding='utf-8') as handle:
            json.dump(cache, handle, ensure_ascii=False)
        os.replace(tmp, CACHE_PATH)
    except Exception:  # noqa: BLE001
        pass

CACHE = load_cache()


def rl(a: int, chars: str) -> int:
    for c in range(0, len(chars) - 2, 3):
        raw = chars[c + 2]
        d = ord(raw) - 87 if raw >= 'a' else int(raw)
        shifted = (a >> d) if chars[c + 1] == '+' else (a << d)
        if chars[c] == '+':
            a = (a + shifted) & 0xFFFFFFFF
        else:
            # JS 的位运算会截断为 32 位；Python 整数是无限精度，必须手动 mask，
            # 否则 tk 签名会随文本变长而失真，Google 端点直接拒绝请求。
            a = (a ^ shifted) & 0xFFFFFFFF
    return a


def utf8_bytes(text: str) -> list:
    out = []
    index = 0
    while index < len(text):
        code = ord(text[index])
        if code < 128:
            out.append(code)
        elif code < 2048:
            out += [(code >> 6) | 192, (code & 63) | 128]
        elif code >= 0x10000:
            # Python 字符串是 Unicode 码点；emoji 等字符直接编码为 4 字节 UTF-8。
            out += [
                (code >> 18) | 240,
                ((code >> 12) & 63) | 128,
                ((code >> 6) & 63) | 128,
                (code & 63) | 128,
            ]
        elif 0xD800 <= code <= 0xDBFF and index + 1 < len(text):
            low = ord(text[index + 1])
            if 0xDC00 <= low <= 0xDFFF:
                code = 0x10000 + ((code - 0xD800) << 10) + (low - 0xDC00)
                index += 1
                out += [
                    (code >> 18) | 240,
                    ((code >> 12) & 63) | 128,
                    ((code >> 6) & 63) | 128,
                    (code & 63) | 128,
                ]
            else:
                out += [(code >> 12) | 224, ((code >> 6) & 63) | 128, (code & 63) | 128]
        else:
            out += [(code >> 12) | 224, ((code >> 6) & 63) | 128, (code & 63) | 128]
        index += 1
    return out


def google_tk(text: str) -> str:
    a = B
    for value in utf8_bytes(text):
        a = rl(a + value, '+-a^+6')
    a = rl(a, '+-3^+b+-f')
    a ^= B1
    a &= 0xFFFFFFFF
    a %= 1000000
    return f'{a}.{a ^ B}'


def flatten(text: str) -> str:
    return ' '.join(text.replace('\r\n', '\n').replace('\r', '\n').split())


def request_json(url: str, timeout: int = 8, headers: dict | None = None) -> dict:
    merged = {'Accept': 'application/json', 'User-Agent': 'Mozilla/5.0'}
    merged.update(headers or {})
    req = urllib.request.Request(url, headers=merged)
    with urllib.request.urlopen(req, timeout=timeout) as response:
        return json.loads(response.read().decode('utf-8'))


BRIDGE_URL = os.environ.get('CITEWEAVE_TRANSLATE_BRIDGE', '').strip()
BRIDGE_TOKEN = os.environ.get('CITEWEAVE_TRANSLATE_TOKEN', '').strip()


def is_unavailable_source(source: str) -> bool:
    """主进程翻译桥降级时 source 会带这个标记；此时 translatedText 是原文，不能当译文用。"""
    return '翻译服务暂不可用' in source or 'UNAVAILABLE' in source.upper()


def bridge_translate(text: str, source: str, target: str) -> str:
    """优先走 CiteWeave 主进程的翻译桥：复用与划词翻译相同的引擎顺序和 Electron 网络栈。"""
    payload = json.dumps({'text': text, 'langpair': f'{source}|{target}'}).encode('utf-8')
    req = urllib.request.Request(
        BRIDGE_URL,
        data=payload,
        headers={
            'Content-Type': 'application/json',
            'X-CW-Token': BRIDGE_TOKEN,
            'User-Agent': 'CiteWeave-pdf2zh/1.0',
        },
    )
    with urllib.request.urlopen(req, timeout=30) as response:
        result = json.loads(response.read().decode('utf-8'))
    result_source = str(result.get('source') or '')
    if is_unavailable_source(result_source):
        raise ValueError('bridge translation unavailable (all engines failed)')
    translated = str(result.get('translatedText') or '').strip()
    if not translated or 'WARNING' in translated.upper() or 'QUOTA' in translated.upper():
        raise ValueError('empty bridge translation')
    return translated


def google_translate(text: str, source: str, target: str) -> str:
    # 与主进程 translationService.ts 保持一致：googleapis(gtx) → google.com(tk) → google.cn(tk) → googleapis(chrome)。
    endpoints = [
        ('https://translate.googleapis.com/translate_a/single', 'gtx', False),
        ('https://translate.google.com/translate_a/single', 'gtx', True),
        ('https://translate.google.cn/translate_a/single', 'gtx', True),
        ('https://translate.googleapis.com/translate_a/single', 'chrome', False),
    ]
    last_error = None
    for endpoint, client, use_tk in endpoints:
        try:
            params = {
                'client': client, 'sl': source, 'tl': target, 'hl': 'en',
                'dt': 't', 'q': text
            }
            if use_tk:
                params['tk'] = google_tk(text)
            data = request_json(endpoint + '?' + urllib.parse.urlencode(params))
            segments = data[0] or []
            result = ''.join(str(seg[0]) for seg in segments if seg and seg[0])
            if not result.strip():
                raise ValueError('empty google translation')
            return result.strip()
        except Exception as error:  # noqa: BLE001
            last_error = error
    raise last_error or ValueError('google translation failed')


BING_UA = (
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
    '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
)
BING_SESSION_TTL = 300
_BING = {'opener': None, 'session': None, 'expires': 0.0}


def bing_session(force: bool = False) -> dict:
    """获取 Bing 翻译网页的 ig / IID / key / token（附带会话 Cookie），缓存 5 分钟。"""
    now = time.time()
    if not force and _BING['session'] and _BING['expires'] > now:
        return _BING['session']
    if _BING['opener'] is None:
        jar = http.cookiejar.CookieJar()
        _BING['opener'] = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))
    opener = _BING['opener']
    req = urllib.request.Request(
        'https://www.bing.com/translator',
        headers={
            'User-Agent': BING_UA,
            'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
            'Accept': 'text/html,application/xhtml+xml',
        },
    )
    with opener.open(req, timeout=10) as response:
        html = response.read().decode('utf-8', 'replace')
        final_url = response.geturl()
    ig_match = re.search(r'"ig":"(.*?)"', html)
    iid_matches = re.findall(r'data-iid="(.*?)"', html)
    helper = re.search(r'params_AbusePreventionHelper\s*=\s*\[(.*?),"(.*?)",', html)
    if not ig_match or not iid_matches or not helper:
        raise ValueError('bing translator page params missing')
    parsed = urllib.parse.urlparse(final_url)
    session = {
        'origin': f'{parsed.scheme}://{parsed.netloc}',
        'ig': ig_match.group(1),
        'iid': iid_matches[-1],
        'key': helper.group(1),
        'token': helper.group(2),
        'referer': final_url,
    }
    _BING['session'] = session
    _BING['expires'] = now + BING_SESSION_TTL
    return session


def bing_translate(text: str, source: str, target: str) -> str:
    to = 'zh-Hans' if target.startswith('zh') else target
    from_lang = 'auto-detect' if source in ('', 'auto') else source
    last_error = None
    for attempt in range(2):
        try:
            session = bing_session(force=attempt > 0)
            data = urllib.parse.urlencode({
                'fromLang': from_lang,
                'to': to,
                'text': text[:1000],
                'token': session['token'],
                'key': session['key'],
            }).encode('utf-8')
            url = (
                f"{session['origin']}/ttranslatev3?isVertical=1"
                f"&IG={urllib.parse.quote(session['ig'])}&IID={urllib.parse.quote(session['iid'])}"
            )
            req = urllib.request.Request(
                url,
                data=data,
                headers={
                    'User-Agent': BING_UA,
                    'Content-Type': 'application/x-www-form-urlencoded',
                    'Referer': session['referer'],
                    'Origin': session['origin'],
                    'Accept': '*/*',
                    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
                },
            )
            with _BING['opener'].open(req, timeout=10) as response:
                result = json.loads(response.read().decode('utf-8'))
            translated = result[0]['translations'][0]['text'].strip()
            if not translated:
                raise ValueError('empty bing translation')
            return translated
        except Exception as error:  # noqa: BLE001
            last_error = error
            _BING['expires'] = 0.0
    raise last_error or ValueError('bing translation failed')


def mymemory_translate(text: str, langpair: str) -> str:
    url = (
        'https://api.mymemory.translated.net/get?q='
        + urllib.parse.quote(text)
        + '&langpair='
        + urllib.parse.quote(langpair)
    )
    data = request_json(url)
    translated = (data.get('responseData') or {}).get('translatedText') or ''
    if not translated or translated.upper().startswith('QUERY LENGTH LIMIT'):
        raise ValueError(translated or 'empty mymemory translation')
    return translated.strip()


def translate(text: str, source: str, target: str) -> str:
    query = flatten(text)
    if not query:
        return ''
    pieces = []
    current = ''
    for word in query.split(' '):
        candidate = f'{current} {word}'.strip()
        if current and len(candidate) > MAX_CHARS:
            pieces.append(current)
            current = word
        else:
            current = candidate
    if current:
        pieces.append(current)
    results = []
    for piece in pieces:
        cache_key = hashlib.sha256(f'{source}|{target}|{piece}'.encode('utf-8')).hexdigest()
        cached = CACHE.get(cache_key)
        if isinstance(cached, str) and cached.strip():
            results.append(cached)
            continue
        last_error = None
        for attempt in range(3):
            try:
                translated = ''
                if BRIDGE_URL:
                    try:
                        translated = bridge_translate(piece, source, target)
                    except Exception:  # noqa: BLE001
                        translated = ''
                if not translated:
                    try:
                        translated = google_translate(piece, source, target)
                    except Exception:  # noqa: BLE001
                        translated = ''
                if not translated:
                    try:
                        translated = bing_translate(piece, source, target)
                    except Exception:  # noqa: BLE001
                        translated = ''
                if not translated:
                    if target.startswith('zh'):
                        translated = mymemory_translate(piece, 'en|zh-CN')
                    else:
                        translated = mymemory_translate(piece, 'zh-CN|en')
                CACHE[cache_key] = translated
                save_cache(CACHE)
                results.append(translated)
                break
            except Exception as error:  # noqa: BLE001
                last_error = error
                time.sleep(1.5 * (attempt + 1))
        else:
            raise RuntimeError(f'Translation failed: {last_error}')
    return ''.join(results) if target.startswith('zh') else ' '.join(results)


def main() -> None:
    source = sys.argv[1] if len(sys.argv) > 1 else 'en'
    target = sys.argv[2] if len(sys.argv) > 2 else 'zh-CN'
    if target.startswith('zh'):
        target = 'zh-CN'
    sys.stdout.write(translate(sys.stdin.read(), source, target))


if __name__ == '__main__':
    main()
