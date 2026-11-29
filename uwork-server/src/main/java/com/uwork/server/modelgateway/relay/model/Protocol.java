package com.uwork.server.modelgateway.relay.model;

/** 网关入口协议（软件设计 §6.5.4）：只有两种，精确匹配。 */
public final class Protocol {

    public static final String OPENAI = "openai";
    public static final String ANTHROPIC = "anthropic";

    private Protocol() {}
}
