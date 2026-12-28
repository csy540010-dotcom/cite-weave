#!/usr/bin/env python3
"""pdf2zh-next 的 CLITranslator 适配器：从 stdin 读取原文，调用 MyMemory，stdout 只输出译文。"""
import sys
import time
import urllib.parse
import urllib.request

MAX_CHARS = 480


def flatten(text: str) -> str:
    return ' '.join(text.replace('\r\n', '\n').replace('\r', '\n').split())


def request_once(text: str, langpair: str) -> str:
    url = (
        'https://api.mymemory.translated.net/get?q='
        + urllib.parse.quote(text)
        + '&langpair='
        + urllib.parse.quote(langpair)
    )
    req = urllib.request.Request(url, headers={'Accept': 'application/json'})
    with urllib.request.urlopen(req, timeout=25) as response:
        import json
        data = json.loads(response.read().decode('utf-8'))
    translated = (data.get('responseData') or {}).get('translatedText') or ''
    if not translated or translated.upper().startswith('QUERY LENGTH LIMIT'):
        raise ValueError(translated or 'empty translation')
    return translated.strip()


def translate(text: str, langpair: str) -> str:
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
        last_error = None
        for attempt in range(3):
            try:
                results.append(request_once(piece, langpair))
                break
            except Exception as error:  # noqa: BLE001
                last_error = error
                time.sleep(1.5 * (attempt + 1))
        else:
            raise RuntimeError(f'MyMemory translation failed: {last_error}')
    return ''.join(results) if langpair.startswith('en|') else ' '.join(results)


def main() -> None:
    source = sys.argv[1] if len(sys.argv) > 1 else 'en'
    target = sys.argv[2] if len(sys.argv) > 2 else 'zh-CN'
    if target.startswith('zh'):
        target = 'zh-CN'
    text = sys.stdin.read()
    sys.stdout.write(translate(text, f'{source}|{target}'))


if __name__ == '__main__':
    main()
