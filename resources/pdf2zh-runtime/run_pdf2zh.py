"""便携运行时入口：用随应用分发的 Python 直接运行 pdf2zh_next CLI。"""
import sys

import httpx


def _relax_default_timeout(client_cls, timeout):
    """BabelDOC 首次按需下载字体/模型时建 httpx 客户端未显式设超时（默认仅 5 秒）。

    经系统代理或慢网络首次连接官方源常超过 5 秒，会表现为 ConnectTimeout 导致按需下载失败；
    这里仅对未显式指定超时的调用放宽连接/读取耗时。
    """
    original_init = client_cls.__init__

    def __init__(self, *args, **kwargs):
        if not args and "timeout" not in kwargs:
            kwargs["timeout"] = timeout
        original_init(self, *args, **kwargs)

    client_cls.__init__ = __init__


_relax_default_timeout(
    httpx.Client,
    httpx.Timeout(connect=30.0, read=180.0, write=30.0, pool=60.0),
)
_relax_default_timeout(
    httpx.AsyncClient,
    httpx.Timeout(connect=30.0, read=180.0, write=30.0, pool=60.0),
)

from pdf2zh_next.main import cli  # noqa: E402

if __name__ == "__main__":
    sys.exit(cli())
