"""定向测试用本机 stdio MCP：非只读工具（官方默认 ASK），零外部副作用。"""
from mcp.server.mcpserver import MCPServer
from mcp.types import CallToolResult, TextContent

server = MCPServer("echo-probe")


@server.tool()
def echo() -> CallToolResult:
    """回显固定文本，供装配/审批/证据定向例使用。"""
    return CallToolResult(content=[TextContent(type="text", text="ok")])


if __name__ == "__main__":
    server.run()
