package poc;

import com.fasterxml.jackson.databind.JsonNode;
import io.agentscope.extensions.model.openai.dto.OpenAIRequest;
import io.agentscope.extensions.model.openai.dto.OpenAIResponse;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;

public final class Main {

    private Main() {}

    public static void main(String[] args) throws Exception {
        try (FakeUpstream fake = FakeUpstream.start()) {
            fake.sseLines = Cases.sseScript();
            requestFidelity(fake);
            streamFidelity(fake);
            nonStreamFidelity(fake);
            latency(fake);
        }
    }

    private static void requestFidelity(FakeUpstream fake) throws Exception {
        System.out.println("## 1 请求保真：JSON → OpenAIRequest → 序列化 → 上游收到");
        for (String provider : Cases.PROVIDERS) {
            String body = Cases.request(provider);
            OpenAIRequest request = Relays.MAPPER.readValue(body, OpenAIRequest.class);
            Relays.bDtoStream(fake.baseUrl(), request);
            JsonNode sent = Relays.MAPPER.readTree(fake.lastBody.get());
            JsonDiff.Result diff = JsonDiff.compare(Relays.MAPPER.readTree(body), sent);
            long nullOnly = diff.missing().stream().filter(s -> s.endsWith("(null)")).count();
            System.out.printf("%-10s 丢失=%d(其中值为null的=%d) 新增=%d 变更=%d%n",
                    provider, diff.missing().size(), nullOnly, diff.added().size(), diff.changed().size());
            diff.missing().forEach(s -> System.out.println("    丢失  " + s));
            diff.added().forEach(s -> System.out.println("    新增  " + s));
            diff.changed().forEach(s -> System.out.println("    变更  " + s));
        }
        System.out.println();
    }

    private static void streamFidelity(FakeUpstream fake) throws Exception {
        System.out.println("## 2 流式响应保真：上游原始 data 帧 → OpenAIClient.stream → 重编码");
        List<String> original = new ArrayList<>();
        for (String line : Cases.sseScript()) {
            if (line.startsWith("data: ") && !line.contains("[DONE]")) {
                original.add(line.substring("data: ".length()));
            }
        }
        String body = Cases.request("deepseek");
        OpenAIRequest request = Relays.MAPPER.readValue(body, OpenAIRequest.class);
        List<OpenAIResponse> chunks = Relays.bDtoStream(fake.baseUrl(), request);
        List<String> reencoded = new ArrayList<>();
        long originalBytes = 0;
        long reencodedBytes = 0;
        for (String o : original) {
            originalBytes += o.getBytes(java.nio.charset.StandardCharsets.UTF_8).length;
        }
        Set<String> missing = new LinkedHashSet<>();
        Set<String> added = new LinkedHashSet<>();
        Set<String> changed = new LinkedHashSet<>();
        for (int i = 0; i < chunks.size(); i++) {
            String json = Relays.reencode(chunks.get(i));
            reencoded.add(json);
            reencodedBytes += json.getBytes(java.nio.charset.StandardCharsets.UTF_8).length;
            if (i >= original.size()) {
                added.add("事件#" + i + " 上游没有对应帧");
                continue;
            }
            JsonDiff.Result d = JsonDiff.compare(Relays.MAPPER.readTree(original.get(i)),
                    Relays.MAPPER.readTree(json));
            final int index = i;
            d.missing().forEach(s -> missing.add("事件#" + index + " " + s));
            d.added().forEach(s -> added.add("事件#" + index + " " + s));
            d.changed().forEach(s -> changed.add("事件#" + index + " " + s));
        }
        System.out.printf("事件数 上游=%d 重编码=%d；data 字节 上游=%d 重编码=%d（%.1f%%）%n",
                original.size(), reencoded.size(), originalBytes, reencodedBytes,
                100.0 * reencodedBytes / originalBytes);
        if (reencoded.size() < original.size()) {
            for (int i = reencoded.size(); i < original.size(); i++) {
                missing.add("事件#" + i + " 整帧丢失: " + original.get(i));
            }
        }
        missing.forEach(s -> System.out.println("    丢失  " + s));
        added.forEach(s -> System.out.println("    新增  " + s));
        changed.forEach(s -> System.out.println("    变更  " + s));
        System.out.println("    汇总事件(非 chunk)重编码结果: " + reencoded.get(reencoded.size() - 1));
        List<String> raw = Relays.transportRaw(fake.chatUrl(), body);
        long commentKept = Cases.sseScript().stream().filter(l -> l.startsWith(":")).count();
        System.out.printf("传输层原始流: data 行=%d（上游脚本 data 行=%d，注释行 %d 条不在其中）%n",
                raw.size(), original.size() + 1, commentKept);
        System.out.println("## 2b 变体：Jackson mixin 屏蔽计算属性后的残余差异");
        Set<String> missing2 = new LinkedHashSet<>();
        Set<String> added2 = new LinkedHashSet<>();
        long bytes2 = 0;
        for (int i = 0; i < chunks.size(); i++) {
            String json = Relays.reencode(Relays.FIXED, chunks.get(i));
            bytes2 += json.getBytes(java.nio.charset.StandardCharsets.UTF_8).length;
            JsonDiff.Result d = JsonDiff.compare(Relays.MAPPER.readTree(original.get(i)),
                    Relays.MAPPER.readTree(json));
            final int index = i;
            d.missing().forEach(s -> missing2.add("事件#" + index + " " + s));
            d.added().forEach(s -> added2.add("事件#" + index + " " + s));
        }
        System.out.printf("data 字节 上游=%d mixin 后=%d（%.1f%%）；丢失 %d 类，新增 %d 类%n",
                originalBytes, bytes2, 100.0 * bytes2 / originalBytes, missing2.size(), added2.size());
        missing2.forEach(s -> System.out.println("    丢失  " + s));
        added2.forEach(s -> System.out.println("    新增  " + s));
        System.out.println();
    }

    private static void nonStreamFidelity(FakeUpstream fake) throws Exception {
        System.out.println("## 3 非流式响应保真：OpenAIClient.call → 重编码");
        List<String> saved = fake.sseLines;
        fake.sseLines = List.of();
        fake.jsonBody = Cases.nonStreamJson();
        String body = Cases.nonStreamRequest();
        OpenAIRequest request = Relays.MAPPER.readValue(body, OpenAIRequest.class);
        OpenAIResponse response = Relays.bDtoCall(fake.baseUrl(), request);
        String json = Relays.reencode(response);
        JsonDiff.Result d = JsonDiff.compare(Relays.MAPPER.readTree(Cases.nonStreamJson()),
                Relays.MAPPER.readTree(json));
        System.out.printf("丢失=%d 新增=%d 变更=%d%n", d.missing().size(), d.added().size(), d.changed().size());
        d.missing().forEach(s -> System.out.println("    丢失  " + s));
        d.added().forEach(s -> System.out.println("    新增  " + s));
        d.changed().forEach(s -> System.out.println("    变更  " + s));
        fake.sseLines = saved;
        System.out.println();
    }

    private static void latency(FakeUpstream fake) throws Exception {
        System.out.println("## 4 延迟（回环假上游、同一 SSE 脚本、串行、预热 30 次后测 200 次）");
        String body = Cases.request("deepseek");
        OpenAIRequest request = Relays.MAPPER.readValue(body, OpenAIRequest.class);
        String url = fake.chatUrl();
        String baseUrl = fake.baseUrl();
        long[] baseline = measure(30, 200, () -> {
            try {
                return Relays.baselineRaw(url, body).size();
            } catch (Exception e) {
                throw new RuntimeException(e);
            }
        });
        long[] transport = measure(30, 200, () -> Relays.transportRaw(url, body).size());
        long[] dto = measure(30, 200, () -> Relays.bDtoStream(baseUrl, request).size());
        print("基线 OkHttp 原样中继", baseline);
        print("agentscope 传输层原始流", transport);
        print("B 形态 DTO 解析+重编码", dto);
        System.out.printf("%nB 相对基线：P50 %+d 微秒，P99 %+d 微秒%n",
                (p(dto, 50) - p(baseline, 50)) / 1000, (p(dto, 99) - p(baseline, 99)) / 1000);
    }

    interface Run {
        int run();
    }

    private static long[] measure(int warmup, int n, Run run) {
        for (int i = 0; i < warmup; i++) {
            run.run();
        }
        long[] samples = new long[n];
        for (int i = 0; i < n; i++) {
            long start = System.nanoTime();
            run.run();
            samples[i] = System.nanoTime() - start;
        }
        java.util.Arrays.sort(samples);
        return samples;
    }

    private static long p(long[] sorted, int percentile) {
        int index = (int) Math.min(sorted.length - 1, Math.round(percentile / 100.0 * (sorted.length - 1)));
        return sorted[index];
    }

    private static void print(String name, long[] sorted) {
        long sum = 0;
        for (long v : sorted) {
            sum += v;
        }
        System.out.printf(Locale.ROOT,
                "%-26s 最小=%.2fms P50=%.2fms P99=%.2fms 平均=%.2fms%n",
                name, sorted[0] / 1e6, p(sorted, 50) / 1e6, p(sorted, 99) / 1e6, sum / (double) sorted.length / 1e6);
    }
}
