import json
from unittest import TestCase

import httpx

from agent.client import MediaClient
from agent.mcp_server import handle_message

BASE = "https://media.test/api/media"
TOKEN = "dm_" + "a" * 43


def client_with(handler):
    return MediaClient(BASE, TOKEN, client=httpx.Client(transport=httpx.MockTransport(handler)))


def rpc(method, params=None, request_id=1):
    return {"jsonrpc": "2.0", "id": request_id, "method": method, "params": params or {}}


class InitializeTest(TestCase):
    def test_initialize_advertises_tools(self):
        client = client_with(lambda request: httpx.Response(500))
        response = handle_message(client, rpc("initialize", {"protocolVersion": "2024-11-05"}))
        self.assertEqual(response["jsonrpc"], "2.0")
        self.assertEqual(response["id"], 1)
        result = response["result"]
        self.assertEqual(result["protocolVersion"], "2024-11-05")
        self.assertEqual(result["capabilities"], {"tools": {}})
        self.assertEqual(result["serverInfo"]["name"], "media")

    def test_notification_gets_no_response(self):
        client = client_with(lambda request: httpx.Response(500))
        self.assertIsNone(
            handle_message(
                client, {"jsonrpc": "2.0", "method": "notifications/initialized"}
            )
        )


class HostedBridgeTest(TestCase):
    def forward(self, message, reply):
        def handler(request):
            self.assertEqual(request.method, "POST")
            self.assertEqual(request.url.path, "/api/media/mcp")
            self.assertEqual(request.headers["Authorization"], f"Bearer {TOKEN}")
            self.assertEqual(json.loads(request.content), message)
            return httpx.Response(200, json=reply)

        self.assertEqual(handle_message(client_with(handler), message), reply)

    def test_lists_hosted_tools(self):
        message = rpc("tools/list", {"cursor": "next"}, request_id="list")
        self.forward(message, {
            "jsonrpc": "2.0", "id": "list",
            "result": {"tools": [{"name": "begin_edit_upload"}], "nextCursor": "after"},
        })

    def test_preserves_tool_results_and_errors(self):
        message = rpc("tools/call", {"name": "list_day_notes", "arguments": {}}, request_id=5)
        for is_error in (False, True):
            with self.subTest(is_error=is_error):
                self.forward(message, {
                    "jsonrpc": "2.0", "id": 5,
                    "result": {"content": [{"type": "text", "text": "hosted reply"}], "isError": is_error},
                })

    def test_preserves_jsonrpc_error(self):
        self.forward(rpc("tools/call", {"name": "missing"}), {
            "jsonrpc": "2.0", "id": 1,
            "error": {"code": -32602, "message": "Unknown tool", "data": {"name": "missing"}},
        })

    def test_http_failure_returns_tool_error(self):
        response = handle_message(client_with(lambda request: httpx.Response(403)), rpc("tools/call"))
        self.assertTrue(response["result"]["isError"])
        self.assertIn("403", response["result"]["content"][0]["text"])

    def test_transport_failure_returns_rpc_error_for_list(self):
        def handler(request):
            raise httpx.ConnectError("offline", request=request)

        response = handle_message(client_with(handler), rpc("tools/list"))
        self.assertEqual(response["error"]["code"], -32603)


class MediaClientTest(TestCase):
    def test_default_base_url_is_production(self):
        from agent.client import DEFAULT_BASE_URL

        client = MediaClient(DEFAULT_BASE_URL, TOKEN, client=httpx.Client(
            transport=httpx.MockTransport(lambda request: httpx.Response(200, json={"ok": True}))
        ))
        self.assertEqual(client.base_url, "https://api.jasonkeung.com/api/media")


    def test_mcp_request_defaults(self):
        def handler(request):
            self.assertEqual(json.loads(request.content), rpc("tools/list"))
            return httpx.Response(200, json={"result": {"tools": []}})

        self.assertEqual(client_with(handler).mcp_request("tools/list"), {"result": {"tools": []}})
