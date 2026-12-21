package com.uwork.server.commerce.billing.service;

import com.uwork.server.commerce.pricing.dto.TokenUsage;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

/**
 * 流中观测（软件设计 §5.5.2-3/4）：SSE 逐帧中继的同时提取供应商 usage；
 * 无 usage 时按输入与已收输出估算 observed_credits（标 estimated，仅供在途守卫）。
 * 中继字节流不重编码；usage 提取在帧边界累积。
 * T06（F15）：观测回调在每条 data 帧边界触发——守卫在 EOF 前即可拒绝后续调用，不等整条流结束。
 */
public final class UsageObserver {

    public record RelayResult(String usageJson, long observedChars) {}

    /** 帧边界观测回调：dataLine 为该帧 data 载荷（可为 usage 帧或增量帧），receivedChars 为累计已收字符。 */
    public interface FrameObserver {
        void onDataFrame(String dataLine, long receivedChars);
    }

    private UsageObserver() {}

    /** 中继并观测：写出全部字节，每条 data 帧触发回调，返回最终 usage JSON（无则 null）与观测字符量。 */
    public static RelayResult relayAndObserve(
            InputStream input, OutputStream out, FrameObserver observer) throws IOException {
        StringBuilder sseBuffer = new StringBuilder();
        List<String> dataLines = new ArrayList<>();
        long totalChars = 0;
        try (input) {
            byte[] buffer = new byte[8192];
            int read;
            while ((read = input.read(buffer)) >= 0) {
                out.write(buffer, 0, read);
                out.flush();
                String chunk = new String(buffer, 0, read, StandardCharsets.UTF_8);
                totalChars += chunk.length();
                sseBuffer.append(chunk);
                int newline;
                while ((newline = sseBuffer.indexOf("\n")) >= 0) {
                    String line = sseBuffer.substring(0, newline);
                    sseBuffer.delete(0, newline + 1);
                    if (line.startsWith("data:")) {
                        String data = line.substring(5).strip();
                        dataLines.add(data);
                        if (observer != null) {
                            observer.onDataFrame(data, totalChars);
                        }
                    }
                }
            }
        }
        return new RelayResult(extractUsage(dataLines, sseBuffer.toString()), totalChars);
    }

    private static String extractUsage(List<String> dataLines, String tail) {
        // SSE 流：取最后一个含 "usage" 的 data 帧
        for (int i = dataLines.size() - 1; i >= 0; i--) {
            String data = dataLines.get(i);
            if (data.contains("\"usage\"") && !"[DONE]".equals(data)) {
                return data;
            }
        }
        // 非流式 JSON 响应：顶层 usage
        if (tail.contains("\"usage\"")) {
            int start = tail.indexOf('{');
            int usageAt = tail.indexOf("\"usage\"");
            if (start >= 0 && usageAt > start) {
                return tail.substring(start);
            }
        }
        return null;
    }

    /** 粗估在途观测（§5.5.2-3：按输入与已收输出估算；仅守卫用，不当最终账）。 */
    public static BigDecimal estimateObservedCredits(
            long requestChars, long receivedChars, PricingSnapshot.ModelPriceSet priceSet,
            java.time.Instant occurredAt) {
        long inputTokens = requestChars / 4;
        long outputTokens = receivedChars / 4;
        com.uwork.server.commerce.pricing.dto.DimensionPrices prices =
                priceSet.resolvePrices(occurredAt, inputTokens, false);
        return com.uwork.server.commerce.pricing.service.PricingCalculator.rawCredits(
                new TokenUsage(inputTokens, outputTokens, null, null), prices, List.of(), true);
    }
}
