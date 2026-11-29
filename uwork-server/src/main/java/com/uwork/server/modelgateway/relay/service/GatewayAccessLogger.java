package com.uwork.server.modelgateway.relay.service;

import com.uwork.server.modelgateway.relay.model.GatewayCallLog;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;
import tools.jackson.databind.ObjectMapper;

/** 访问日志：每次调用一行 JSON，专有 logger 名便于采集；不记录任何正文。 */
@Component
public class GatewayAccessLogger {

    public static final String LOGGER_NAME = "GATEWAY_ACCESS";

    private static final Logger logger = LoggerFactory.getLogger(LOGGER_NAME);
    private static final ObjectMapper MAPPER = new ObjectMapper();

    public void log(GatewayCallLog call) {
        logger.info(MAPPER.writeValueAsString(call));
    }
}
