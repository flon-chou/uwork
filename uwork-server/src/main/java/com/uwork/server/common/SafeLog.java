package com.uwork.server.common;

/** 日志安全渲染（§12.9）：只暴露异常类名与栈帧位置，绝不写入 Throwable.getMessage()。 */
public final class SafeLog {

    private static final int MAX_FRAMES = 8;

    private SafeLog() {}

    public static String errorName(Throwable error) {
        return error.getClass().getSimpleName();
    }

    public static String stackFrames(Throwable error) {
        StackTraceElement[] frames = error.getStackTrace();
        int limit = Math.min(MAX_FRAMES, frames.length);
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < limit; i++) {
            if (i > 0) {
                sb.append(' ');
            }
            StackTraceElement frame = frames[i];
            sb.append(frame.getClassName())
                    .append('.')
                    .append(frame.getMethodName())
                    .append('(')
                    .append(frame.getFileName() == null ? "Unknown Source" : frame.getFileName());
            if (frame.getLineNumber() >= 0) {
                sb.append(':').append(frame.getLineNumber());
            }
            sb.append(')');
        }
        return sb.toString();
    }
}
