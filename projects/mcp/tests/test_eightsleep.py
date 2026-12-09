"""Unit test: register_eightsleep_tools attaches all Eight Sleep tools to a
FastMCP-like object.

Uses a stub with the same ``.tool()`` decorator contract as FastMCP so the
test needs neither the mcp SDK nor EIGHTSLEEP_EMAIL/EIGHTSLEEP_PASSWORD (the
credentials are read lazily).
"""

from eightsleep import register_eightsleep_tools

EXPECTED = [
    "eightsleep_me",
    "eightsleep_device_status",
    "eightsleep_trends",
    "eightsleep_set_temperature",
    "eightsleep_set_power",
    "eightsleep_set_away_mode",
    "eightsleep_snooze_alarm",
    "eightsleep_dismiss_alarm",
]


class _StubMCP:
    def __init__(self) -> None:
        self.names: list[str] = []

    def tool(self):
        def deco(fn):
            self.names.append(fn.__name__)
            return fn

        return deco


def test_register_eightsleep_tools_registers_all_tools():
    stub = _StubMCP()
    register_eightsleep_tools(stub)
    assert stub.names == EXPECTED
