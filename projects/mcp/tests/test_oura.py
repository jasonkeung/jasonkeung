"""Unit test: register_oura_tools attaches all Oura tools to a FastMCP-like object.

Uses a stub with the same ``.tool()`` decorator contract as FastMCP so the test
needs neither the mcp SDK nor ``OURA_ACCESS_TOKEN`` (the token is read lazily).
"""

from oura import register_oura_tools

EXPECTED = [
    "oura_personal_info",
    "oura_daily_sleep",
    "oura_sleep_sessions",
    "oura_daily_readiness",
    "oura_daily_activity",
    "oura_workouts",
    "oura_heart_rate",
    "oura_tags",
    "oura_daily_spo2",
]


class _StubMCP:
    def __init__(self) -> None:
        self.names: list[str] = []

    def tool(self):
        def deco(fn):
            self.names.append(fn.__name__)
            return fn

        return deco


def test_register_oura_tools_registers_all_tools():
    stub = _StubMCP()
    register_oura_tools(stub)
    assert stub.names == EXPECTED
