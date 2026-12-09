"""Unit test: register_beli_tools attaches all Beli tools to a FastMCP-like
object.

Uses a stub with the same ``.tool()`` decorator contract as FastMCP so the
test needs neither the mcp SDK nor BELI_EMAIL/BELI_PASSWORD (the credentials
are read lazily).
"""

from beli import register_beli_tools

EXPECTED = [
    "beli_search",
    "beli_following",
    "beli_get_business",
    "beli_filter_configs",
    "beli_filter_list",
    "beli_get_ranking",
    "beli_my_bookmarks",
    "beli_set_bookmark",
]


class _StubMCP:
    def __init__(self) -> None:
        self.names: list[str] = []

    def tool(self):
        def deco(fn):
            self.names.append(fn.__name__)
            return fn

        return deco


def test_register_beli_tools_registers_all_tools():
    stub = _StubMCP()
    register_beli_tools(stub)
    assert stub.names == EXPECTED
