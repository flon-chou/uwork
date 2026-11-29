package poc;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.util.ArrayList;
import java.util.List;

/** 六家预设与自定义字段的请求体，以及覆盖思考/工具/用量/汇总事件的 SSE 脚本。 */
final class Cases {

    static final ObjectMapper MAPPER = new ObjectMapper();
    static final List<String> PROVIDERS =
            List.of("dashscope", "deepseek", "zhipu", "moonshot", "minimax", "openai", "custom");

    private Cases() {}

    static String request(String provider) {
        ObjectNode r = MAPPER.createObjectNode();
        r.put("model", "upstream-" + provider);
        r.put("stream", true);
        r.putObject("stream_options").put("include_usage", true);
        ArrayNode msgs = r.putArray("messages");
        msgs.addObject().put("role", "system").put("content", "你是政务文档整理助手");
        ObjectNode user = msgs.addObject();
        user.put("role", "user");
        ArrayNode parts = user.putArray("content");
        parts.addObject().put("type", "text").put("text", "整理这份文件");
        ObjectNode image = parts.addObject();
        image.put("type", "image_url");
        image.putObject("image_url").put("url", "data:image/png;base64,AAAA").put("detail", "low");
        image.putObject("cache_control").put("type", "ephemeral");
        ObjectNode assistant = msgs.addObject();
        assistant.put("role", "assistant").putNull("content").put("reasoning_content", "上次思考");
        ArrayNode calls = assistant.putArray("tool_calls");
        ObjectNode call = calls.addObject();
        call.put("id", "call_0").put("type", "function").put("x_extra", 1);
        call.putObject("function").put("name", "read_file").put("arguments", "{}");
        msgs.addObject().put("role", "tool").put("tool_call_id", "call_0").put("content", "文件内容");
        r.put("temperature", 0.3).put("top_p", 0.9).put("max_tokens", 2048);
        r.putArray("stop").add("\n\n");
        r.put("presence_penalty", 0.1).put("frequency_penalty", 0.2);
        r.put("user", "u-1").put("n", 1).put("seed", 42);
        r.put("logprobs", true).put("top_logprobs", 2).put("parallel_tool_calls", false);
        r.putObject("response_format").put("type", "json_object");
        ObjectNode tool = r.putArray("tools").addObject();
        tool.put("type", "function");
        ObjectNode function = tool.putObject("function");
        function.put("name", "read_file").put("description", "读文件").put("strict", true);
        function.putObject("parameters").put("type", "object");
        r.put("tool_choice", "auto");
        r.putObject("metadata").put("trace", "t-1");
        switch (provider) {
            case "dashscope" -> r.put("enable_thinking", true).put("thinking_budget", 4096);
            case "deepseek" -> r.put("reasoning_effort", "high");
            case "zhipu" -> r.put("enable_thinking", true).put("thinking_budget", 4096)
                    .put("reasoning_effort", "high");
            case "moonshot" -> r.put("reasoning_effort", "high").put("enable_thinking", true);
            case "minimax" -> r.put("thinking_enable", true).putObject("thinking").put("type", "adaptive");
            case "openai" -> r.put("reasoning_effort", "high").put("service_tier", "auto");
            case "custom" -> {
                r.put("thinking_display", true).put("bidirectional", false).put("think", "reasoning")
                        .put("thinking_token_budget", 2048);
                r.putObject("reasoning").put("effort", "high").put("max_tokens", 1024);
            }
            default -> throw new IllegalArgumentException(provider);
        }
        return r.toString();
    }

    static String nonStreamRequest() throws Exception {
        ObjectNode r = (ObjectNode) MAPPER.readTree(request("deepseek"));
        r.put("stream", false);
        r.remove("stream_options");
        return r.toString();
    }

    static String nonStreamJson() {
        return """
                {"id":"chatcmpl-n1","object":"chat.completion","created":1700000002,"model":"upstream-deepseek",
                 "choices":[{"index":0,"message":{"role":"assistant","content":"整理完成","reasoning_content":"先想一想"},
                 "finish_reason":"stop"}],
                 "usage":{"prompt_tokens":120,"completion_tokens":45,"total_tokens":165,
                 "prompt_tokens_details":{"cached_tokens":96,"cache_write_tokens":24},
                 "completion_tokens_details":{"reasoning_tokens":20}}}
                """;
    }

    static List<String> sseScript() {
        List<String> lines = new ArrayList<>();
        data(lines, chunk("{\"role\":\"assistant\",\"content\":\"\"}", null,
                ",\"system_fingerprint\":\"fp_01\",\"service_tier\":\"auto\""));
        data(lines, chunk("{\"reasoning_content\":\"先想\"}", null, ""));
        data(lines, chunk("{\"reasoning_content\":\"一想\"}", null, ""));
        data(lines, chunk("{\"content\":\"你好\"}", null, ""));
        data(lines, chunk("{\"content\":\"！\",\"refusal\":null,\"annotations\":[]}", null, ""));
        lines.add(": keep-alive");
        lines.add("");
        data(lines, chunk(
                "{\"tool_calls\":[{\"index\":0,\"id\":\"call_1\",\"type\":\"function\","
                        + "\"function\":{\"name\":\"get_weather\",\"arguments\":\"\"}}]}",
                null, ""));
        data(lines, chunk(
                "{\"tool_calls\":[{\"index\":0,\"function\":{\"arguments\":\"{\\\"city\\\":\"}}]}", null, ""));
        data(lines, chunk(
                "{\"tool_calls\":[{\"index\":0,\"function\":{\"arguments\":\"\\\"杭州\\\"}\"},"
                        + "\"thought_signature\":\"sig-1\"}]}",
                null, ""));
        data(lines, chunk("{}", "tool_calls", ",\"x_vendor\":{\"trace\":\"abc\"}"));
        lines.add("data: {\"id\":\"chatcmpl-x1\",\"object\":\"chat.completion.chunk\",\"created\":1700000000,"
                + "\"model\":\"upstream\",\"choices\":[],\"usage\":{\"prompt_tokens\":120,\"completion_tokens\":45,"
                + "\"total_tokens\":165,\"prompt_cache_hit_tokens\":96,\"prompt_tokens_details\":{\"cached_tokens\":96,"
                + "\"cache_write_tokens\":24,\"audio_tokens\":0},\"completion_tokens_details\":{\"reasoning_tokens\":20,"
                + "\"accepted_prediction_tokens\":0,\"rejected_prediction_tokens\":0}}}");
        lines.add("");
        lines.add("data: {\"id\":\"chatcmpl-x1\",\"object\":\"chat.completion\",\"created\":1700000001,"
                + "\"model\":\"upstream\",\"choices\":[{\"index\":0,\"message\":{\"role\":\"assistant\","
                + "\"content\":\"你好！\",\"reasoning_content\":\"先想一想\"},\"finish_reason\":\"stop\"}],"
                + "\"usage\":{\"prompt_tokens\":120,\"completion_tokens\":45,\"total_tokens\":165}}");
        lines.add("");
        lines.add("data: [DONE]");
        lines.add("");
        return lines;
    }

    private static void data(List<String> lines, String json) {
        lines.add("data: " + json);
        lines.add("");
    }

    private static String chunk(String delta, String finishReason, String extraTopLevel) {
        return "{\"id\":\"chatcmpl-x1\",\"object\":\"chat.completion.chunk\",\"created\":1700000000,"
                + "\"model\":\"upstream\",\"choices\":[{\"index\":0,\"delta\":" + delta
                + ",\"finish_reason\":" + (finishReason == null ? "null" : "\"" + finishReason + "\"")
                + ",\"logprobs\":null}]" + extraTopLevel + "}";
    }
}
